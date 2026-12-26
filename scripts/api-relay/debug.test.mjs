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
