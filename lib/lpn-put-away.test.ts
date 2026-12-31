import { test } from "node:test";
import assert from "node:assert/strict";
import { putAwayDispatch, putAwayList, type StagingLine } from "./lpn-put-away";
import { nextDispatchDay } from "./pick-waves-manifest-core";

const row = (lpn: string, sku = "MODEL", orderNumber = "ORDER") => ({ lpn, sku, orderNumber, status: "Placing" });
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
  const plan = putAwayList([...rows, row("a"), row("")], [line]);
  assert.equal(plan.counts.received, 4);
  assert.equal(plan.counts.staging, 1);
  assert.deepEqual(
    plan.rows.map((r) => r.lpn),
    ["B", "C", "D"],
  );
  const shown = putAwayList(rows, [{ ...line, qty: 2 }]);
  assert.equal(shown.rows.length + shown.stagingRows.length, 4);
  assert.deepEqual(
    shown.stagingRows.map((r) => r.stagingRoute),
    ["SH01", "SH01"],
  );
});

test("exact LPNs take priority, even if another day or a workbook without SKU is involved", () => {
  assert.equal(putAwayList(rows, [{ ...line, lpn: "not-here" }]).counts.staging, 0);
  assert.equal(putAwayList([row("B", "")], [{ ...line, lpn: " b " }]).counts.staging, 1);
  const matched = putAwayList(rows, [line, { ...line, lpn: "A", routeCode: "SH02" }]);
  assert.deepEqual(
    matched.stagingRows.map((r) => r.stagingRoute),
    ["SH01", "SH02"],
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
  );
  assert.deepEqual(
    shown.stagingRows.map((r) => r.stagingRoute),
    ["SH02", "SH01"],
  );
  assert.equal(putAwayList(rows, []).rows.length, 4);
  assert.equal(putAwayList(rows, [{ ...line, sku: "MISSING" }]).counts.staging, 0);
  assert.equal(nextDispatchDay("2026-12-19"), "2026-12-21");
});

test("morning audit bridges a holiday, explicit override wins, calendar skips Sundays", () => {
  assert.deepEqual(putAwayDispatch("2026-12-31","2027-01-02"), {dispatchDate:"2027-01-02",dispatchSource:"audit"});
  assert.deepEqual(putAwayDispatch("2026-12-31","2027-01-02","2027-01-04"), {dispatchDate:"2027-01-04",dispatchSource:"manual"});
  assert.equal(putAwayDispatch("2027-01-02").dispatchDate,"2027-01-04");
  assert.throws(()=>putAwayDispatch("2026-12-31",null,"2026-12-30"));
  assert.throws(()=>putAwayDispatch("2026-12-31",null,"2027-02-29"));
});

test("only unplanned Placing survives a refresh, with or without a manifest", () => {
  const receipts = [" Shipping ", " PLACING ", "Pick Wait", "Delivered", "Put Away", "Loading", ""]
    .map((status, i) => ({ ...row(String(i)), status }));
  for (const lines of [[],[line]]) {
    const list = putAwayList(receipts,lines);
    assert.deepEqual(list.counts,{received:7,staging:1,putAway:2,other:3,remaining:1});
    assert.deepEqual(list.rows.map(r=>r.lpn),["1"]);
    assert.equal(list.stagingRows[0].stagingRoute,lines.length ? "SH01" : "WMS shipping only");
  }
  receipts[1].status = "Pick Wait";
  assert.equal(putAwayList(receipts,[]).rows.length,0);
  assert.equal(putAwayList([row("A"),{...row("a"),status:"Pick Wait"}],[]).counts.other,1);
});

test("a shipping LPN consumes the manifest slot before an identical Placing spare", () => {
  const result=putAwayList([row("A"),{...row("B"),status:"Shipping"}],[line]);
  assert.deepEqual(result.rows.map(r=>r.lpn),["A"]);
  assert.equal(result.stagingRows[0].stagingRoute,"SH01");
});

test("holiday workload excludes all shipping units including one with no manifest line", () => {
  const receipts = Array.from({length:328},(_,i)=>({...row(String(i),"MODEL","O"+i),status:i<176?"Shipping":"Placing"}));
  const lines = receipts.slice(0,175).map(r=>({...line,customerOrderNumber:r.orderNumber}));
  const result = putAwayList(receipts,lines);
  assert.deepEqual(result.counts,{received:328,staging:176,putAway:0,remaining:152,other:0});
  assert.ok(result.rows.every(r=>r.status==="Placing"));
});
