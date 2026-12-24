import assert from "node:assert/strict";
import test from "node:test";
import { withApplicationSession } from "./auth/application-context";
import { GET, POST } from "../app/api/admin/daily-cycle/route";
import { cycleProgress } from "./daily-cycle";

test("the daily checklist is private to active admins", async () => {
  for (const role of ["manager", "user", "admin"] as const) {
    const response = await withApplicationSession(
      async () => ({
        userId: "test",
        username: "fixture",
        displayName: "Fixture",
        isActive: role !== "admin",
        role,
      }),
      GET,
    );
    assert.equal(response.status, role === "admin" ? 401 : 403);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
  }
});

test("daily progress counts saved milestones across phases", () => {
  const step = { name: "Test", done: true, detail: "", at: null, href: "/" };
  const progress = cycleProgress([
    { name: "One", steps: [step, step] },
    { name: "Two", steps: [{ ...step, done: false }] },
  ]);
  assert.equal(progress.percent, 67);
  assert.equal(progress.done, 2);
  assert.equal(progress.total, 3);
});

import { summarizeReceiving } from "./daily-receiving";

test("receiving uses local shipment ETA, counts each LPN once and preserves closed trucks", () => {
  const day = "2026-12-21";
  const asn = { eta: day, shipmentImportUid: 9, expected: 3, cancelled: 1, overages: 0,
    shipmentStatus: "Unloading", orderNumber: "ORD", sku: "SKU", lpn: "A", received: true };
  const one = { asn, orderNumber: "ORD", sku: "SKU", lpn: "A", receivedDate: day,
    asnOpen: true, asnOnly: false, reportPending: false };
  const two = { ...one, lpn: "B", asn: { ...asn, lpn: "B", received: false }, receivedDate: "" };
  const later = { ...two, asn: { ...two.asn, shipmentImportUid: 10, eta: "2026-12-22" } };
  const at = new Date("2026-12-22T02:00:00Z");
  const unloading = summarizeReceiving(day, [one, two, later], at);
  assert.equal(unloading.current, true);
  assert.deepEqual([unloading.received, unloading.expected, unloading.shipments.length], [1, 2, 1]);
  const closed = { ...two, asnOpen: false, receivedDate: day };
  for (const missing of [{ ...closed, receivedDate: "" }, { ...closed, reportPending: true },
    { ...closed, sku: "OTHER" }, { ...closed, asnOnly: true }, { ...closed, orderNumber: "OTHER" }]) {
    const unverified = summarizeReceiving(day, [{ ...one, asnOpen: false }, missing], at);
    assert.equal(unverified.complete, 0);
    assert.equal(unverified.received, 1);
    assert.match(unverified.shipments[0].status, /verify/);
  }
  const delivered = summarizeReceiving(day, [{ ...one, asnOpen: false }, closed], at);
  assert.deepEqual([delivered.complete, delivered.received], [1, 2]);
  assert.equal(summarizeReceiving(day, [], null).current, false);
  assert.equal(summarizeReceiving(day, [], new Date("2026-12-21T04:00:00Z")).current, false);
});

import { warehouseDayRange } from "./warehouse-days";
import { dailyProgressDay } from "./daily-history";
import { toolSections } from "./tools";

test("daily progress is admin only and rejects future and invalid dates", () => {
  for (const mode of ["mobile", "desktop"] as const) {
    for (const role of ["admin", "manager", "user"] as const) {
      const sections = toolSections(role, ["daily-progress"], mode);
      assert.equal(sections.favorites.length, role === "admin" ? 1 : 0);
    }
  }
  for (const value of ["", "2026-02-29", "2026-12-22", "yesterday"]) {
    assert.equal(dailyProgressDay(value, "2026-12-21"), null);
  }
});

test("a warehouse day ends at the next Chicago midnight, even across DST", () => {
  for (const [date, start, hours] of [
    ["2026-03-08", "06", 23], ["2026-11-01", "05", 25], ["2026-12-19", "06", 24],
  ] as const) {
    const range = warehouseDayRange(date);
    assert.equal(range.gte.toISOString(), date + "T" + start + ":00:00.000Z");
    assert.equal(+range.lt - +range.gte, hours * 3600000);
  }
});

import { dailyStages, nextStage } from "./daily-stages";
import type { DailyCycle } from "./daily-cycle";

