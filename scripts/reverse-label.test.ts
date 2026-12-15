import test from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import { randomUUID } from "node:crypto";
import { gridBody, reviewRows, requestMidnight, uploadWorkbook, verifyResult, verifyLabel, wmsData, type ReverseCall } from "../lib/reverse-label-core";
import { warehouseCalendarDay } from "../lib/pick-waves-manifest-core";

const date = warehouseCalendarDay();
const unit = { orderNumber: "WN-001", sku: "0012345", lpn: "00-TEST-001" };
function match(lpn: string) {
  return { OrderNumber: unit.orderNumber, PartNumber: unit.sku, LPN: lpn, MatchingLPN: lpn,
    DateRequested: date + "T00:00:00", Status: "Placing   ", ReasonForReturn: "Delivered",
    TrackingNumber: "", SerialNumber: "", RMANumber: "Home Depot", RequestNumber: "Home Depot",
    Location: "", Result: null, ReversePrintStatus: "Pending RMA Processing", POAIHDL_UID: 123, POAI_UID: 456, POAH_UID: 789, eStyleOrderNumber: 0 };
}
const reply = (Data: unknown) => ({ ok: true, status: 200, body: JSON.stringify({ Success: true, Data }) });
const processed = (lpn: string) => ({ ...match(lpn), LPN: null, Result: "Processed", ReversePrintStatus: "Ready to Print" });
const label = (lpn: string) => ({
  Labels: "^XA^CF0,62,22\r\n^FO0,0^GB22,23,54^FS^FR^FDOrder^FS^FO40,1054^BY3^BCN,120,Y,N,N,A\r\n^FD" + lpn + "^FS\r\n^XZ\r\n",
  matchingInventory: [{ ...processed(lpn), ReversePrintStatus: "Label Printed - Apply to Unit" }],
});

test("workbook keeps the 12 source columns, real dates, string SKUs and leading zeroes", async () => {
  const base64 = await uploadWorkbook([unit, { ...unit, lpn: "00002" }], "2026-12-15");
  const sheet = XLSX.read(base64, { type: "base64" }).Sheets.Sheet1;
  assert.equal(sheet["!ref"], "A1:L3");
  assert.equal(sheet.A2.v, 46371);
  assert.deepEqual("DFHJKL".split("").map(c => sheet[c+"2"].v),
    ["Delivered", unit.orderNumber, unit.sku, "Home Depot", "Home Depot", unit.lpn]);
  for (const c of "BCEGI") assert.equal(sheet[c+"2"], undefined);
  assert.equal(sheet.L3.v, "00002");
  assert.equal(requestMidnight("2026-12-15"), "2026-12-15T06:00:00.000Z");
  assert.equal(requestMidnight("2026-07-15"), "2026-07-15T05:00:00.000Z");
});

test("mixed batches use exact LPN, order and SKU, not row order or top-level Success", async () => {
  const units = ["A","B","C","D","E","F","G","H"].map(lpn => ({ ...unit, lpn }));
  const data = await wmsData(Promise.resolve(reply([
    { ...match("B"), ReversePrintStatus: "Item not On Hand!", POAI_UID: 0 },
    match("A"), { ...match("C"), ReversePrintStatus: "Already Processed" }, match("D"), match("D"),
    { ...match("E"), PartNumber: "X" }, { ...match("F"), POAH_UID: 0 },
    { ...match("G"), ReversePrintStatus: "New status" },
  ])));
  const items = reviewRows(units, data, date);
  assert.deepEqual(items.map(x => x.row?.MatchingLPN ?? "-"), ["A","-","-","-","-","-","-","-"]);
  assert.equal(items[1].message, "Item not On Hand!");
  assert.equal(items[2].message, "Already Processed");
  await assert.rejects(wmsData(Promise.resolve({ ok: true, status: 200, body: '{"Success":false,"Data":[]}' })));
});

test("match is a JSON array and print is a 203 dpi form, each bound to one verified unit", () => {
  const row = reviewRows([unit], [match(unit.lpn)], date)[0].row!;
  const [out] = JSON.parse(gridBody(row));
  assert.equal(out.LPN, undefined);
  assert.equal(out.MatchingLPN, unit.lpn);
  assert.equal(out.Status, "Placing   ");
  assert.equal(out.DateRequested, requestMidnight(date));
  const ready = verifyResult([processed(unit.lpn)], row);
  const form = new URLSearchParams(gridBody(ready, true));
  assert.equal(form.get("dpi"), "203");
  assert.equal(JSON.parse(form.get("json")!)[0].Result, "Processed");
  assert.throws(() => verifyResult([{ ...processed(unit.lpn), POAI_UID: 1000 }], row));
  assert.throws(() => verifyResult([processed("OTHER")], row));
  const result = label(unit.lpn);
  assert.equal(verifyLabel(result, ready).zpl, result.Labels);
  for (const Labels of [result.Labels + result.Labels, result.Labels.replace(unit.lpn, "X"), result.Labels.replace("^FO", "~JR^FO")]) {
    assert.throws(() => verifyLabel({ ...result, Labels }, ready));
  }
});

