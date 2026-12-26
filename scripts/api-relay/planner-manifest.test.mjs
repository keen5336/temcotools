import assert from "node:assert/strict";
import test from "node:test";
import { DOMParser } from "@xmldom/xmldom";
import { plannerPage, assertPlannerDate, plannerForm, plannerSpecificDate, selectPlannerView } from "./planner-dashboard.mjs";
import { plannerSchedule, dispatchSchedule, scheduleForDate, plannerXml, readPlannerManifest } from "./planner-manifest.mjs";

const date = "2026-12-28";
const attrs = 'ScheduleKey="' + plannerSchedule + '" ResourceKey="3PLShakopee_08" RouteID="10" NumberOfStops="3"';
const board = '<Output Type="listRoutes" PageNum="1" TotalPageNum="1" TotalRecordsNum="2">' +
  '<FWRoute ' + attrs + ' ProjectedDistance="102500" ProjectedElapsedTime="3600"/>' +
  '<FWRoute ScheduleKey="' + plannerSchedule + '" RouteID="11" NumberOfCustomers="0"/></Output>';
const details = '<DocRouteDetail ' + attrs + ' ProjectedStartDate="' + date + 'T06:00:00">' +
  '<TripSummary NumberOfStops="3" NumberOfDropoffs="2"/><FWStop Type="0"/>' +
  '<FWStop StopNumber="1" Type="66" OrderKey="A"/>' +
  '<FWStop StopNumber="2" Type="67" OrderKey="A" UDFString1="001" UDFString2="WK12345678">' +
  '<FWOrderLine UDFString1="012345" ProductName="Small part" Quantity="2"/></FWStop>' +
  '<FWStop StopNumber="3" Type="3" OrderKey="B" UDFString1="002" UDFString2="H1234-567890" UDFString9="AGSH000001;AGSH000002">' +
  '<FWOrderLine UDFString1="123456" ProductName="M925" Quantity="0"/></FWStop><FWStop Type="1"/></DocRouteDetail>';
const parse = text => plannerXml(text, DOMParser);
const read = (b, d) => readPlannerManifest(date, (kind, arg) => {
  if (kind === "details") assert.deepEqual(arg, ["10"]);
  return parse(kind === "board" ? b : d);
}, () => {});

test("same address handles Planning, report, cross-origin frames and an unknown screen", () => {
  const location = { origin: "https://example.test", pathname: "/RP/" };
  const doc = { querySelector: () => false };
  const root = { location, document: doc, frames: [{ get location() { throw Error(); } }] };
  assert.equal(plannerPage(root).kind, "unknown");
  const cookies = { MenuID: "Home.Dashboard", CurrentScheduleKey: plannerSchedule,
    GolbalDTFilterRange: date + "T00:00:00|" + date + "T23:59:59" };
  root.frames.push({ location, document: doc, cookies, frames: [] });
  assertPlannerDate(plannerPage(root), date);
  assert.throws(() => assertPlannerDate(plannerPage(root), "2026-12-29"));
  cookies.CurrentScheduleKey = "Dispatch";
  assert.throws(() => assertPlannerDate(plannerPage(root), date));
  root.document = { querySelector: () => true, title: "Route Manifest", body: { textContent: "" } };
  assert.equal(plannerPage(root).kind, "print");
});

test("read requests ask for SKU, DWO and MSN without changing column settings", () => {
  const c = { STKN: "fixture", MenuID: "Home.Dashboard", CompanyName: "test" };
  const form = plannerForm(c, "details", ["10", "12"]);
  assert.equal(form.get("routeDetail1Tree_RouteID"), "10, 12");
  assert.equal(form.get("ServerCommandTask"), "PageRouteDetail(1)");
  for (const field of ["FWOrderLine.UDFString1", "FWOrder.UDFString1", "FWOrder.UDFString9"]) {
    assert.ok(form.get("routeDetail1Tree_SelCol").includes(field + " as "));
  }
  assert.equal(plannerForm(c, "board", 2).get("routesTree_PageNumber"), "2");
  assert.throws(() => plannerForm({}, "board", 1));
});

test("unassigned truck, delivery legs only, multi-MSN, leading zeros and report quantities", async () => {
  const result = await read(board, details);
  assert.equal(result.routes.length, 1);
  const [route] = result.routes;
  assert.equal(route.driverName, null);
  assert.equal(route.totalDistance, "102.50");
  assert.equal(route.totalElapsedTime, "1.00");
  assert.deepEqual(route.stops.map(s => s.stopNumber), [2, 3]);
  assert.equal(route.stops[1].msnNumber, "AGSH000001AGSH000002");
  assert.equal(route.stops[0].items[0].sku, "012345");
  assert.equal(route.stops[1].items[0].qty, 1);
  assert.equal(route.stops[0].dwoNumber, "001");
});

