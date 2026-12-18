import { z } from "zod";
import { RelayError } from "./api-relay/model";

const shipmentSchema = z.object({
  Shipper: z.string().nullable().optional(), ShipperCodeName: z.string().nullable().optional(),
  PoShipmentImportUid: z.number().int().positive(),
  BlNumberContainer: z.string().nullable(), Equipment: z.string().nullable(),
  Eta: z.string().nullable(), Status: z.string(), Carrier: z.string().nullable(),
  LiveDrop: z.string().nullable(), Expected: z.number(), Cancelled: z.number(),
  RcvdUnits: z.number(), Overages: z.number(),
});

const text = z.string().trim().nullish();
const itemSchema = z.object({
  PoaiHdl_Uid: z.number().int().positive(), LPN: z.string().trim().min(1),
  PoahOrderNumber: text, PoaiTrackingNumber: text, PoAllocationItemPartNumber: text,
  PoPartsDescription: text, PoaiHdlSerialNumber: text, PoaiHdlSSCC: text,
  PoaiHdlStatus: text, PocdsAppointmentDate: text, IsRecived: z.boolean(),
  PoUnloadDetailScanDate: text, PoUnloadDetailScanTime: text,
});

// WMS renders four grids. Read only the inline JSON, never execute page scripts
// or retain the customer and employee fields in the source rows.
export function parseReceivingDetail(html: string, shipmentImportUid: number) {
  const id = html.match(/<input\b[^>]*\bid="shipmentImportUidHidden"[^>]*\bvalue="(\d+)"/i);
  if (!id || Number(id[1]) !== shipmentImportUid) throw new RelayError("Wrong or missing receiving shipment.", 502);
  const grids: unknown[][] = [];
  for (const match of html.matchAll(/^\s*"localData"\s*:\s*(\[[^\r\n]*\])\s*,?\s*$/gm)) {
    let rows: unknown;
    try { rows = JSON.parse(match[1]); } catch { continue; }
    if (Array.isArray(rows) && rows.some(row => row && typeof row === "object" && "PoaiHdl_Uid" in row)) grids.push(rows);
  }
  const result = z.array(itemSchema).safeParse(grids[0]);
  if (grids.length !== 1 || !result.success) throw new RelayError("Could not verify the receiving LPN grid.", 502);
  const labels = new Set<string>();
  const ids = new Set<number>();
  return result.data.map(row => {
    const lpn = row.LPN.toUpperCase();
    if (labels.has(lpn) || ids.has(row.PoaiHdl_Uid)) throw new RelayError("Duplicate unit in the receiving LPN grid.", 409);
    labels.add(lpn);
    ids.add(row.PoaiHdl_Uid);
    return {
      shipmentImportUid, unitId: row.PoaiHdl_Uid, lpn, sscc: row.PoaiHdlSSCC || null,
      orderNumber: row.PoahOrderNumber || null, trackingNumber: row.PoaiTrackingNumber || null,
      sku: row.PoAllocationItemPartNumber || null, description: row.PoPartsDescription || null,
      serialNumber: row.PoaiHdlSerialNumber || null, status: row.PoaiHdlStatus || null,
      received: row.IsRecived, scanDate: row.PoUnloadDetailScanDate?.slice(0, 10) || null,
      scanTime: row.PoUnloadDetailScanTime || null, appointmentDate: row.PocdsAppointmentDate?.slice(0, 10) || null,
    };
  });
}

type ReadWms = (operation: string, input: Record<string, string | number>) => Promise<unknown>;

// Pass one GetReceivingDetails row. The raw LiveDrop value includes spaces.
// RcvdUnits is the receipt count. Received is a separate status bucket.
export async function readReceivingLpns(call: ReadWms, shipment: unknown) {
  const s = shipmentSchema.parse(shipment);
  const response = await call("get_receiving_detail_lpn", {
    shipmentImportUid: s.PoShipmentImportUid, blNumberContainer: s.BlNumberContainer ?? "",
    equipment: s.Equipment ?? "", eta: s.Eta ?? "", state: 1, shipmentStatus: s.Status,
    carrier: s.Carrier ?? "", liveDrop: s.LiveDrop ?? "", expected: s.Expected,
    cancelled: s.Cancelled, received: s.RcvdUnits, overages: s.Overages,
  });
  const valid = z.object({ ok: z.literal(true), status: z.literal(200), body: z.string() }).safeParse(response);
  if (!valid.success) throw new RelayError("WMS receiving detail request failed.", 502);
  const units = parseReceivingDetail(valid.data.body, s.PoShipmentImportUid);
  // The list and the detail page are separate snapshots. A receipt can land
  // between them without changing which LPNs belong to the truck.
  const received = units.filter(unit => unit.received).length;
  const receiptDelta = received - s.RcvdUnits;
  return {
    units, expected: s.Expected, unitCountMatches: units.length === s.Expected,
    reportedReceived: s.RcvdUnits, received, receiptDelta,
    countsMatch: units.length === s.Expected && receiptDelta === 0,
  };
}

