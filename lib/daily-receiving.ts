import { warehouseDayRange } from "./warehouse-days";
import { Prisma } from "@prisma/client";
import { warehouseCalendarDay } from "./pick-waves-manifest-core";
import type { AsnUnit } from "./wms-receiving";
import { parseLookup } from "./dmp-core";

type Unit = {
  lpn: string;
  asn: Prisma.JsonValue;
  asnOpen: boolean;
  asnOnly: boolean;
  reportPending: boolean;
  orderNumber: string;
  sku: string;
  receivedDate: string;
};
type Shipment = {
  id: number;
  carrier: string;
  trailer: string;
  bill: string;
  expected: number;
  received: number;
  open: boolean;
  status: string;
  cancelled: number;
  overages: number;
};

const key = (v?: string | null) => v?.trim().toUpperCase();

// ETA is the local inbound date, independent of dispatch and customer appointment.
// One inventory row per LPN. A report receipt and an ASN scan are two ways to
// confirm the same unit. Disappearing from the open ASN list proves neither.
export function summarizeReceiving(day: string, units: Unit[], syncedAt: Date | null) {
  const byShipment = new Map<number, Shipment>();
  for (const row of units) {
    const a = row.asn as AsnUnit | null;
    if (!a || a.eta !== day || a.lpn !== row.lpn || !Number.isInteger(a.shipmentImportUid)) continue;
    const shipment = byShipment.get(a.shipmentImportUid) ?? {
      id: a.shipmentImportUid, carrier: a.carrier || a.shipperName || a.shipper || "",
      trailer: a.equipment || "", bill: a.billOfLading || "",
      expected: Math.max(0, a.expected - a.cancelled + a.overages),
      cancelled: a.cancelled, overages: a.overages, received: 0,
      open: false, status: a.shipmentStatus,
    };
    if (row.asnOpen) {
      shipment.open = true;
      shipment.status = a.shipmentStatus;
    }
    const receipt = !row.asnOnly && !row.reportPending && a.orderNumber && a.sku &&
      key(a.orderNumber) === key(row.orderNumber) && key(a.sku) === key(row.sku) &&
      parseLookup("date", row.receivedDate)?.query;
    if (a.received === true || (receipt && receipt <= day)) shipment.received++;
    byShipment.set(shipment.id, shipment);
  }
  const shipments = [...byShipment.values()].filter(s => s.expected || s.received);
  let received = 0, expected = 0, complete = 0;
  for (const s of shipments) {
    // Extra receipts on one trailer must never clear a shortage on another.
    s.expected = Math.max(s.expected, s.received);
    received += s.received;
    expected += s.expected;
    if (s.received === s.expected) {
      complete++;
      s.status = "Received";
    } else if (!s.open) {
      s.status = "Closed · verify receipts";
    } else if (s.received) {
      s.status = "Partially received";
    }
  }
  shipments.sort((a, b) =>
    Number(a.received === a.expected) - Number(b.received === b.expected) ||
    a.carrier.localeCompare(b.carrier) || a.id - b.id);
  return {
    day, shipments, received, expected, complete,
    asOf: syncedAt?.toISOString() ?? null,
    current: !!syncedAt && warehouseCalendarDay(syncedAt) === day,
  };
}

export async function dailyReceiving(tx: Prisma.TransactionClient, day: string) {
  const sync = await tx.wmsInventorySync.findFirst({
    where: { asnSummary: { not: Prisma.AnyNull } },
    orderBy: { createdAt: "desc" }, select: { createdAt: true },
  });
  return receivingAt(tx, day, sync?.createdAt ?? null);
}

export async function receivingAt(tx: Prisma.TransactionClient, day: string, syncedAt: Date | null) {
  const units = await tx.wmsInventoryItem.findMany({
    where: { asn: { path: ["eta"], equals: day } },
    select: { lpn: true, asn: true, asnOpen: true, asnOnly: true, reportPending: true,
      orderNumber: true, sku: true, receivedDate: true },
  });
  return summarizeReceiving(day, units, syncedAt);
}
export type DailyReceiving = ReturnType<typeof summarizeReceiving>;

export async function savedReceiving(tx: Prisma.TransactionClient, day: string) {
  const sync = await tx.wmsInventorySync.findFirst({
    where: { createdAt: warehouseDayRange(day), asnSummary: { not: Prisma.AnyNull } },
    orderBy: { createdAt: "desc" }, select: { asnSummary: true },
  });
  const saved = (sync?.asnSummary as { daily?: DailyReceiving } | null)?.daily;
  return saved?.day === day && saved.current && Array.isArray(saved.shipments)
    ? saved : summarizeReceiving(day, [], null);
}
