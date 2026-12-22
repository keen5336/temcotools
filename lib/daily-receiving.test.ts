import assert from "node:assert/strict";
import test from "node:test";
import { receivingEvidence, receivingProgress } from "./daily-receiving";
import { dailyStages } from "./daily-stages";
import type { DailyCycle } from "./daily-cycle";
const day = "2026-12-21",
  tomorrow = "2026-12-22";
const startedAt = new Date(day + "T13:00Z"),
  evening = new Date(tomorrow + "T00:30Z");
function unit(lpn: string, id: number, expected: number, eta = day) {
  const fields = { lpn, orderNumber: "ORDER", sku: "SKU" };
  return {
    ...fields,
    receivedDate: "",
    asnOnly: false,
    reportPending: false,
    asnOpen: true,
    asn: {
      ...fields,
      shipmentImportUid: id,
      eta,
      expected,
      received: false,
      cancelled: 0,
      overages: 0,
      shipmentStatus: "In Transit",
      shipper: "LG",
      status: "",
    },
  };
}
const truck = (id: number, n: number, eta = day) =>
  Array.from({ length: n }, (_, i) => unit(id + "-" + i, id, n, eta));
const receive = (row: ReturnType<typeof unit>) => ({ ...row, receivedDate: day, asnOpen: false });
const plan = (rows: ReturnType<typeof unit>[]) => ({ evidence: receivingEvidence(day, rows), startedAt });

test("evening LG does not dilute 78/78, 27 early receipts are separate and LG carries forward", () => {
  const expected = [...truck(1, 39), ...truck(2, 39)];
  const early = truck(3, 27, tomorrow);
  const lg = truck(4, 102);
  const morning = plan([...expected, ...early]);
  const result = receivingProgress(
    receivingEvidence(day, [...expected.map(receive), ...early.map(receive), ...lg]),
    evening,
    morning,
  );
  assert.deepEqual(
    [result.received, result.expected, result.breakdown?.additional, result.breakdown?.total],
    [78, 78, 27, 105],
  );
  assert.deepEqual(
    result.breakdown?.announced.map((s) => [s.id, s.expected]),
    [[4, 102]],
  );
  assert.ok(!JSON.stringify(result).includes("lpns"));
  const cycle = { phases: [{ name: "Receiving", receiving: result, steps: [{ done: true }] }] } as DailyCycle;
  assert.equal(dailyStages(cycle)[0].percent, 100);
  const next = receivingEvidence(tomorrow, [...early.map(receive), ...lg]);
  const carry = receivingProgress(next, new Date(tomorrow + "T14:00Z"), {
    evidence: next,
    startedAt: new Date(tomorrow + "T13:00Z"),
  });
  assert.deepEqual([carry.expected, carry.breakdown?.overdue, carry.breakdown?.total], [102, 102, 0]);
});

test("a receipt before a Maytag ASN counts once and never replaces a missing planned LPN", () => {
  const [one, two] = truck(1, 2);
  const late = receive(unit("MAYTAG", 3, 1));
  const morning = plan([one, two]);
  for (const arrival of [
    { ...late, asn: null },
    { ...late, asnOpen: true, asn: { ...late.asn, received: true, scanDate: day } },
  ]) {
    const current = receivingEvidence(day, [
      receive(one),
      arrival,
      receive(unit("UNPLANNED", 1, 2)),
      { ...two, asnOpen: false },
    ]);
    const r = receivingProgress(current, evening, morning);
    assert.deepEqual([r.received, r.expected, r.breakdown?.additional, r.breakdown?.total], [1, 2, 2, 3]);
    assert.equal(r.breakdown?.announced.length, 0);
    assert.match(r.shipments[0].status, /verify/);
  }
});

test("only outstanding due freight is frozen, with prior receipts, cancellations and future ETAs excluded", () => {
  const [old, open, cancelled] = truck(2, 3, "2026-12-20");
  old.receivedDate = "2026-12-20";
  cancelled.asn = { ...cancelled.asn, status: "Cancelled" };
  for (const r of [old, open, cancelled]) r.asn.cancelled = 1;
  const before = [old, open, cancelled, unit("FUTURE", 8, 1, tomorrow)];
  const result = receivingProgress(receivingEvidence(day, before), evening, plan(before));
  assert.deepEqual(
    [result.expected, result.received, result.breakdown?.overdue, result.breakdown?.total],
    [1, 0, 1, 0],
  );
  assert.equal(result.breakdown?.announced.length, 0);
  const scanned = { ...open, asnOnly: true, reportPending: true, asn: { ...open.asn, received: true } };
  const after = receivingProgress(receivingEvidence(day, [scanned]), evening, plan(before));
  assert.deepEqual([after.received, after.breakdown?.total, after.breakdown?.overdue], [1, 1, 0]);
});

test("a report with conflicting identity cannot complete a planned unit", () => {
  const row = unit("A", 3, 1);
  for (const change of [
    { sku: "OTHER" },
    { orderNumber: "OTHER" },
    { reportPending: true },
    { asnOnly: true },
    { receivedDate: tomorrow },
  ]) {
    const r = receivingProgress(
      receivingEvidence(day, [{ ...receive(row), ...change }]),
      evening,
      plan([row]),
    );
    assert.equal(r.received, 0);
  }
});
