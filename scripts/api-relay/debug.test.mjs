import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { debugShape, debugPath, debugEvent } from "./debug-policy.mjs";

test("debug approves application paths and excludes unrelated, identity and credential calls", () => {
  assert.ok(debugPath("dmp-sth", "/api/mars/ApplianceReturnRequests/v1/returnRequests/download"));
  assert.ok(debugPath("routeplanner", "/RP/Reports/Print"));
  assert.ok(debugPath("wms", "/PODWeb/Receiving/GetReceivingDetails"));
  assert.ok(debugPath("dmp", "/api/dashboard/v1/driversDeliveries"));
  assert.ok(debugPath("other", "/reports/get", ["/reports/get"]));
  for (const path of ["/identity/me", "/api/dmp/user/v2", "/api/dmp/a?secret=1",
    "/api/mars/login", "/api/dmp/Customer/1234567", "/api/dmp/auth", "/another/path", "/api/dmp/../assets/a"]) {
    assert.ok(!debugPath("dmp-sth", path));
  }
  assert.equal(debugEvent({ path: "/api/dmp/v1/get" }, "dmp-sth"), null);
});

test("only selected values survive repeated sanitizing and nested samples are bounded", () => {
  const raw = { username: "private", Cookie: "private", token: "private", Status: "Late",
    orderNumber: "private", notes: "private", Authorization: "private", warehouseUid: 162,
    Data: [{ description: "private", success: true, html: "<script>private</script>" }, { unsafe: "private" }] };
  const clean = debugShape(raw);
  assert.equal(clean.Status, "Late");
  assert.equal(clean.warehouseUid, 162);
  assert.equal(clean.Data.length, 1);
  assert.equal(clean.Data[0].success, true);
  assert.doesNotMatch(JSON.stringify(clean), /private|cookie|username|notes|token|authorization/i);
  assert.deepEqual(debugShape(clean), clean);
});

test("debug leaves fetch promises, errors, downloads and later wrappers intact", async () => {
  const code = ["debug-policy", "debug-recorder"].map(name =>
    readFileSync(new URL("./" + name + ".mjs", import.meta.url), "utf8").replace(/^export /gm, "")).join("\n");
  const origin = "https://warehouse.invalid";
  const response = new Response("private", { headers: { "Content-Type": "application/zip" } });
  const promise = Promise.resolve(response);
  const error = new Error("private");
  const window = { fetch: path => path.endsWith("Fail") ? Promise.reject(error) : promise };
  const context = vm.createContext({ window, location: { origin }, document: { baseURI: origin + "/" },
    URL, URLSearchParams, FormData, TextDecoder, clearTimeout, setTimeout });
  const begin = vm.runInContext(code + "\nbeginRelayRecording", context);
  const stop = begin({ config: { relayId: "wms" }, identityPath: "/PODWeb/", actualPage() {} }, () => {}, () => {});
  try {
    assert.equal(window.fetch("/PODWeb/Receiving/Print"), promise);
    assert.equal(window.fetch("https://other.invalid/PODWeb/Receiving/Print"), promise);
    await assert.rejects(window.fetch("/PODWeb/Receiving/Fail"), e => e === error);
    assert.equal(await response.text(), "private");
    const later = () => {};
    window.fetch = later;
    const rows = stop();
    assert.equal(rows.length, 2);
    assert.equal(rows[0].format, "zip");
    assert.equal(rows[1].issue, "network");
    assert.doesNotMatch(JSON.stringify(rows), /private/);
    assert.equal(window.fetch, later);
  } finally { stop(); }
});

