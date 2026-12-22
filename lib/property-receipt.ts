import type { WmsInventoryItem } from "@prisma/client";
import type { AsnUnit } from "./wms-receiving";
import { parseLookup } from "./dmp-core";

type Inventory = Pick<
  WmsInventoryItem,
  "lpn" | "orderNumber" | "sku" | "asnOnly" | "reportPending" | "receivedDate" | "asn"
>;
export function receipt(row: Inventory) {
  const report = !row.asnOnly && !row.reportPending && parseLookup("date", row.receivedDate)?.query;
  if (report) return report;
  const asn = row.asn as AsnUnit | null;
  return asn?.received === true &&
    asn.lpn === row.lpn &&
    asn.orderNumber === row.orderNumber &&
    asn.sku === row.sku
    ? (parseLookup("date", asn.scanDate)?.query ?? null)
    : null;
}
