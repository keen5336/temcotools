import assert from "node:assert/strict";
import test from "node:test";
import type { Delivery } from "./dmp-deliveries";
import { labelPlan, receivingLabelDate } from "./property-label-plan";
import { drawing, renderPropertyLabel } from "./property-label";

const today = "2026-12-18",
  dispatch = "2026-12-19";
const item = {
  lpn: "00-000G-00007FRYM",
  orderNumber: "O123",
  sku: "LTCS20020S",
  trackingNumber: "ALSHA02R3T",
  serialNumber: "ABC123",
  description: "WIDE ^XZ ~JA " + "REFRIGERATOR ".repeat(30),
  deliveryDate: dispatch,
  customerName: "Test",
  route: "SH01",
  lane: "STG-10-A",
};
const pick = { dispatch, route: item.route, lane: item.lane };
const line = {
  id: "1",
  number: "1",
  sku: "101",
  model: item.sku,
  msn: item.trackingNumber,
  quantity: 1,
  serial: "ABC123",
};
const delivery: Delivery = {
  id: "d",
  order: item.orderNumber,
  scheduled: dispatch,
  day: dispatch,
  lines: [line],
  conflict: false,
  outcome: "Order processed",
  events: [],
  proposed: "",
};
test("4x6 photos retain tracking suffix, category, full Code 128 payload and bounded description", () => {
  for (const [lpn, trackingNumber, category] of [
    [item.lpn, item.trackingNumber, "THD"],
    ["DTR018367176", "39678120", "STH"],
  ]) {
    const d = { ...item, lpn, trackingNumber };
    const { texts, barcode } = drawing(d, "standard", false);
    const values = texts.map((t) => t.value);
    for (const value of [category, trackingNumber.slice(-4), "12/19/26", "STG-10-A", lpn])
      assert.ok(values.includes(value));
    assert.ok(barcode.x >= 10 * barcode.moduleSize);
    assert.equal(texts.filter((t) => t.y >= 715 && t.y < 850).length, 3);
    const zpl = renderPropertyLabel(d, "standard");
    assert.match(zpl, /\^PW812\^LL1218/);
    assert.ok(zpl.includes("^FD>:" + lpn + "^FS"));
    assert.equal(zpl.match(/\^XZ/g)?.length, 1);
    assert.ok(!zpl.includes("~JA"));
  }
  assert.throws(() => renderPropertyLabel({ ...item, lpn: "123^XZ" }, "standard"));
  assert.ok(drawing(item, "mars", true).texts.some((t) => t.value.includes("DO NOT APPLY")));
});
test("first date prints, changes relabel, dispatch combines both in a pick", () => {
  assert.equal(labelPlan(item, [delivery], null, today).labelKind, "standard");
  assert.equal(labelPlan(item, [delivery], null, today, undefined, today).labelKind, "standard");
  assert.equal(labelPlan(item, [delivery], null, today, pick, today).labelKind, "pick");
  assert.equal(labelPlan(item, [], null, today, pick).labelKind, "pick");
  assert.equal(labelPlan(item, [delivery], null, today, { ...pick, lane: "" }).labelKind, "hold");
  assert.equal(labelPlan(item, [delivery], null, today, { ...pick, dispatch: today }).labelKind, "pick");
  assert.equal(
    labelPlan(
      item,
      [{ ...delivery, day: today, scheduled: today, outcome: "Missed with attempt" }, delivery],
      null,
      today,
    ).labelDate,
    dispatch,
  );
});
test("require evidence of this specific unit before sending to MARS", () => {
  const cancelled = { ...delivery, outcome: "Cancelled" };
  const decision = labelPlan(item, [cancelled], null, today);
  assert.equal(decision.labelKind, "mars");
  assert.equal(decision.labelSerial, "ABC123");
  for (const evidence of [
    [delivery, cancelled],
    [{ ...cancelled, conflict: true }],
    [{ ...cancelled, proposed: dispatch }],
    [{ ...cancelled, lines: [{ ...line, serial: "" }] }],
    [{ ...cancelled, lines: [{ ...line, model: "REVISIT" }] }],
    [{ ...cancelled, lines: [{ ...line, quantity: 2 }] }],
    [{ ...cancelled, lines: [{ ...line, model: "OTHER" }] }],
  ]) {
    assert.notEqual(labelPlan(item, evidence, null, today).labelKind, "mars");
  }
  assert.equal(labelPlan(item, [cancelled], null, today, pick).labelKind, "mars");
  assert.equal(labelPlan(item, [{ ...delivery, outcome: "Delivered" }], null, today).labelKind, "hold");
});

test("only matched zero-quantity cancellations send a unit to MARS, even if staged", () => {
  const canceled = { ...delivery, outcome: "Cancelled", lines: [{ ...line, quantity: 0 }] };
  assert.equal(labelPlan(item, [canceled], null, today, pick).labelKind, "mars");
  for (const lines of [
    [{ ...line, quantity: 0, msn: "DIFFERENT" }],
    [
      { ...line, quantity: 0 },
      { ...line, quantity: 0 },
    ],
  ])
    assert.equal(labelPlan(item, [{ ...canceled, lines }], null, today, pick).labelKind, "hold");
  assert.equal(labelPlan(item, [delivery, canceled], null, today, pick).labelKind, "hold");
  const replacement = { ...delivery, lines: [{ ...line, msn: "OTHER", serial: "OTHER" }] };
  assert.equal(labelPlan(item, [replacement, delivery], null, today, pick).labelKind, "pick");
  assert.equal(
    labelPlan(item, [{ ...delivery, lines: [{ ...line, quantity: 0 }] }], null, today, pick).labelKind,
    "pick",
  );
  const text = drawing(item, "mars", false).texts.map((t) => t.value);
  assert.ok(text.includes("MARS ITEM") && !text.includes("CANCELED"));
});

test("six identical washers on one MSN, only the cancelled serial goes to MARS", () => {
  const lines = Array.from({length:6}, (_,i) => ({...line, id:String(i), serial:"SERIAL"+i, cancelled:i===3}));
  for (const [i, l] of lines.entries()) {
    const unit = {...item, serialNumber:l.serial};
    assert.equal(labelPlan(unit,[{...delivery,lines}],null,today,pick).labelKind,i===3?"mars":"pick");
    assert.equal(labelPlan(unit,[{...delivery,lines}],null,today).labelKind,i===3?"mars":"standard");
  }
  assert.equal(labelPlan({...item,serialNumber:""},[{...delivery,lines}],null,today,pick).labelKind,"hold");
  assert.equal(labelPlan(item,[{...delivery,outcome:"Missed with attempt"}],null,today,pick).labelKind,"pick");
  assert.equal(labelPlan(item,[delivery],null,today,undefined,dispatch).labelKind,"");
});

test("use only the original appointment of the matching receiving unit", () => {
  const asn = { ...item, appointmentDate: "2026-12-30" };
  assert.equal(receivingLabelDate(item, asn), "2026-12-30");
  assert.equal(receivingLabelDate(item, null), null);
  for (const key of ["lpn", "orderNumber", "sku", "serialNumber"]) {
    assert.equal(receivingLabelDate({ ...item, [key]: "OTHER" }, asn), null);
  }
  assert.equal(receivingLabelDate(item, { ...asn, appointmentDate: "2026-02-30" }), null);
});