test("stage percentages use physical counts and never round an incomplete stage up to 100", () => {
  const data = {
    phases: ["Morning audit","Reconciliation","Receiving","Finals","Parts"].map((name,i)=>({
      name, steps: [{done:false}],
      receiving: i===2 ? {current:true,received:2,expected:5} : undefined,
    })),
    reconciliation:{answered:1,total:4},
    finals:{finalized:999,total:1000},
    parts:{complete:2,total:3},
  } as DailyCycle;
  const stages = dailyStages(data);
  assert.deepEqual(stages.map(s=>s.percent),[0,25,40,99,67]);
  assert.deepEqual(stages.map(s=>s.id),["audit","reconciliation","receiving","finals","parts"]);
  data.phases[2].receiving!.current=false;
  assert.equal(dailyStages(data)[2].percent,0);
});

test("closing a day requires an active admin, the app origin and a valid request",async()=>{
  const request = (role:"admin"|"manager"|"user",origin:string,body:object) => withApplicationSession(
    async()=>({userId:"fixture",isActive:true,role,displayName:"Fixture",username:"fixture"}),
    ()=>POST(new Request("https://example.test/api/admin/daily-cycle",{method:"POST",headers:{origin},body:JSON.stringify(body)}))
  );
  const origin=new URL(process.env.NEXT_PUBLIC_APP_URL||"https://example.test").origin;
  assert.equal((await request("admin",origin,{day:"2026-12-19",revision:0,reopen:true})).status,400);
  assert.equal((await request("manager",origin,{day:"2026-12-19",revision:1,reopen:true})).status,403);
  for(const role of ["user","manager"] as const) assert.equal((await request(role,origin,{})).status,403);
  assert.equal((await request("admin","https://unrelated.test",{})).status,403);
  assert.equal((await request("admin",origin,{day:"2026-12-19",revision:0,confirmedEarly:"false"})).status,400);
  assert.equal((await request("admin",origin,{day:"2026-12-19",revision:0,confirmedEarly:true,reason:"x".repeat(1001)})).status,400);
});

test("the next step skips passive receiving until Finals and Parts are handled",()=>{
  const data={phases:["Morning audit","Reconciliation","Receiving","Finals","Parts"].map((name,i)=>({name,steps:[{done:i<2}]}))} as DailyCycle;
  for(const i of [3,4,2]){
    assert.equal(nextStage(data)?.phase,data.phases[i]);
    data.phases[i].steps[0].done=true;
  }
  assert.equal(nextStage(data),null);
});

import { homeProgress } from "./job-role";
import { warehouseProgress } from "./daily-stages";

test("the home widget follows job role independently of manager access", () => {
  for (const role of ["user", "manager", "admin"] as const) {
    const active = { isActive: true, role };
    assert.equal(homeProgress({ ...active, jobRole: "office" }), null);
    assert.equal(homeProgress({ ...active, jobRole: "warehouse" }), role === "admin" ? "admin" : "warehouse");
    assert.equal(homeProgress({ ...active, jobRole: "unassigned" }), role === "admin" ? "admin" : null);
    assert.equal(homeProgress({ ...active, jobRole: "warehouse", isActive: false }), null);
  }
});

test("warehouse summary provides tool links, preserves totals and omits administrative details", () => {
  const data = {
    day: "2026-12-24", percent: 80, total: 10, done: 8, revision: 0,
    phases: ["Morning audit", "Reconciliation", "Receiving", "Finals", "Parts"].map((name, i) => ({
      name, steps: [{ name: "Scan", href: "/tools/" + i, done: i !== 1, detail: "private" }],
    })),
    reconciliation: { answered: 3, total: 6, href: "/tools/reconciliation?id=123" },
    live: { operators: ["private"], closed: true },
  } as DailyCycle;
  const summary = warehouseProgress(data);
  assert.equal(summary.percent, 80);
  assert.equal(summary.stages[1].percent, 50);
  assert.equal(summary.next?.href, data.reconciliation!.href);
  assert.ok(summary.stages.every(s => !s.href.includes("daily-progress")));
  data.closure = { at: "2026-12-24T20:00:00Z", by: "private", reason: "private" };
  const closed = warehouseProgress(data);
  assert.equal(closed.closed, true);
  assert.equal(closed.next, null);
  assert.ok(!JSON.stringify(closed).includes("private"));
});