test("reject Dispatch, partial pages, changed dates, missing fields and mismatched totals", async () => {
  for (const [b, d] of [
    [board.replaceAll(plannerSchedule, "Dispatch"), details],
    [board.replace('TotalRecordsNum="2"', 'TotalRecordsNum="3"'), details],
    [board.replace('RouteID="11"', 'RouteID="10"'), details],
    [board, details.replace(date, "2026-12-27")],
    [board, details.replace('UDFString1="012345"', "")],
    [board, details.replace('UDFString1="002"', "")],
    [board, details.replace('NumberOfDropoffs="2"', 'NumberOfDropoffs="3"')],
    [board, details.replace('StopNumber="2"', 'StopNumber="1"')],
    [board, details.replace('Type="67"', 'Type="3"')],
    [board, "<Result/>"],
  ]) await assert.rejects(read(b, d));
  assert.throws(() => parse("<!DOCTYPE html><html/>"));
});

const range = day => day + "T00:00:00|" + day + "T23:59:59";
const current = { STKN: "fixture", MenuID: "Home.Dashboard", CompanyName: "test",
  CurrentScheduleKey: dispatchSchedule, GolbalDTFilterRange: range("2026-12-26") };
const switched = '<Result><Cookie CurrentScheduleKey="' + plannerSchedule + '" ScheduleType="2" GolbalDTFilterRange="' + range(date) + '"/></Result>';
function viewHtml(menu, fields) {
  return "<script>var cookies = " + JSON.stringify({ ...current, MenuID: menu, Page: menu,
    CurrentScheduleKey: plannerSchedule, TargetScheduleKey: plannerSchedule, ...fields }) + ";</script>";
}

test("Central dates route to the correct board and only accept corresponding details", async () => {
  assert.equal(scheduleForDate("2026-12-26", "2026-12-26"), dispatchSchedule);
  assert.equal(scheduleForDate(date, "2026-12-26"), plannerSchedule);
  assert.throws(() => scheduleForDate("2026-12-25", "2026-12-26"));
  assert.throws(() => scheduleForDate("2026-02-30", "2026-02-21"));
  const dispatch = (kind) => parse((kind === "board" ? board : details).replaceAll(plannerSchedule, dispatchSchedule));
  assert.equal((await readPlannerManifest(date, dispatch, () => {}, dispatchSchedule)).routes.length, 1);
  await assert.rejects(readPlannerManifest(date, dispatch, () => {}, plannerSchedule), /wrong schedule/);
  await assert.rejects(readPlannerManifest(date, kind => kind === "board" ? dispatch(kind) : parse(details), () => {}, dispatchSchedule));
});

test("SwitchSchedule remembers the Planning day and needs no filter save when it matches", async () => {
  let count = 0;
  const post = async form => {
    count++;
    assert.equal(form.get("ServerCommandTask"), "SwitchSchedule");
    assert.equal(form.get("SelectedScheduleKey"), plannerSchedule);
    return switched;
  };
  const view = await selectPlannerView(current, date, plannerSchedule, post, () => {}, DOMParser);
  assert.equal(view.CurrentScheduleKey, plannerSchedule);
  assert.equal(view.GolbalDTFilterRange, range(date));
  assert.deepEqual(await selectPlannerView({ ...current, ...view }, date, plannerSchedule, post, () => {}, DOMParser), {});
  assert.equal(count, 1);
  await assert.rejects(selectPlannerView(current, date, plannerSchedule, async () => "<Result/>", () => {}, DOMParser));
});

test("another Planning date uses the session filter and verifies the refreshed dashboard", async () => {
  const filter = "DataFilters.Filtering.Filtering";
  const target = "2026-12-30";
  const dashboard = day => viewHtml("Home.Dashboard", { GolbalDTFilterRange: range(day) });
  const run = async (final, requests) => {
    const responses = [switched, viewHtml(filter, { FilterID: "" }), viewHtml(filter, { FilterID: "42", LastCommand: "Save" }), final];
    return selectPlannerView(current, target, plannerSchedule, async form => {
      requests.push(Object.fromEntries(form));
      return responses.shift();
    }, () => {}, DOMParser);
  };
  const calls = [];
  const result = await run(dashboard(target), calls);
  assert.equal(result.GolbalDTFilterRange, range(target));
  assert.equal(calls[1].Page, filter);
  assert.equal(calls[2].Command, "Save");
  assert.equal(calls[2].SpecificDate, "12/30/2026");
  assert.equal(calls[2]["SpecificDate UTC"], "2026-12-30T06:00:00");
  assert.equal(calls[3].FilterID, "42");
  assert.equal(calls[3].Page, "Home.Dashboard");
  assert.equal(calls.filter(c => c.Command === "Save").length, 1);
  await assert.rejects(run(dashboard(date), []));
  await assert.rejects(run("<html>Login</html>", []));
  await assert.rejects(run(dashboard(target).replaceAll(plannerSchedule, dispatchSchedule), []));
});

test("Central midnight on clock change days uses the offset before the change", () => {
  assert.equal(plannerSpecificDate("2026-03-08")["SpecificDate UTC"], "2026-03-08T06:00:00");
  assert.equal(plannerSpecificDate("2026-11-01")["SpecificDate UTC"], "2026-11-01T05:00:00");
});
