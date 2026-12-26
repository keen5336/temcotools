import assert from "node:assert/strict";
import test from "node:test";
import { DOMParser } from "@xmldom/xmldom";
import { plannerXml } from "./planner-manifest.mjs";
import { archiveSchedule, plannerForm, selectPlannerView } from "./planner-dashboard.mjs";
import { archiveBoard, archiveDetails, syncArchive } from "./planner-archive.mjs";

const fromDay = "2026-07-01", toDay = "2026-12-25";
const c = { STKN: "fixture", CompanyName: "fixture", MenuID: "Home.Dashboard", CurrentScheduleKey: archiveSchedule };
const parse = text => plannerXml(text, DOMParser);
function attrs(n) {
  return 'ScheduleKey="' + archiveSchedule + '" RouteID="' + n + '" DriverID="100" NumberOfStops="2" ResourceKey="3PLShakopee_02_12242026_10"';
}
function page(num, total = 31, offset = 0) {
  const routes = Array.from({ length: Math.min(30, total - (num - 1) * 30) }, (_, i) =>
    '<FWRoute ' + attrs(offset + (num - 1) * 30 + i + 1) + ' DriverName="Test SH02" ProjectedEndDate="2026-12-25T00:20:00"/>');
  return parse('<Output Type="listRoutes" TotalPageNum="' + Math.ceil(total / 30) + '" TotalRecordsNum="' + total +
    '" PageNum="' + num + '">' + routes.join("") + '</Output>');
}
function details(ids) {
  return parse("<Output>" + ids.map(n => '<DocRouteDetail ' + attrs(n) + '><FWStop Type="66" StopNumber="1"/>' +
    '<FWStop Type="67" StopNumber="2" Name="PRIVATE" Address="PRIVATE" ServiceDuration="600" ActualServiceDuration="240" Status="6"/>' +
    '</DocRouteDetail>').join("") + "</Output>");
}
test("Archive date range uses both Central offsets, date-range form and native next-page task", async () => {
  const filter = "DataFilters.Filtering.Filtering";
  const html = (menu, extra) => "<script>var cookies = " + JSON.stringify({ ...c, MenuID: menu, Page: menu,
    TargetScheduleKey: archiveSchedule, ...extra }) + ";</script>";
  const responses = [html(filter), html(filter, { LastCommand: "Save", FilterID: "1" }),
    html(c.MenuID, { GolbalDTFilterRange: fromDay + "T00:00:00|" + toDay + "T23:59:59" })];
  const forms = [];
  await selectPlannerView(c, fromDay, archiveSchedule, async form => {
    forms.push(form);
    return responses.shift();
  }, () => {}, DOMParser, true, toDay);
  assert.equal(forms[1].get("FromDate UTC"), fromDay + "T05:00:00");
  assert.equal(forms[1].get("ToDate UTC"), toDay + "T06:00:00");
  assert.equal(forms[1].get("DateFilterSelect"), "5");
  assert.equal(forms[2].get("FromDate"), "7/1/2026");
  assert.equal(plannerForm(c, "archiveNext", 2).get("ServerCommandTask"), "PageRoutes");
});
test("summary-only import handles more than 50 pages and a short final page", async () => {
  let saved = 0;
  await syncArchive({ fromDay, toDay, mode: "routes" }, (kind, num) => {
    assert.equal(kind, num === 1 ? "board" : "archiveNext");
    return page(num, 1501);
  }, data => {
    if (data.action === "start") return { runId: "test" };
    saved += data.rows.length;
    return { needed: [], complete: saved === 1501 };
  }, () => {}, new AbortController().signal);
  assert.equal(saved, 1501);
});
test("resume fetches only requested metrics, excludes origin legs and private data", async () => {
  const ids = [];
  await syncArchive({ fromDay, toDay, mode: "missing" }, (kind, value) => {
    if (kind !== "details") return page(value);
    ids.push(...value);
    return details(value);
  }, data => {
    if (data.action === "start") return { runId: "test" };
    if (data.action === "page") return { needed: [data.rows[0].routeId] };
    assert.doesNotMatch(JSON.stringify(data), /PRIVATE/);
    assert.equal(data.details[0].metrics.total, 1);
    assert.equal(data.details[0].metrics.exception, 1);
    assert.equal(data.details[0].metrics.short, 1);
    assert.equal(data.details[0].metrics.plannedSeconds, 600);
    return { complete: true };
  }, () => {}, new AbortController().signal);
  assert.deepEqual(ids, ["1", "31"]);
});
test("no inferred start, wrong day, wrong page, duplicate or incomplete deliveries", async () => {
  const { rows } = archiveBoard(page(1), 1, fromDay, toDay);
  assert.equal(rows[0].start, null);
  assert.equal(rows[0].day, "2026-12-24");
  assert.throws(() => archiveBoard(page(2), 1, fromDay, toDay), /different page/);
  assert.throws(() => archiveBoard(page(1), 1, fromDay, fromDay), /Unexpected/);
  assert.throws(() => archiveDetails(details([1]), rows), /Missing/);
  await assert.rejects(syncArchive({ fromDay, toDay, mode: "routes" }, (_, n) => page(n, 31, n === 2 ? -30 : 0),
    () => ({ runId: "test", needed: [] }), () => {}, new AbortController().signal), /changed/);
});