test("WMS check-in parameters survive recording and storage without exposing the driver", () => {
  const data = { pocd_Uid: "658004", loadingDockUid: "0", warehouseUid: "162", pocd_DriverName: "Private Driver", checkOut: "false" };
  const summary = debugShape(debugShape(data));
  assert.deepEqual({ ...summary }, { ...data, pocd_DriverName: "[masked]" });
  const response = debugShape(debugShape({ Data: [{ Pocd_Uid: 42, Pocde_Uid: 43, Status: "Delivery Prep",
    Driver: "Private Driver", RouteNumber: "SH01", LoadLocation: "STG-10-B" }],
    dispatchDate: "2026/12/26", deliveryDate: "2026-12-28T00:00:00", hideCheckOuted: "1" }));
  assert.equal(response.Data[0].Pocd_Uid, 42);
  assert.equal(response.Data[0].Status, "Delivery Prep");
  assert.equal(response.Data[0].RouteNumber, "SH01");
  assert.equal(response.Data[0].LoadLocation, "STG-10-B");
  assert.equal(response.dispatchDate, "2026/12/26");
  assert.equal(response.deliveryDate, "2026-12-28T00:00:00");
  assert.equal(response.hideCheckOuted, "1");
  assert.doesNotMatch(JSON.stringify(response), /Private/);
  const invalid = debugShape({ orderNumber: "12345678", arbitraryUid: 345, userUid: 567,
    pocd_Uid: "private", status: "private", DriverName: { public: "private" },
    checkOut: "private", dispatchDate: "2026/12/26 private", session: "secret" });
  assert.doesNotMatch(JSON.stringify(invalid), /12345678|345|567|private|secret/);
});

test("return fields survive both passes only on WMS returns, without free text or customer identifiers", () => {
  const event = { at: 1, ms: 25, source: "xhr", method: "POST", status: 200, issue: "", format: "json",
    path: "/PODWeb/ConfirmStopOutcomes/AcceptOutcomes", query: { pocdl_Uid: "12345", isRouteReconcile: "true" },
    request: { pocd_Uid: 123, refusedStopItems: [{ Qty: 2, Action: "Delivery", Outcome: "Refused", LPN: "private" }],
      missedStopItems: [{ CarrierDispatchLegUid: 12345, Outcome: "Missed with attempt", Notes: "private" }] },
    response: { Success: true, Data: { StopStatus: "Partial", DeliveryRefused: 1, PickUpCompleted: 0,
      ServiceAdditional: 1, StopItemDetails: [{ Action: "Pick Up", Outcome: "Completed", QtyCount: "3",
        OrderNumber: "private", SerialNumber: "private", Driver: "private", Description: "private" }] } } };
  const clean = debugEvent(event, "wms");
  assert.deepEqual(debugEvent(clean, "wms"), clean);
  assert.equal(clean.query.pocdl_Uid, "12345");
  assert.equal(clean.query.isRouteReconcile, "true");
  assert.equal(clean.request.refusedStopItems[0].Qty, 2);
  assert.equal(clean.request.refusedStopItems[0].Outcome, "Refused");
  assert.equal(clean.request.missedStopItems[0].Outcome, "Missed with attempt");
  assert.equal(clean.response.Data.StopStatus, "Partial");
  assert.equal(clean.response.Data.DeliveryRefused, 1);
  assert.equal(clean.response.Data.PickUpCompleted, 0);
  assert.equal(clean.response.Data.StopItemDetails[0].Action, "Pick Up");
  assert.equal(clean.response.Data.StopItemDetails[0].QtyCount, "3");
  assert.doesNotMatch(JSON.stringify(clean), /private/);
  for (const [relay, path] of [["wms", "/PODWeb/OrderInquiry/GetOrders"], ["dmp", "/api/dashboard/v1/driversDeliveries"]]) {
    const other = debugEvent({ ...event, path }, relay);
    assert.equal(other.request.refusedStopItems[0].Qty, "[number]");
    assert.equal(other.request.refusedStopItems[0].Outcome, "[string]");
  }
  const unsafe = debugEvent({ ...event, response: { Qty: "123456789", Action: "Call private", Outcome: "Delivered private",
    RouteStatus: "private", ClosedDateTimeStr: "12/26/2026 private", ReturnDate: "private", ReconcileStatus: "private" } }, "wms");
  assert.doesNotMatch(JSON.stringify(unsafe), /private|123456789/);
});

