import assert from "node:assert/strict";
import test from "node:test";
import { DOMParser } from "@xmldom/xmldom";
import { dispatchSchedule, plannerSchedule, plannerXml } from "./planner-manifest.mjs";
import { selectPlannerView } from "./planner-dashboard.mjs";
import { readDispatchSummary } from "./planner-summary.mjs";

const date = "2026-12-26";
const range = date + "T00:00:00|" + date + "T23:59:59";
const arrival = 'ArrivedDate="2026-12-26T11:00:00" WindowClose="2026-12-26 11:00:00"';
function summary(rows, day = date, schedule = dispatchSchedule) {
  const count = rows.length;
  const identity = 'RouteID="11" DriverName="Test SH05" ResourceKey="3PLShakopee_01" ScheduleKey="' +
    dispatchSchedule + '" NumberOfStops="' + count + '"';
  const board = '<Output Type="listRoutes" PageNum="1" TotalPageNum="1" TotalRecordsNum="1"><FWRoute ' + identity + '/></Output>';
  const detail = '<DocRouteDetail ' + identity + ' ProjectedStartDate="' + day + 'T06:00:00" InitialLocationKey="DEPOT">' +
    '<TripSummary NumberOfStops="' + count + '"/><FWStop Type="0" Status="3" ActualServiceDuration="1"/>' +
    rows.map((row, i) => '<FWStop StopNumber="' + (i + 1) + '" ' + row + '/>').join("") +
    '<FWStop Type="1" Status="3" ActualServiceDuration="1"/></DocRouteDetail>';
  return readDispatchSummary(date, kind => plannerXml(kind === "board" ? board : detail, DOMParser), () => {}, schedule);
}

test("counts each customer stop once and excludes depot legs, including zero-second pickups", async () => {
  const report = await summary([
    'Type="66" Status="3" LocationKey="5288" ActualServiceDuration="0"',
    'Type="2" Status="9" LocationKey="DEPOT" ActualServiceDuration="1"',
    'Type="3" Status="3" ActualServiceDuration="299" ' + arrival,
    'Type="67" Status="9" ActualServiceDuration="0" ReasonCode="Rescheduled - "',
    'Type="3" Status="6" ActualServiceDuration="300"',
    'Type="3" Status="2" ActualServiceDuration="20"',
    'Type="3" Status="3" ReasonCode="Preference" ServiceDuration="20"',
  ]);
  assert.deepEqual(report.counts, { total: 5, missed: 1, exception: 1, short: 2, late: 0, open: 1,
    timed: 3, windowed: 1 });
  const [route] = report.routes;
  assert.equal(route.truck, "Truck 01");
  assert.equal("stops" in route, false);
});

test("actual arrival must be after the window, regardless of completion and projection", async () => {
  const report = await summary([
    'Type="3" Status="3" ' + arrival + ' CompletedDate="2026-12-26T11:10:00"',
    'Type="3" Status="2" ' + arrival.replace("11:00:00", "11:00:01") + ' GenWindowClose="2026-12-26T23:59:59"',
    'Type="67" Status="3" ArrivedDate="2026-12-27T00:01:00" GenWindowClose="2026-12-26T23:57:00"',
    'Type="3" Status="9" ProjectedArrivalDate="2026-12-26T16:00:00" WindowClose="2026-12-26 11:00:00"',
    'Type="3" Status="3" ArrivedDate="invalid" WindowClose="2026-12-26 11:00:00"',
  ]);
  assert.equal(report.counts.late, 2);
  assert.equal(report.counts.windowed, 3);
  assert.equal(report.routes[0].counts.late, 2);
});

test("never reports a Planning schedule, another day or a board with no customer stops", async () => {
  await assert.rejects(summary(['Type="3"'], date, plannerSchedule), /Dispatch/);
  await assert.rejects(summary(['Type="3"'], "2026-12-25"), /date/);
  await assert.rejects(summary(['Type="66" LocationKey="5288"']), /No customer/);
});

test("force Specific Date even for a dashboard on the same day", async () => {
  const c = { MenuID: "Home.Dashboard", STKN: "test", CurrentScheduleKey: dispatchSchedule, GolbalDTFilterRange: range };
  const filter = "DataFilters.Filtering.Filtering";
  const html = (menu, fields = {}) => "<script>var cookies = " + JSON.stringify({
    ...c, MenuID: menu, Page: menu, TargetScheduleKey: dispatchSchedule, ...fields,
  }) + ";</script>";
  const responses = [html(filter), html(filter, { FilterID: "15", LastCommand: "Save" }), html(c.MenuID)];
  const calls = [];
  const view = await selectPlannerView(c, date, dispatchSchedule, async body => {
    calls.push(Object.fromEntries(body));
    return responses.shift();
  }, () => {}, DOMParser, true);
  assert.equal(view.GolbalDTFilterRange, range);
  assert.equal(calls.length, 3);
  assert.equal(calls[1].DateFilterSelect, "7");
  assert.equal(calls[1].SpecificDate, "12/26/2026");
  assert.equal(calls[1].TargetScheduleKey, dispatchSchedule);
});
