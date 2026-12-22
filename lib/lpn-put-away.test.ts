import { test } from "node:test";
import assert from "node:assert/strict";
import { putAwayList, type StagingLine } from "./lpn-put-away";
import { nextDispatchDay } from "./pick-waves-manifest-core";

const row = (lpn: string, sku = "MODEL", orderNumber = "ORDER") => ({ lpn, sku, orderNumber });
const line: StagingLine = {
  customerOrderNumber: "order",
  qty: 1,
  sku: "MODEL",
  routeCode: "SH01",
  lpn: null,
  description: "",
  isServiceOrAccessory: false,
};
const rows = [row("B"), row("A"), row("C", "OTHER"), row("D", "MODEL", "DIFFERENT")];

test("only the scheduled quantity is hidden, including on duplicate workbook rows", () => {
  const plan = putAwayList([...rows, row("a"), row("")], [line], false);
  assert.equal(plan.total, 4);
  assert.equal(plan.staged, 1);
  assert.deepEqual(
    plan.rows.map((r) => r.lpn),
    ["B", "C", "D"],
  );
  const shown = putAwayList(rows, [{ ...line, qty: 2 }], true);
  assert.equal(shown.rows.length, 4);
  assert.deepEqual(
    shown.rows.map((r) => r.stagingRoute),
    ["SH01", "SH01", undefined, undefined],
  );
});

test("exact LPNs take priority, even if another day or a workbook without SKU is involved", () => {
  assert.equal(putAwayList(rows, [{ ...line, lpn: "not-here" }], false).staged, 0);
  assert.equal(putAwayList([row("B", "")], [{ ...line, lpn: " b " }], false).staged, 1);
  const matched = putAwayList(rows, [line, { ...line, lpn: "A", routeCode: "SH02" }], true);
  assert.deepEqual(
    matched.rows.map((r) => r.stagingRoute),
    ["SH01", "SH02", undefined, undefined],
  );
});

test("Finals exact SKU precedence and model matches exclude service lines", () => {
  const shown = putAwayList(
    rows,
    [
      { ...line, sku: "1234", description: "MODEL washer", routeCode: "SH02" },
      line,
      { ...line, lpn: "C", isServiceOrAccessory: true },
    ],
    true,
  );
  assert.deepEqual(
    shown.rows.map((r) => r.stagingRoute),
    ["SH02", "SH01", undefined, undefined],
  );
  assert.equal(putAwayList(rows, [], false).rows.length, 4);
  assert.equal(putAwayList(rows, [{ ...line, sku: "MISSING" }], false).staged, 0);
  assert.equal(nextDispatchDay("2026-12-19"), "2026-12-21");
});