test("WMS route sampling follows the selected dispatch even across overlapping XHR and fetch refreshes", async () => {
  const code = ["debug-policy", "debug-recorder"].map(name =>
    readFileSync(new URL("./" + name + ".mjs", import.meta.url), "utf8").replace(/^export /gm, "")).join("\n");
  class XHR extends EventTarget {
    open() {}
    send() {}
    getResponseHeader(key) { return key === "content-type" ? "application/json" : null; }
    finish(data) {
      this.status = 200;
      this.responseText = JSON.stringify(data);
      this.dispatchEvent(new Event("load"));
    }
  }
  const route = { Pocd_Uid: 202, RouteNumber: "SH25", DriverName: "private", RouteStatus: "ML Departed",
    ReconcileStatus: "In Progress", Stops: 10, Completed: 9, Missed: 1, Skipped: 0, Remaining: 0,
    ToDeliverPieces: 15, DeliveredPieces: 14, ToPickUpPieces: 1, PickedUpPieces: 1,
    ExpectedPiecesToReconcile: 2, ReconciledPieces: 1, BalanceToReconcile: 1,
    ReturnDate: "2026-12-26T14:00:00", EndUnloadDate: null, ClosedDateTimeStr: "12/26/2026 2:10:00 PM" };
  const board = { Success: true, Data: [{ Pocd_Uid: 101, RouteNumber: "SH02" }, route] };
  const window = { XMLHttpRequest: XHR, fetch: () => Promise.resolve(Response.json(board)) };
  const origin = "https://warehouse.invalid";
  const context = vm.createContext({ window, location: { origin }, document: { baseURI: origin + "/" },
    URL, URLSearchParams, FormData, TextDecoder, clearTimeout, setTimeout });
  const begin = vm.runInContext(code + "\nbeginRelayRecording", context);
  const stop = begin({ config: { relayId: "wms" }, identityPath: "/PODWeb/", actualPage() {} }, () => {}, () => {});
  const xhr = (path, body) => {
    const x = new XHR();
    x.open(body ? "POST" : "GET", "/PODWeb/" + path);
    x.send(body);
    return x;
  };
  try {
    xhr("CheckInOutDriver/GetCheckInOutDriver?pocd_Uid=202&isRouteReconcile=true").finish({ Success: true });
    const path = "RouteReconcile/GetRoutes?open=true&includeRoutesExpectedAfterToday=false";
    const slow = xhr(path);
    xhr("ConfirmStopOutcomes/AcceptOutcomes", JSON.stringify({ pocd_Uid: 303,
      missedStopItems: [{ Qty: 1, Outcome: "Missed", OrderNumber: "private" }] })).finish({ Success: true });
    const res = await window.fetch("/PODWeb/" + path);
    assert.deepEqual(await res.json(), board);
    slow.finish(board);
    await new Promise(resolve => setImmediate(resolve));
    const saved = stop().map(e => debugEvent(e, "wms"));
    assert.equal(saved[1].query.open, "true");
    assert.equal(saved[1].query.includeRoutesExpectedAfterToday, "false");
    assert.equal(saved[1].response.Data.length, 1);
    assert.deepEqual({ ...saved[1].response.Data[0] }, { ...route, DriverName: "[masked]" });
    assert.equal(saved[2].request.missedStopItems[0].Outcome, "Missed");
    assert.equal(saved[3].response.Data.length, 0);
    assert.deepEqual({ ...saved[3].response.debugRouteSample }, { Pocd_Uid: "303", found: false });
    assert.doesNotMatch(JSON.stringify(saved), /private|SH02/);
  } finally { stop(); }
});

test("Paycom keeps attendance structure, masks dynamic paths, field values and unknown keys even on a second pass", () => {
  const event = { path:"/v4/cl/web.php/timeAttendance/getAbsences/9754132", at:1, ms:42,
    method:"POST", status:200, format:"json", source:"xhr", issue:"",
    query:{startDate:"2026-12-01",token:"private"},request:{filter:{employeeId:9754132}},
    response:{rows:[{date:"2026-12-01", absent:true, hours:7.5, status:"Late", firstName:"private",
      employeeId:9754132, notes:"private", bankAccount:"private", privateKey:"private"}, {date:"private"}]} };
  const clean = debugEvent(event,"paycom");
  assert.equal(clean.path, "/v4/cl/web.php/timeAttendance/getAbsences/[segment]");
  assert.equal(clean.response.rows.length, 1);
  assert.equal(clean.response.rows[0].absent, "[boolean]");
  assert.equal(clean.request.filter.employeeId,"[number]");
  assert.equal(clean.query.startDate,"[string]");
  assert.doesNotMatch(JSON.stringify(clean), /private|9754132|2026|Late|7\.5|token|name|notes|bank/i);
  assert.deepEqual(debugEvent(clean,"paycom"), clean);
  for (const path of ["/v4/cl/web.php/login","/api/payroll","/api/token","/api/directDeposit","/api/user/profile","/api/benefits","/api/accounts","/api/reports?raw=1","/not-a-report"])
    assert.equal(debugEvent({...event,path},"paycom"),null);
});
