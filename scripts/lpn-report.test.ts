import assert from "node:assert/strict";
import test from "node:test";
import { lpnInputDate, prepareLpnReport, type LpnSourceRow } from "../lib/lpn-report";

function row(lpn: string, overrides: LpnSourceRow = {}): LpnSourceRow {
  return { LPN: lpn, Status: "Placing", "Order Number": "ORDER-1", Vendor: "Vendor", "Received Date": "10/08/2026", Description: "Washer", "Deliver to:": "Customer", Location: "A1", ...overrides };
}

test("LPN reports preserve keys, include all statuses, normalize dates, and reject conflicting duplicate LPNs", () => {
  assert.equal(lpnInputDate("10/08/2026 10:30"), "2026-10-08");
  assert.equal(lpnInputDate(46303), "2026-10-08");
  const parsed = prepareLpnReport([row(" 0001 "), row("0001"), row("a2", { Status: "Shipped" }), row("")]);
  assert.equal(parsed.items[0].lpn, "0001");
  assert.equal(parsed.items[1].lpn, "A2");
  assert.equal(parsed.items[1].status, "Shipped");
  assert.equal(parsed.duplicateCount, 1);
  assert.equal(parsed.blankCount, 1);
  assert.throws(() => prepareLpnReport([row("A1"), row("a1", { Location: "B2" })]), /conflicting rows/);
  assert.throws(() => prepareLpnReport([{ LPN: "A1" }]), /Missing report columns/);
  assert.notDeepEqual(prepareLpnReport([row("D1", { "Received Date": "10/08/2026 10:30" })]).items[0].sourceData, prepareLpnReport([row("D1", { "Received Date": "10/08/2026 11:30" })]).items[0].sourceData);
  const reordered = Object.fromEntries(Object.entries(row("0001")).reverse());
  assert.deepEqual(prepareLpnReport([reordered]).items[0].sourceData, parsed.items[0].sourceData);
});
