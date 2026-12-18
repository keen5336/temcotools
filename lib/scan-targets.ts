import { prisma } from "./db/warehouse";
import type { ScanTarget } from "./scan-match";
import type { AsnUnit } from "./wms-receiving";

const key = (v?: string | null) => v?.trim().toUpperCase() || "";
const lineKey = (order?: string | null, sku?: string | null) => JSON.stringify([key(order), key(sku)]);

// Scope serial and MSN aliases to the unit and the locked manifest. Never
// rebuild a wave or change a Final just to support a new input method.
export async function withScanAliases(targets: ScanTarget[], snapshotId: string | null) {
  const [inventory, manifest] = await Promise.all([
    prisma.wmsInventoryItem.findMany({
      where: { lpn: { in: targets.filter(t => t.kind === "LPN").map(t => key(t.value)) } },
      select: { lpn: true, orderNumber: true, sku: true, serialNumber: true, asn: true },
    }),
    snapshotId ? prisma.routeManifestItem.findMany({
      where: { snapshotId, isServiceOrAccessory: false, msnNumber: { not: null } },
      select: { customerOrderNumber: true, sku: true, description: true, msnNumber: true },
    }) : [],
  ]);
  const labels = new Map(inventory.map(r => [key(r.lpn), r]));
  const msns = new Map<string, Set<string>>();
  const byModel = new Map<string, Set<string>>();
  for (const m of manifest) {
    if (!m.msnNumber || !m.customerOrderNumber) continue;
    // Inventory commonly uses the leading model in place of the retail SKU.
    const exact = lineKey(m.customerOrderNumber, m.sku);
    const model = lineKey(m.customerOrderNumber, key(m.description).split(/\s+/)[0]);
    if (!msns.has(exact)) msns.set(exact, new Set());
    msns.get(exact)!.add(m.msnNumber);
    if (!byModel.has(model)) byModel.set(model, new Set());
    byModel.get(model)!.add(m.msnNumber);
  }
  return targets.map(t => {
    const row = t.kind === "LPN" ? labels.get(key(t.value)) : undefined;
    const reportMatches = row && (!t.order || key(row.orderNumber) === key(t.order)) &&
      (!t.sku || key(row.sku) === key(t.sku));
    const a = row?.asn as AsnUnit | null;
    const same = a && (!a.orderNumber || !t.order || key(a.orderNumber) === key(t.order)) &&
      (!a.sku || !t.sku || key(a.sku) === key(t.sku));
    const serials = [...new Set([t.serial, reportMatches ? row.serialNumber : null, same ? a.serialNumber : null]
      .filter((s): s is string => !!s))];
    const line = lineKey(t.order, t.sku);
    return { ...t, msn: t.sku ? [...(msns.get(line) ?? byModel.get(line) ?? [])] : [],
      serial: serials[0] ?? null, serialAliases: serials.slice(1), sscc: same ? a.sscc : null };
  });
}

export async function marsScanTargets(): Promise<ScanTarget[]> {
  const units = await prisma.marsUnit.findMany({ select: {
    id: true, requestNumber: true, serialNumber: true, modelNumber: true, orderNumber: true, vendor: true,
  } });
  return units.map(m => ({ id: m.id, kind: "Request", value: m.requestNumber, serial: m.serialNumber,
    sku: m.modelNumber, order: m.orderNumber, detail: m.vendor }));
}
