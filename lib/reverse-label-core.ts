import ExcelJS from "exceljs";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { WAREHOUSE_TIMEZONE } from "./pick-waves-manifest-core";
import { RelayError } from "./api-relay/model";

export type Unit = { lpn: string; orderNumber: string; sku: string };
export type ReverseCall = (operation: "upload" | "match" | "generate", body: string) => Promise<unknown>;

export async function uploadWorkbook(items: Unit[], day: string) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Sheet1");
  sheet.addRow(["Date Requested ", null, null, "Reason Code ", null, "H# ", "MS# ", "Model # ", "Serial # ", "Vendor RA# ", "Request Number ", "LPN"]);
  for (const item of items) {
    const row = sheet.addRow([new Date(day + "T00:00:00Z"), null, null, "Delivered", null, item.orderNumber,
      null, item.sku, null, "Home Depot", "Home Depot", item.lpn]);
    row.getCell(1).numFmt = "mm/dd/yyyy";
  }
  return Buffer.from(await workbook.xlsx.writeBuffer()).toString("base64");
}

// The WMS grid converts a warehouse wall-clock midnight to UTC before posting.
export function requestMidnight(day: string) {
  const utc = new Date(day + "T00:00:00Z");
  const hour = new Intl.DateTimeFormat("en-US", { timeZone: WAREHOUSE_TIMEZONE, hour: "2-digit", hourCycle: "h23" }).format(utc);
  return new Date(utc.getTime() + (24 - Number(hour)) % 24 * 3600000).toISOString();
}

const uid = z.number().int().positive();
const matched = z.object({
  DateRequested: z.string(), OrderNumber: z.string(), ReasonForReturn: z.literal("Delivered"),
  TrackingNumber: z.string(), PartNumber: z.string(), SerialNumber: z.string(),
  RMANumber: z.literal("Home Depot"), RequestNumber: z.literal("Home Depot"),
  MatchingLPN: z.string(), Status: z.string(), Location: z.string(), Result: z.string().nullable(),
  ReversePrintStatus: z.string(), POAIHDL_UID: uid, POAI_UID: uid, POAH_UID: uid,
  eStyleOrderNumber: z.number().int(),
});
export type Match = z.infer<typeof matched>;
const identity = z.object({
  LPN: z.string().nullish(), MatchingLPN: z.string().nullish(), OrderNumber: z.string(),
  PartNumber: z.string(), ReversePrintStatus: z.string(),
});
const norm = (v?: string | null) => v?.trim().toUpperCase();
function sameUnit(unit: Unit, row: z.infer<typeof identity>) {
  return norm(row.MatchingLPN) === unit.lpn && (!row.LPN || norm(row.LPN) === unit.lpn)
    && norm(row.OrderNumber) === norm(unit.orderNumber) && norm(row.PartNumber) === norm(unit.sku);
}
const envelope = z.object({ Success: z.literal(true), Data: z.unknown() });

export async function wmsData(response: Promise<unknown>) {
  const reply = z.object({ ok: z.literal(true), status: z.number().min(200).max(299), body: z.string() }).parse(await response);
  return envelope.parse(JSON.parse(reply.body)).Data;
}

export function reviewRows(units: Unit[], data: unknown, day: string) {
  const rows = z.array(z.unknown()).parse(data);
  const ids = rows.map(r => identity.safeParse(r).data);
  return units.map(unit => {
    const indexes = ids.flatMap((r, i) => r && [norm(r.LPN), norm(r.MatchingLPN)].includes(unit.lpn) ? [i] : []);
    const index = indexes[0], id = ids[index];
    if (indexes.length !== 1 || !id || !sameUnit(unit, id)) {
      return { message: "Missing, duplicate or conflicting WMS match" };
    }
    const status = id.ReversePrintStatus.trim();
    if (status !== "Pending RMA Processing") return { message: status || "Unknown WMS status" };
    const row = matched.safeParse(rows[index]).data;
    if (!row || norm(id.LPN) !== unit.lpn || row.Result !== null ||
        row.DateRequested.split("T")[0] !== day) return { message: "Check WMS identifiers or date" };
    return { message: status, row: { ...row, DateRequested: requestMidnight(day) } };
  });
}

export function gridBody(value: unknown, generate = false) {
  const row = matched.parse(value);
  const json = JSON.stringify([{ ...row, DateRequested: new Date(row.DateRequested).toISOString(),
    uid: 0, boundindex: 0, uniqueid: randomUUID(), visibleindex: 0 }]);
  return generate ? new URLSearchParams({ json, dpi: "203" }).toString() : json;
}

export function verifyResult(data: unknown, previous: Match, generate = false) {
  // Never associate label output by position in a multi-row response.
  const [raw] = z.array(z.unknown()).length(1).parse(data);
  const row = matched.parse(raw);
  if (!sameUnit({ lpn: norm(previous.MatchingLPN)!, orderNumber: previous.OrderNumber, sku: previous.PartNumber }, identity.parse(raw)) ||
      row.POAIHDL_UID !== previous.POAIHDL_UID || row.POAI_UID !== previous.POAI_UID || row.POAH_UID !== previous.POAH_UID ||
      row.Result?.trim() !== "Processed" || row.ReversePrintStatus.trim() !== (generate ? "Label Printed - Apply to Unit" : "Ready to Print")) {
    throw new RelayError("Unexpected WMS result.", 409);
  }
  return { ...row, DateRequested: previous.DateRequested };
}

export function verifyLabel(data: unknown, previous: Match) {
  const result = z.object({ Labels: z.string().max(64000), matchingInventory: z.array(z.unknown()) }).parse(data);
  const row = verifyResult(result.matchingInventory, previous, true);
  const zpl = result.Labels.trim();
  const codes = zpl.match(/\^[A-Z0-9]{2}/g) ?? [];
  const allowed = new Set(["^XA","^XZ","^CF","^FO","^GB","^FS","^FR","^FD","^FB","^BY","^BC","^A0","^FH","^CI"]);
  const barcode = zpl.match(/\^BC[^\^]*\^FD([^\^]*)\^FS/);
  if (!zpl.startsWith("^XA") || !zpl.endsWith("^XZ") || /[~\x00-\x08\x0b\x0c\x0e-\x1f]/.test(zpl)
      || codes.some(c => !allowed.has(c)) || codes.length !== zpl.split("^").length - 1
      || ["^XA","^XZ","^BC"].some(c => codes.filter(v => v === c).length !== 1)
      || barcode?.[1] !== previous.MatchingLPN) throw new RelayError("Unexpected label or barcode.", 409);
  return { row, zpl: result.Labels };
}
