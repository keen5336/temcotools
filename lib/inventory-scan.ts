import { prisma } from "./db/warehouse";
import { findScanChoices, normalized, serialSearchKeys, type ScanChoice, type ScanTarget } from "./scan-match";
import { inventorySerialRows, queryWmsInventory, type WmsInventoryBoard } from "./wms-inventory";
import type { AsnUnit } from "./wms-receiving";

export type InventoryScan = { choices: ScanChoice[]; board?: WmsInventoryBoard };

// Match the entire photo against saved identifiers. Free-text descriptions,
// partial searches and vendor names belong to the manual search box.
export async function lookupInventoryLabel(values: string[]): Promise<InventoryScan> {
  const keys = [...new Set(values.map(normalized).filter(Boolean))];
  if (!keys.length) return { choices: [] };
  const serials = [...new Set(keys.flatMap(k => [k, ...serialSearchKeys(k)]))];
  const [direct, serialRows, lines] = await Promise.all([
    prisma.$queryRaw<{ lpn: string }[]>`
      SELECT lpn FROM "WmsInventoryItem"
      WHERE (NOT "asnOnly" OR "asnOpen") AND (
        upper(translate(lpn, ' -', '')) = ANY(${keys}::text[]) OR
        upper(translate("trackingNumber", ' -', '')) = ANY(${keys}::text[]) OR
        upper(translate("orderNumber", ' -', '')) = ANY(${keys}::text[]) OR
        upper(translate(sku, ' -', '')) = ANY(${keys}::text[]) OR
        upper(translate(asn->>'sscc', ' -', '')) = ANY(${keys}::text[])
      )`,
    inventorySerialRows(serials),
    prisma.$queryRaw<{ msn: string; orderNumber: string; sku: string; model: string }[]>`
      SELECT DISTINCT "msnNumber" AS msn, "customerOrderNumber" AS "orderNumber", sku,
        split_part(trim(description), ' ', 1) AS model
      FROM "RouteManifestItem"
      WHERE NOT "isServiceOrAccessory" AND "customerOrderNumber" <> '' AND sku <> ''
        AND upper(translate("msnNumber", ' -', '')) = ANY(${keys}::text[])`,
  ]);

  const lpns = [...new Set([...direct, ...serialRows].map(r => r.lpn))];
  const aliases = new Map<string, Set<string>>();
  const pair = (order: string, sku: string) => JSON.stringify([order.toUpperCase(), sku.toUpperCase()]);
  for (const line of lines) {
    for (const sku of [line.sku, line.model].filter(Boolean)) {
      const key = pair(line.orderNumber, sku);
      if (!aliases.has(key)) aliases.set(key, new Set());
      aliases.get(key)!.add(line.msn);
    }
  }
  if (!lpns.length && !aliases.size) return { choices: [] };
  // Resolve all candidates before deciding uniqueness, including delivered
  // returns. A page of the inventory board could hide a conflicting unit.
  const rows = await prisma.wmsInventoryItem.findMany({
    where: {
      AND: { OR: [{ asnOnly: false }, { asnOpen: true }] },
      OR: [{ lpn: { in: lpns } }, ...lines.map(l => ({
        orderNumber: { equals: l.orderNumber, mode: "insensitive" as const },
        sku: { in: [l.sku, l.model].filter(Boolean), mode: "insensitive" as const },
      }))],
    },
    select: { lpn: true, status: true, serialNumber: true, orderNumber: true, sku: true, trackingNumber: true, asn: true },
    orderBy: [{ receivedDate: "desc" }, { lpn: "asc" }],
  });
  const targets = rows.map((row): ScanTarget => {
    const asn = row.asn as AsnUnit | null;
    return {
      id: row.lpn, value: row.lpn, kind: "LPN", detail: row.status, order: row.orderNumber,
      tracking: row.trackingNumber, sku: row.sku, serial: row.serialNumber || asn?.serialNumber,
      serialAliases: asn?.serialNumber && row.serialNumber && row.serialNumber !== asn.serialNumber ? [asn.serialNumber] : [],
      sscc: asn?.sscc, msn: [...(aliases.get(pair(row.orderNumber, row.sku)) ?? [])],
    };
  });
  const choices = findScanChoices(targets, keys, true);
  if (choices.length !== 1) return { choices };
  const board = await queryWmsInventory({ exactLpn: choices[0].value, hideDelivered: false });
  if (!board.items.length) throw new Error("Inventory changed. Read the label again.");
  board.items[0].ignoredSerialSuffix = choices[0].ignoredSerialSuffix;
  return { choices, board };
}
