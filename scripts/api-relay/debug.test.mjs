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