test("database claims serialize approvals, preserve saved ZPL, reconcile a full sync and hold lost replies", {
  skip: !process.env.REVERSE_TEST_DATABASE_URL,
}, async () => {
  const url = new URL(process.env.REVERSE_TEST_DATABASE_URL!);
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.pathname, "/reverse_label_test");
  assert.equal(process.env.DATABASE_URL, url.href);
  assert.ok(!process.env.TEMCO_DEV_MODE && !process.env.TEMCO_LIVE_DATABASE_URL);
  const { prisma } = await import("../lib/db/warehouse");
  const { advanceReverseLabel: advance, reviewReverseLabels: review, savedReverseLabel } = await import("../lib/reverse-label");
  const { queryWmsInventory, syncWmsInventoryFromWorkbook } = await import("../lib/wms-inventory");
  const operator = { userId: "one", connectionId: "tab1" };
  const lpns = Array.from({ length: 4 }, () => randomUUID().toUpperCase());
  const [a,b,c] = lpns;
  const calls: string[] = [];
  const call: ReverseCall = async (op, body) => {
    calls.push(op);
    if (op === "upload") return reply(lpns.map(match));
    if (op === "match") {
      const id = JSON.parse(body)[0].MatchingLPN;
      if (id === b) throw Error("timeout");
      return reply([processed(id)]);
    }
    return reply(label(a));
  };
  try {
    await prisma.wmsInventoryItem.createMany({ data: lpns.map(lpn => ({ ...unit, lpn, status: "Placing",
      trackingNumber: "", vendor: "", receivedDate: "", description: "" })) });
    const rows = await review(operator, lpns, call);
    const [second] = await review(operator, [a], call);
    const approve = (id: string) => advance(operator, id, "approve", call);
    await assert.rejects(advance({ ...operator, userId: "other" }, rows[0].id!, "approve", call));
    await assert.rejects(advance({ ...operator, connectionId: "other" }, rows[0].id!, "approve", call));
    const attempts = await Promise.allSettled([approve(rows[0].id!), approve(second.id!)]);
    assert.equal(attempts.filter(r => r.status === "fulfilled").length, 1);
    assert.equal(calls.filter(c => c === "match").length, 1);
    const [ready] = await review(operator, [a], call);
    assert.equal(ready.state, "ready");
    assert.equal((await advance(operator, ready.id!, "generate", call)).state, "saved");
    await assert.rejects(advance(operator, ready.id!, "generate", call));
    for (let n = 0; n < 2; n++) assert.equal((await savedReverseLabel(ready.id!)).zpl, label(a).Labels);
    assert.equal(calls.filter(c => c === "generate").length, 1);
    assert.equal((await approve(rows[1].id!)).state, "uncertain");
    await assert.rejects(approve(rows[1].id!));
    assert.equal((await review(operator, [b], call))[0].state, "uncertain");
    await prisma.wmsInventoryItem.update({ where: { lpn: c }, data: { status: "Changed" } });
    await assert.rejects(approve(rows[2].id!));
    await prisma.wmsReverseLabel.update({ where: { id: rows[3].id! }, data: { createdAt: new Date(0) } });
    await assert.rejects(approve(rows[3].id!));
    assert.equal(calls.filter(c => c === "match").length, 2);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet([{ ...unit, lpn: a, status: "Stock" }]));
    const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
    const board = async () => (await queryWmsInventory({ search: a })).items[0];
    assert.equal((await board()).reverse?.reportNote, null);
    await syncWmsInventoryFromWorkbook({ buffer, source: "wms_relay", filename: "test.xlsx", reportStartedAt: new Date(Date.now()+1000) });
    assert.equal((await board()).reverse?.reportNote, "Report changed · Placing → Stock");
    assert.equal((await board()).status, "Stock");
    assert.equal((await savedReverseLabel(ready.id!)).zpl, label(a).Labels);
  } finally {
    await prisma.$disconnect();
  }
});