const groups = ["Late", "Today", "Tomorrow", "AfterTomorrow", "NoDate", "Arrived", "Unloading"] as const;

async function receivingRows(call: ReadWms, operation: string, status: string) {
  const response = z.object({ ok: z.literal(true), status: z.literal(200), body: z.string() })
    .safeParse(await call(operation, { status }));
  if (response.success) {
    try {
      const result = z.object({ Success: z.literal(true), Data: z.array(z.record(z.string(), z.unknown())) })
        .safeParse(JSON.parse(response.data.body));
      if (result.success) return result.data.Data;
    } catch { /* A login page or malformed body is never an empty shipment list. */ }
  }
  throw new RelayError(`WMS receiving list failed (${status}). No inventory changes saved.`, 502);
}

async function openShipments(call: ReadWms) {
  // A truck can move from a date bucket to Arrived or Unloading between reads.
  // Read those last and keep just one detail request per shipment.
  for (let attempt = 0; attempt < 2; attempt++) {
    const totals = (await receivingRows(call, "get_receiving_totals", "Late")).find(r => r.RefreshHere === "Shipments");
    if (!totals || groups.some(k => !Number.isInteger(totals[k]) || Number(totals[k]) < 0))
      throw new RelayError("Invalid WMS shipment totals.", 502);
    const expected = groups.reduce((sum, k) => sum + Number(totals[k]), 0);
    const shipments = new Map<number, z.infer<typeof shipmentSchema>>();
    for (const group of groups) {
      const rows = await receivingRows(call, "get_receiving_details", group);
      for (const row of rows) {
        const parsed = shipmentSchema.safeParse(row);
        if (!parsed.success) throw new RelayError(`Invalid WMS shipment in ${group}.`, 502);
        shipments.set(parsed.data.PoShipmentImportUid, parsed.data);
      }
    }
    if (shipments.size >= expected) return [...shipments.values()];
  }
  throw new RelayError("The WMS shipment list is incomplete. Refresh inventory again.", 502);
}

export async function fetchReceiving(call: ReadWms) {
  const shipments = await openShipments(call);
  const seen = new Set<string>();
  const items = [];
  let moving = 0;
  for (const shipment of shipments) {
    const detail = await readReceivingLpns(call, shipment);
    if (!detail.unitCountMatches && detail.units.length !== shipment.Expected - shipment.Cancelled + shipment.Overages)
      throw new RelayError(`Incomplete LPN list for shipment ${shipment.PoShipmentImportUid}. Refresh inventory again.`, 502);
    if (detail.receiptDelta) moving++;
    for (const unit of detail.units) {
      if (seen.has(unit.lpn)) throw new RelayError(`LPN ${unit.lpn} appears in multiple open ASNs. Check WMS.`, 409);
      seen.add(unit.lpn);
      items.push({
        ...unit, eta: shipment.Eta?.slice(0, 10) || null, shipmentStatus: shipment.Status.trim(),
        shipper: shipment.Shipper?.trim() || null, shipperName: shipment.ShipperCodeName?.trim() || null,
        carrier: shipment.Carrier?.trim() || null, equipment: shipment.Equipment?.trim() || null,
        billOfLading: shipment.BlNumberContainer?.trim() || null, liveDrop: shipment.LiveDrop?.trim() || null,
        expected: shipment.Expected, cancelled: shipment.Cancelled, overages: shipment.Overages,
      });
    }
  }
  return { shipments: shipments.length, items, moving };
}

export type ReceivingSnapshot = Awaited<ReturnType<typeof fetchReceiving>>;
export type AsnUnit = ReceivingSnapshot["items"][number];

// Keep one receiving request in flight alongside the workbook, even on a
// large day. Drain a failed pair before allowing the operator to retry.
export async function pullInventory<T>(report: () => Promise<T>, call: ReadWms) {
  const [workbook, receiving] = await Promise.allSettled([report(), fetchReceiving(call)]);
  if (workbook.status === "rejected") throw workbook.reason;
  if (receiving.status === "rejected") throw receiving.reason;
  return { workbook: workbook.value, receiving: receiving.value };
}
