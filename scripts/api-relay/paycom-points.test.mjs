import assert from "node:assert/strict";
import test from "node:test";
import { pointsRoster, pointsRange, pointsCSV, readPointsTables } from "./paycom-points.mjs";

function list() {
  const data = { labelList: {}, resultList: {}, pageHTML: "" };
  for (const [code, status] of [["AC01","Active"], ["AC02","Active"], ["LE01","On Leave"], ["TM01","Terminated"]]) {
    const key = "exceptionProfileEmployees[" + code + "]";
    data.resultList[key] = code;
    data.labelList[key] = "Same, Name (" + code + ") - " + status;
  }
  return data;
}

test("Paycom selects active employee codes, handles identical names and optionally includes leave", () => {
  const roster = pointsRoster(list(), false);
  assert.deepEqual(roster.employees.map(e => e.code), ["AC01", "AC02"]);
  assert.equal(roster.terminated, 1);
  assert.equal(roster.onLeave, 1);
  assert.deepEqual(pointsRoster(list(), true).employees.map(e => e.code), ["AC01","AC02","LE01"]);
});

test("Paycom refuses incomplete lists and ambiguous statuses", () => {
  const data = list();
  assert.throws(() => pointsRoster({...data, pageHTML:"Next"}), /Incomplete/);
  data.resultList["exceptionProfileEmployees[AC02]"] = "AC01";
  assert.throws(() => pointsRoster(data), /codes/);
  const other = list();
  other.labelList["exceptionProfileEmployees[AC02]"] = "Same, Name (AC02) - Unknown";
  assert.throws(() => pointsRoster(other), /statuses/);
});

test("Paycom date range respects calendar boundaries", () => {
  assert.ok(pointsRange("2026-07-01","2026-12-31"));
  assert.ok(pointsRange("2026-12-29","2026-12-29"));
  assert.ok(!pointsRange("2026-07-01","2027-01-01"));
  assert.ok(!pointsRange("2026-02-29","2026-03-04"));
  assert.ok(!pointsRange("2026-12-01","2026-11-30"));
});

test("Paycom reads reported totals by code and rejects unexpected or duplicate cells", t => {
  const previous = globalThis.document;
  t.after(() => { if (previous) globalThis.document = previous; else delete globalThis.document; });
  const tables = [];
  globalThis.document = {createElement: () => ({content:{querySelectorAll: () => tables}})};
  const roster = pointsRoster(list(),false).employees;
  const table = (code, total) => ({
    querySelectorAll: selector => selector === "script" ? [{textContent:JSON.stringify({eecode:code})}] :
      selector.startsWith("input") ? [] : [{textContent:total}],
  });
  tables.push(table("AC02","0"));
  assert.deepEqual([...readPointsTables("fixture",roster)], [["AC02","0.00"]]);
  for (const [code, total] of [["AC02","2"],["TM01","3"],["AC01","invalid"]]) {
    tables.push(table(code,total));
    assert.throws(() => readPointsTables("fixture",roster), /unexpected/);
    tables.pop();
  }
});

test("Paycom export preserves explicit zero and omitted totals, escapes formulas, omits identifiers", () => {
  const rows = pointsRoster(list(),false).employees;
  rows[0].points = "0.00";
  rows[1].name = '=Test("abc")';
  const csv = pointsCSV(rows, "2026-12-01","2026-12-29");
  assert.match(csv, /"Same, Name","Active",0.00,Reported/);
  assert.match(csv, /"'=Test\(""abc""\)","Active",,No total/);
  assert.doesNotMatch(csv, /AC01|AC02|TM01/);
});
