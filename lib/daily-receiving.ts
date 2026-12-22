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
  eta?: string | null;
  shipper?: string;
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

// Compatibility for older syncs that did not save a per-LPN receiving snapshot.
// One inventory row per LPN. A report receipt and an ASN scan are two ways to
// confirm the same unit. Disappearing from the open ASN list proves neither.
export function summarizeReceiving(day: string, units: Unit[], syncedAt: Date | null) {
  const byShipment = new Map<number, Shipment>();
  for (const row of units) {
    const a = row.asn as AsnUnit | null;
    if (!a || a.eta !== day || a.lpn !== row.lpn || !Number.isInteger(a.shipmentImportUid)) continue;
    const shipment = byShipment.get(a.shipmentImportUid) ?? {
      id: a.shipmentImportUid,
      carrier: a.carrier || a.shipperName || a.shipper || "",
      trailer: a.equipment || "",
      bill: a.billOfLading || "",
      expected: Math.max(0, a.expected - a.cancelled + a.overages),
      cancelled: a.cancelled,
      overages: a.overages,
      received: 0,
      open: false,
      status: a.shipmentStatus,
    };
    if (row.asnOpen) {
      shipment.open = true;
      shipment.status = a.shipmentStatus;
    }
    const receipt =
      !row.asnOnly &&
      !row.reportPending &&
      a.orderNumber &&
      a.sku &&
      key(a.orderNumber) === key(row.orderNumber) &&
      key(a.sku) === key(row.sku) &&
      parseLookup("date", row.receivedDate)?.query;
    if (a.received === true || (receipt && receipt <= day)) shipment.received++;
    byShipment.set(shipment.id, shipment);
  }
  const shipments = [...byShipment.values()].filter((s) => s.expected || s.received);
  let received = 0,
    expected = 0,
    complete = 0;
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
  shipments.sort(
    (a, b) =>
      Number(a.received === a.expected) - Number(b.received === b.expected) ||
      a.carrier.localeCompare(b.carrier) ||
      a.id - b.id,
  );
  return {
    day,
    shipments,
    received,
    expected,
    complete,
    asOf: syncedAt?.toISOString() ?? null,
    current: !!syncedAt && warehouseCalendarDay(syncedAt) === day,
  };
}

// Private, per-sync evidence. Only shipment counts leave the server. The first
// audit already records its inventory sync ID, so that sync is the day's plan.
type Load = Shipment & { lpns: string[] };
type Evidence = {
  day: string;
  loads: Load[];
  receipts: { lpn: string; shipment: number | null; undated: boolean }[];
  origins: Record<string, { shipper: string; eta: string | null; trailer: string }>;
};

export function receivingEvidence(day: string, rows: Unit[]): Evidence {
  const loads = new Map<number, Load>();
  const receipts: Evidence["receipts"] = [];
  const origins: Evidence["origins"] = {};
  for (const row of rows) {
    const raw = row.asn as AsnUnit | null;
    const a = raw && raw.lpn === row.lpn && Number.isInteger(raw.shipmentImportUid) ? raw : null;
    const reported = !row.asnOnly && !row.reportPending && parseLookup("date", row.receivedDate)?.query;
    const matches =
      a &&
      a.orderNumber &&
      a.sku &&
      key(a.orderNumber) === key(row.orderNumber) &&
      key(a.sku) === key(row.sku);
    const scan = a?.received && parseLookup("date", a.scanDate)?.query;
    // WMS may attach the ASN hours after the LPN receipt. Count that LPN only
    // once, even if both sources eventually confirm it.
    const date = reported || scan;
    const undated = !date && !!a?.received;
    if (date === day || undated) {
      const shipment = a && (matches || a.received) ? a.shipmentImportUid : null;
      if (shipment && a)
        origins[shipment] = { shipper: a.shipper || a.carrier || "", eta: a.eta, trailer: a.equipment || "" };
      receipts.push({ lpn: row.lpn, shipment, undated });
    }
    if (!a || !row.asnOpen) continue;
    let load = loads.get(a.shipmentImportUid);
    if (!load) {
      load = {
        id: a.shipmentImportUid,
        eta: parseLookup("date", a.eta)?.query ?? null,
        shipper: a.shipper || "",
        carrier: a.carrier || a.shipperName || a.shipper || "",
        trailer: a.equipment || "",
        bill: a.billOfLading || "",
        open: true,
        status: a.shipmentStatus,
        expected: Math.max(0, a.expected - a.cancelled + a.overages),
        cancelled: a.cancelled,
        overages: a.overages,
        received: 0,
        lpns: [],
      };
      loads.set(load.id, load);
    }
    if (a.received || (matches && reported && reported <= day)) load.received++;
    else if (!/^cancel(?:l)?ed$/i.test(a.status?.trim() ?? "")) load.lpns.push(row.lpn);
  }
  return { day, loads: [...loads.values()], receipts, origins };
}

export async function captureReceiving(tx: Prisma.TransactionClient, day: string) {
  const rows = await tx.wmsInventoryItem.findMany({
    where: {
      OR: [
        { asnOpen: true },
        { receivedDate: day },
        { asn: { path: ["scanDate"], equals: day } },
        { asnLastSeenAt: warehouseDayRange(day), asn: { path: ["received"], equals: true } },
      ],
    },
    select: {
      lpn: true,
      asn: true,
      asnOpen: true,
      asnOnly: true,
      reportPending: true,
      orderNumber: true,
      sku: true,
      receivedDate: true,
    },
  });
  return receivingEvidence(day, rows);
}

