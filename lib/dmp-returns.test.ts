import assert from "node:assert/strict";
import test from "node:test";
import { combine, followUps, parseDeliveries, report, type Delivery, type SyncPlan } from "./dmp-deliveries";
import { linkReturns, returnNote } from "./dmp-returns";
import type { MarsReturn } from "./mars/sync";
import { labelPlan } from "./property-label-plan";

const day = "2026-12-28";
const plan: SyncPlan = { mode: "morning", today: day, dispatch: day, dates: [day], inventoryAt: null,
  budget: 0, previous: null, skippedDates: 0, seeds: [] };
const note = "Return Request #1234567 created in MARS for item#MODEL-1/ serial #OLD123.";
const line = { id: "10", number: "1", sku: "101", model: "MODEL-1", serial: "OLD123", msn: "AMSH123456", quantity: 1 };
const original: Delivery = { id: "11", order: "A", day, scheduled: day, outcome: "Delivered", events: [],
  conflict: false, proposed: "", lines: [line], notes: [note], reviewSignals: ["replacement or exchange"] };
const later: Delivery = { ...original, id: "12", day: "2026-12-29", scheduled: "2026-12-29",
  lines: [{ ...line, id: "20", msn: "AMSH123457", serial: "NEW123" }] };
const row: MarsReturn = { requestNumber: "1234567", orderNumber: "A", modelNumber: line.model,
  serialNumber: line.serial, msNumber: line.msn, reasonCode: "DEFECTIVE", returnStatus: "NOT SHIPPED",
  vendorRaNumber: "", requested: day };
const job = { kind: "date" as const, query: day, reason: "date", deliveries: [original] };

test("morning checks every physical order once even when the date matched, retaining UUID recovery", () => {
  const seed = { order: "A", reason: "Physical inventory", msn: line.msn, sku: line.model, serial: line.serial };
  const draft = { ...plan, seeds: [seed, { ...seed, lpn: "SECOND" }, { ...seed, order: "12345678-ABCD-4123-ADEF-000000000000" }] };
  assert.deepEqual(followUps(draft, [job]).map(t => [t.kind,t.query]), [["order","A"],["msn",line.msn]]);
  assert.equal(followUps({ ...draft, mode: "date", seeds: [seed] }, [job]).length, 0);
  assert.equal(followUps({ ...plan, seeds: [{ ...seed, reason: "Manifest" }] }, [job]).length, 0);
  assert.equal(report(draft, [job], []).issues[0].reason, "Order details unavailable");
  assert.equal(report(draft, [job], followUps(draft, [job])).issues[0].reason, "Awaiting order details");
});

test("sync notes keep separate line metadata through repeat lookups without exposing it in manual previews", () => {
  const raw = { referenceId: "11", deliveryDate: day, customerDetail: { custOrdId: "A" },
    originalMSN: "amsh123456", deliveryDetail: { poDetailList: [{ msNbr: "AMSH123457",
      lineLevelDetailList: [{ modelNbr: "MODEL-1", quantity: 1 }] }] },
    deliveryNoteList: [1,2].map(lineNumber => ({ deliveryNoteText: note, lineNumber, label:"PO",
      referenceId: "11", poNumber:"0001", workOrderNo:"ABC", lastUpdUserId:"user", extra:"ignored" })) };
  const body = JSON.stringify([{ currentOrder: raw }]);
  const query = { kind: "order" as const, query: "A" };
  const [d] = parseDeliveries(body,query,true);
  const [bare] = parseDeliveries(body,query);
  assert.equal(bare.noteMetadata,undefined);
  assert.equal(d.originalMsn,"AMSH123456");
  assert.equal(d.noteMetadata?.[0].poNumber,"0001");
  assert.ok(!JSON.stringify(d).includes("ignored"));
  const merged = combine(combine(d,d,true),bare,true);
  assert.deepEqual(merged.noteMetadata?.map(m=>m.lineNumber),["1","2"]);
  assert.deepEqual(merged.notes,[note,note]);
});

test("the repeated MARS note binds only to the original serial and links one later replacement", () => {
  assert.deepEqual(returnNote(note), { request:"1234567",model:"MODEL-1",serial:"OLD123" });
  for (const text of ["Please send to MARS", "Ignore " + note, note+" Cancelled", note.replace("OLD123","XXXXXXXX")])
    assert.equal(returnNote(text),null);
  const [b,a] = linkReturns([later,original],[row]);
  assert.equal(a.lines[0].returnChecks?.[0].state,"Matched");
  assert.equal(a.lines[0].relatedUnit?.serial,"NEW123");
  assert.equal(b.lines[0].returnChecks,undefined);
  assert.equal(b.lines[0].relatedUnit?.kind,"Original");
  assert.equal(b.lines[0].relatedUnit?.serial,"OLD123");
  assert.equal(original.lines[0].relatedUnit,undefined);
  assert.equal(linkReturns([{...original,order:"B"}],[row])[0].returnChecks?.[0].state,"Conflicting evidence");
});

test("multiple units, repeated MSN, conflicting export and unsupported guesses never link", () => {
  for (const replacement of [
    {...later,lines:[...later.lines,{...line,serial:"THIRD",msn:"OTHER"}]},
    {...later,originalMsn:"OTHER"},
    {...later,lines:[{...later.lines[0],msn:line.msn}]},
    {...later,lines:[{...later.lines[0],serial:""}]},
    {...later,outcome:"Cancelled"},
  ]) assert.equal(linkReturns([original,replacement],[row])[0].lines[0].relatedUnit,undefined);
  for (const rows of [undefined, [], [row,row], [{...row,msNumber:"OTHER"}], [{...row,serialNumber:"NEW123"}]])
    assert.equal(linkReturns([original,later],rows)[0].lines[0].relatedUnit,undefined);
  assert.equal(linkReturns([original,later].map(d=>({...d,reviewSignals:[]})),[row])[0].lines[0].relatedUnit,undefined);
});

test("an exact DMP return blocks duplicate cancellation labels, never moves the replacement", () => {
  const items = linkReturns([{...original,outcome:"Cancelled"},later],[]);
  const unit = { lpn:"LP", orderNumber:"A", sku:line.model, serialNumber:line.serial, trackingNumber:line.msn };
  const pick = { dispatch: later.day, route:"SH01", lane:"STG-10-A" };
  assert.equal(labelPlan(unit,items,null,day,pick).labelKind,"hold");
  assert.equal(labelPlan({...unit,serialNumber:"NEW123",trackingNumber:"AMSH123457"},items,null,day,pick).labelKind,"pick");
  const zero = { ...original, notes:[], outcome:"Order processed", lines:[{...line,quantity:0}] };
  assert.notEqual(labelPlan(unit,[zero],null,day).labelKind,"mars");
});
