import assert from "node:assert/strict";
import test from "node:test";
import { pointsRoster, pointsWindows, pointsRange, pointsCSV, readPointsTables } from "./paycom-points.mjs";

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
  assert.ok(pointsRange("2026-07-01","2027-07-01"));
  assert.ok(!pointsRange("2026-07-01","2027-07-02"));
  assert.deepEqual(pointsWindows("2025-12-30","2026-12-29"),[
    {start:"2025-12-30",end:"2026-06-29"},{start:"2026-06-30",end:"2026-12-29"}
  ]);
  for(const start of ["2023-08-31","2024-02-29","2024-03-31"]){
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate()+364);
    const windows=pointsWindows(start,end.toISOString().slice(0,10));
    let next=start;
    for(const w of windows){
      assert.equal(w.start,next);
      const cap = new Date(w.start);
      cap.setUTCMonth(cap.getUTCMonth()+6);
      assert.ok(new Date(w.end)<cap);
      next=new Date(Date.parse(w.end)+86400000).toISOString().slice(0,10);
    }
    assert.equal(+end+86400000,Date.parse(next));
  }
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

test("extract point facts, including editable amounts and unknown overrides, with exact totals", t => {
  const previous = globalThis.document;
  t.after(() => { if (previous) globalThis.document = previous; else delete globalThis.document; });
  const roster = [{code:"AE01",events:[]}];
  function row(day,override) {
    const metadata = {excpdate:"2026-06-"+day,excpcode:"DIL",cust_excpid:0,punchid:123,eecode:"AE01"};
    const fields = {Date:"06/"+day+"/2026", Exception:"DAY IN LATE", Overridden:override?"Yes":"No",
      Points:override?"(n/a)":"", "Expiration Date":override?"(n/a)":"2027-06-"+day};
    return {
      querySelectorAll: () => [{textContent:"ajaxParameters : "+JSON.stringify(metadata)}],
      querySelector: selector => ({
        textContent:fields[selector.split("'")[1]],
        querySelector:()=>override ? null : {value:"0.50"},
      }),
    };
  }
  const lines=[row("01",false),row("02",true)];
  let total="0.50";
  const table={querySelectorAll: selector => selector==="script"?[{textContent:'{"eecode":"AE01"}'}]:
    selector.startsWith("input")?[]:selector.includes("totalRow")?[{textContent:total}]:lines};
  globalThis.document={createElement:()=>({content:{querySelectorAll:()=>[table]}})};
  const range={start:"2026-06-01",end:"2026-06-02"};
  readPointsTables("report",roster,range);
  assert.deepEqual(roster[0].events.map(e=>[e.date,e.value,e.overridden]),[
    ["2026-06-01",50,false],["2026-06-02",null,true],
  ]);
  assert.throws(()=>readPointsTables("report",roster,{...range,end:range.start}),/Unrecognized/);
  total="1.50";
  assert.throws(()=>readPointsTables("report",roster,range),/totals/);
  lines.push(lines[0]);
  total="1.00";
  assert.throws(()=>readPointsTables("report",roster,range),/totals/);
});

test("exception export keeps dated zeros separate from unknown overrides without leaking event keys", () => {
  const rows = [
    { name: "Doe, Example", events: [
      {date:"2026-11-04",kind:"DAY IN LATE",value:0,overridden:false,key:"private"},
      {date:"2026-11-09",kind:"UNEXCUSED ABSENCE",value:null,overridden:true,key:"other"},
    ] },
    { name: "=Sample", events: [{date:"2026-11-07",kind:"+Late",value:50,overridden:false}] },
    { name: "No data", events: [] },
  ];
  assert.deepEqual(pointsCSV(rows,"2026-11-01","2026-11-30",true).split("\r\n"), [
    "Employee,Exception date,Exception,Points,Overridden",
    '"Doe, Example",2026-11-09,"UNEXCUSED ABSENCE",,Yes',
    '"\'=Sample",2026-11-07,"\'+Late",0.50,No',
    '"Doe, Example",2026-11-04,"DAY IN LATE",0.00,No',
  ]);
});