type Breakdown = {
  auditAt: string | null;
  additional: number;
  extraLoads: { id: number | null; shipper: string; eta: string | null; trailer: string; units: number }[];
  total: number;
  announced: Shipment[];
  overdue: number;
};
export type DailyReceiving = ReturnType<typeof summarizeReceiving> & { breakdown?: Breakdown };

function outstanding(load: Load): Shipment {
  const { lpns, ...shipment } = load;
  return {
    ...shipment,
    received: 0,
    expected: Math.min(lpns.length, Math.max(0, load.expected - load.received)),
  };
}

export function receivingProgress(
  current: Evidence,
  asOf: Date,
  baseline?: { evidence: Evidence; startedAt: Date },
): DailyReceiving {
  const { day } = current;
  const plan = baseline?.evidence ?? current;
  const known = new Set(plan.loads.map((s) => s.id));
  const open = new Map(current.loads.map((s) => [s.id, s]));
  const receipts = new Map(current.receipts.map((r) => [r.lpn, r]));
  const credited = new Set<string>();
  const shipments: Shipment[] = [];
  let expected = 0,
    received = 0,
    complete = 0,
    overdue = 0;
  for (const load of plan.loads) {
    if (!load.eta || load.eta > day) continue;
    const s = outstanding(load);
    if (!s.expected) continue;
    const latest = open.get(load.id);
    s.open = !!latest;
    for (const lpn of load.lpns) {
      if (s.received === s.expected) break;
      if (receipts.get(lpn)?.shipment === s.id && !credited.has(lpn)) {
        s.received++;
        credited.add(lpn);
      }
    }
    if (s.received === s.expected) {
      complete++;
      s.status = "Received";
    } else if (!latest) s.status = "Closed · verify receipts";
    else if (s.received) s.status = "Partially received";
    else s.status = latest.status;
    if (load.eta < day) overdue += s.expected - s.received;
    expected += s.expected;
    received += s.received;
    shipments.push(s);
  }
  shipments.sort(
    (a, b) =>
      Number(a.expected === a.received) - Number(b.expected === b.received) ||
      (a.eta ?? "").localeCompare(b.eta ?? "") ||
      a.id - b.id,
  );
  // Only a change from a known outstanding LPN can date an otherwise
  // undated ASN receipt. Do not count old scans again on the next day.
  const extras = new Map<number | null, number>();
  let additional = 0;
  for (const r of receipts.values()) {
    if (r.undated || credited.has(r.lpn)) continue;
    additional++;
    extras.set(r.shipment, (extras.get(r.shipment) ?? 0) + 1);
  }
  const extraLoads = [...extras].map(([id, units]) => ({
    id,
    units,
    ...(id ? current.origins[id] : { shipper: "No matched ASN", eta: null, trailer: "" }),
  }));
  const announced = current.loads
    .filter((s) => !known.has(s.id))
    .map(outstanding)
    .filter((s) => s.expected > 0);
  return {
    day,
    asOf: asOf.toISOString(),
    current: warehouseCalendarDay(asOf) === day,
    shipments,
    expected,
    received,
    complete,
    breakdown: {
      auditAt: baseline?.startedAt.toISOString() ?? null,
      additional,
      extraLoads,
      total: received + additional,
      announced,
      overdue,
    },
  };
}

type Summary = { inbound?: Evidence; daily?: DailyReceiving };
async function progress(tx: Prisma.TransactionClient, day: string, historical: boolean): Promise<DailyReceiving> {
  const sync = await tx.wmsInventorySync.findFirst({
    where: {
      createdAt: historical ? warehouseDayRange(day) : undefined,
      asnSummary: { not: Prisma.AnyNull },
    },
    orderBy: { createdAt: "desc" },
    select: { id: true, createdAt: true, asnSummary: true },
  });
  const { inbound, daily } = (sync?.asnSummary ?? {}) as Summary;
  if (sync && inbound?.day === day) {
    const first = await tx.propertyAudit.findFirst({
      where: { startedAt: warehouseDayRange(day), mode: { in: ["walk", "cancelled"] } },
      orderBy: [{ startedAt: "asc" }, { id: "asc" }],
      select: { sources: true, startedAt: true },
    });
    const id = (first?.sources as { inventoryId?: string } | undefined)?.inventoryId;
    const source =
      id === sync.id
        ? sync
        : id
          ? await tx.wmsInventorySync.findUnique({ where: { id }, select: { asnSummary: true } })
          : null;
    const plan = (source?.asnSummary as Summary | null)?.inbound;
    return receivingProgress(
      inbound,
      sync.createdAt,
      first && plan?.day === day ? { evidence: plan, startedAt: first.startedAt } : undefined,
    );
  }
  if (historical)
    return daily?.day === day && daily.current && Array.isArray(daily.shipments)
      ? daily
      : summarizeReceiving(day, [], null);
  // Legacy installations have no captured LPN set. Never infer an old
  // baseline using tomorrow's inventory.
  const rows = await tx.wmsInventoryItem.findMany({
    where: { asn: { path: ["eta"], equals: day } },
    select: {
      lpn: true,
      asn: true,
      asnOpen: true,
      asnOnly: true,
      reportPending: true,
      orderNumber: true,
      sku: true,
      receivedDate: true,
    },
  });
  return summarizeReceiving(day, rows, sync?.createdAt ?? null);
}
export function dailyReceiving(tx: Prisma.TransactionClient, day: string) {
  return progress(tx, day, false);
}
export function savedReceiving(tx: Prisma.TransactionClient, day: string) {
  return progress(tx, day, true);
}
