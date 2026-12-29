import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const protocol = readFileSync(new URL("./protocol.mjs", import.meta.url), "utf8").replace(/^export /gm, "");
const executor = readFileSync(new URL("./executor.mjs", import.meta.url), "utf8").replace(/^export /gm, "");
const tick = () => new Promise((resolve) => setImmediate(resolve));

function fixture(t, options = {}) {
  const elements = [], events = new Map(), sockets = [], requests = [], responses = new Map();
  const popup = { closed: false, close() { this.closed = true; } };
  const element = (tag) => {
    const el = { tag, textContent: "", style: {}, children: [], append(...children) { this.children.push(...children); }, remove() { this.removed = true; }, setAttribute() {}, attachShadow() { return element("shadow"); }, querySelector: (selector) => selector === "dialog.temco-flow" ? options.dialog : null };
    elements.push(el); return el;
  };
  const window = { addEventListener: (name, fn) => events.set(name, fn), removeEventListener: (name) => events.delete(name), open: () => popup };
  class Socket {
    static OPEN = 1; static CLOSING = 2;
    constructor(url) { this.url = url; this.readyState = 1; this.sent = []; sockets.push(this); }
    send(text) { this.sent.push(JSON.parse(text)); }
    close() { this.readyState = 3; }
    message(message) { return this.onmessage({ data: JSON.stringify(message) }); }
  }
  let identity = "user-one";
  const location = { origin: "https://dmp.test", pathname: "/ops" };
  const context = vm.createContext({ window, CSS: { supports: (_, value) => value === "red" }, document: { createElement: element, createTextNode: (s) => s, body: element("body") }, location, WebSocket: Socket, URL, URLSearchParams, AbortController, TextEncoder, TextDecoder, crypto: { randomUUID: () => "test-nonce" }, alert: (s) => { throw new Error(s); }, setTimeout, clearTimeout, setInterval, clearInterval, fetch: async (url, options) => {
    requests.push({ url, ...options });
    if (responses.has(new URL(url).pathname)) return responses.get(new URL(url).pathname)(options);
    if (new URL(url).pathname === "/identity/me") return new Response(JSON.stringify({ subject: identity }), { status: 200, headers: { "Content-Type": "application/json" } });
    return new Response("data", { status: 200 });
  } });
  const config = { temcoOrigin: "https://temco.test", wsUrl: "wss://temco.test/api/api-relay/ws", allowedOrigins: ["https://dmp.test"], maxConcurrent: 4, maxResponseBytes: 64, ...options };
  if (options.mounts) Object.assign(context, options.mounts);
  const inject = () => vm.runInContext(`(()=>{${protocol}\n${executor}\nstartDmpRelay(${JSON.stringify(config)});})();`, context);
  inject();
  t.after(() => window.__temcoApiRelay?.stop());
  const connect = elements.find((e) => e.tag === "button" && e.textContent === "Connect");
  connect.onclick();
  const pair = async (overrides = {}) => events.get("message")({ origin: "https://temco.test", source: popup, data: { type: "temco-api-relay-pair", nonce: "test-nonce", token: "token", relayId: config.relayId, relayRevision: config.relayRevision }, ...overrides });
  const ready = async () => {
    await pair(); const ws = sockets.at(-1); ws.onopen();
    await ws.message({ type: "paired", identity: { path: "/identity/me", timeoutMs: 1000 }, subjectPath: "subject" });
    await ws.message({ type: "ready" }); return ws;
  };
  return { sockets, requests, responses, pair, ready, popup, identity: (value) => { identity = value; }, events, window, location, inject };
}

test("executor accepts pairing only from the expected Temco popup and nonce", async (t) => {
  const f = fixture(t);
  await f.pair({ origin: "https://evil.test" }); await f.pair({ source: {} }); await f.pair({ data: { type: "temco-api-relay-pair", nonce: "wrong", token: "token" } });
  assert.equal(f.sockets.length, 0);
  const ws = await f.ready(); assert.equal(ws.sent[0].type, "pair"); assert.equal(ws.sent[1].subject, "user-one");
});

test("executor uses same-origin credentials and rejects redirects and cross-origin jobs", async (t) => {
  const f = fixture(t), ws = await f.ready();
  await ws.message({ type: "request", requestId: "one", request: { path: "/api/data" } }); await tick(); await tick();
  const request = f.requests.find((r) => r.url.endsWith("/api/data"));
  assert.equal(request.credentials, "same-origin"); assert.equal(request.mode, "same-origin"); assert.equal(request.redirect, "error");
  assert.equal(ws.sent.find((m) => m.requestId === "one").body, "data");
  await ws.message({ type: "request", requestId: "evil", request: { path: "//evil.test" } }); await tick();
  assert.equal(ws.sent.find((m) => m.requestId === "evil").ok, false);
  assert.equal(f.requests.some((r) => r.url.includes("evil.test")), false);
});

test("executor permits out-of-order completion with independent request IDs", async (t) => {
  const f = fixture(t), ws = await f.ready();
  let resolveSlow;
  f.responses.set("/slow", () => new Promise((resolve) => { resolveSlow = resolve; }));
  await ws.message({ type: "request", requestId: "slow", request: { path: "/slow" } }); await tick();
  await ws.message({ type: "request", requestId: "fast", request: { path: "/fast" } }); await tick(); await tick();
  assert.deepEqual(ws.sent.filter((m) => m.type === "result").map((m) => m.requestId), ["fast"]);
  resolveSlow(new Response("slow")); await tick(); await tick();
  assert.deepEqual(ws.sent.filter((m) => m.type === "result").map((m) => m.requestId), ["fast", "slow"]);
});

test("executor catches an account switch before sending the requested API call", async (t) => {
  const f = fixture(t), ws = await f.ready(); f.identity("user-two");
  await ws.message({ type: "request", requestId: "one", request: { path: "/api/private" } }); await tick(); await tick();
  assert.equal(f.requests.some((r) => r.url.endsWith("/api/private")), false);
  assert.equal(ws.sent.some((m) => m.type === "identity-changed"), true);
  assert.equal(ws.readyState, 3);
});

test("executor detects an account change during a request and withholds its result", async (t) => {
  const f = fixture(t), ws = await f.ready();
  f.responses.set("/switch", () => { f.identity("user-two"); return new Response("private response"); });
  await ws.message({ type: "request", requestId: "one", request: { path: "/switch" } }); await tick(); await tick();
  assert.equal(ws.sent.some((m) => m.type === "result" && m.ok === true), false);
  assert.equal(ws.sent.some((m) => m.type === "identity-changed"), true);
});

test("executor bounds streamed response size", async (t) => {
  const f = fixture(t), ws = await f.ready();
  f.responses.set("/large", () => new Response("x".repeat(65)));
  await ws.message({ type: "request", requestId: "large", request: { path: "/large" } }); await tick(); await tick();
  assert.match(ws.sent.find((m) => m.requestId === "large").error, /too large/);
});

test("executor aborts cancelled work without retrying", async (t) => {
  const f = fixture(t), ws = await f.ready();
  f.responses.set("/slow", ({ signal }) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")))));
  await ws.message({ type: "request", requestId: "slow", request: { path: "/slow" } }); await tick();
  await ws.message({ type: "cancel", requestId: "slow" }); await tick();
  assert.match(ws.sent.find((m) => m.requestId === "slow").error, /cancelled/);
  assert.equal(f.requests.filter((r) => r.url.endsWith("/slow")).length, 1);
});

test("managed executor rejects a different definition revision in the pairing window", async t => {
  const f = fixture(t, { relayId: "warehouse", relayRevision: 3, pathPrefix: "/ops" });
  await f.pair({ data: { type: "temco-api-relay-pair", nonce: "test-nonce", token: "token", relayId: "warehouse", relayRevision: 2 } });
  assert.equal(f.sockets.length, 0);
});

test("moving outside the configured page path stops calls before accessing the external API", async t => {
  const f = fixture(t, { relayId: "warehouse", relayRevision: 3, pathPrefix: "/ops" }), ws = await f.ready();
  f.location.pathname = "/private";
  await ws.message({ type: "request", requestId: "blocked", request: { path: "/api/must-not-run" } }); await tick(); await tick();
  assert.equal(f.requests.some(request => request.url.endsWith("/api/must-not-run")), false);
  assert.equal(ws.readyState, 3);
});

test("reinjecting cannot replace or cancel an executor with in-flight work", async t => {
  const f = fixture(t), ws = await f.ready();
  f.responses.set("/slow", ({ signal }) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")))));
  await ws.message({ type: "request", requestId: "original", request: { path: "/slow" } }); await tick();
  const original = f.window.__temcoApiRelay;
  assert.equal(original.busy(), true);
  assert.throws(() => f.inject(), /still running/);
  assert.equal(f.window.__temcoApiRelay, original); assert.equal(ws.readyState, 1);
});

test("executor supports COOP challenge/verifier pairing without window.opener postMessage", async t => {
  const elements = [], sockets = [], openedUrls = [];
  const popup = { closed: true, close() {} };
  const element = (tag) => {
    const el = { tag, textContent: "", style: {}, children: [], append(...children) { this.children.push(...children); }, remove() {}, setAttribute() {}, attachShadow() { return element("shadow"); } };
    elements.push(el); return el;
  };
  const windowObj = { addEventListener() {}, removeEventListener() {}, open: (url) => { openedUrls.push(url); return popup; } };
  class Socket {
    static OPEN = 1; static CLOSING = 2;
    constructor(url) { this.url = url; this.readyState = 1; this.sent = []; sockets.push(this); }
    send(text) { this.sent.push(JSON.parse(text)); }
    close() { this.readyState = 3; }
    message(message) { return this.onmessage({ data: JSON.stringify(message) }); }
  }
  const scheduled = [];
  const fakeSetTimeout = (fn, ms) => { scheduled.push({ fn, ms }); return scheduled.length; };
  const context = vm.createContext({
    window: windowObj,
    document: { createElement: element, createTextNode: (s) => s, body: element("body") },
    location: { origin: "https://wms.test", pathname: "/PODWeb/DeliveryPreparation" },
    WebSocket: Socket, URL, URLSearchParams, AbortController, TextEncoder, TextDecoder, btoa,
    crypto: globalThis.crypto,
    alert: (s) => { throw new Error(s); },
    setTimeout: fakeSetTimeout, clearTimeout: () => {}, setInterval: () => 1, clearInterval: () => {},
    fetch: async () => new Response(JSON.stringify({ subject: "wms-user" }), { status: 200, headers: { "Content-Type": "application/json" } }),
  });
  const config = { temcoOrigin: "https://temco.test", wsUrl: "wss://temco.test/api/api-relay/ws", allowedOrigins: ["https://wms.test"], relayId: "wms", relayRevision: 1, pathPrefix: "/PODWeb", maxConcurrent: 4, maxResponseBytes: 1024 };
  vm.runInContext(`(()=>{${protocol}\n${executor}\nstartDmpRelay(${JSON.stringify(config)});})();`, context);
  t.after(() => windowObj.__temcoApiRelay?.stop());
  // Let pre-generated pairSecret resolve before Connect click.
  await new Promise(r => setTimeout(r, 20));
  const connect = elements.find((e) => e.tag === "button" && e.textContent === "Connect");
  connect.onclick();
  assert.equal(openedUrls.length, 1);
  const pairUrl = new URL(openedUrls[0]);
  const challenge = pairUrl.searchParams.get("challenge");
  assert.match(challenge || "", /^[A-Za-z0-9_-]{43}$/);
  // Trigger the scheduled 600ms pair-wait timer.
  const waitJob = scheduled.find(j => j.ms === 600);
  assert.ok(waitJob);
  waitJob.fn();
  const ws = sockets.at(-1);
  ws.onopen();
  assert.equal(ws.sent[0].type, "pair-wait");
  assert.notEqual(ws.sent[0].verifier, challenge);
  await ws.message({ type: "paired", identity: { path: "/PODWeb/", timeoutMs: 1000 }, subjectPath: "subject" });
  assert.equal(ws.sent[1].type, "identity");
  assert.equal(ws.sent[1].subject, "wms-user");
  await ws.message({ type: "ready" });
});

test("executor widget is draggable from its header, clamps to viewport, and exposes actions slot", (t) => {
  const elements = [];
  const winListeners = new Map();
  const element = (tag) => {
    const listeners = new Map();
    const el = {
      tag,
      textContent: "",
      style: {},
      children: [],
      listeners,
      append(...children) { this.children.push(...children); },
      remove() { this.removed = true; },
      setAttribute() {},
      addEventListener(name, fn) { listeners.set(name, fn); },
      removeEventListener(name, fn) { if (listeners.get(name) === fn) listeners.delete(name); },
      getBoundingClientRect() { return { left: 700, top: 600, width: 300, height: 140 }; },
      attachShadow() { return element("shadow"); },
    };
    elements.push(el);
    return el;
  };
  const windowObj = {
    innerWidth: 1024,
    innerHeight: 768,
    addEventListener(name, fn) { winListeners.set(name, fn); },
    removeEventListener(name, fn) { if (winListeners.get(name) === fn) winListeners.delete(name); },
    open: () => null,
  };
  const context = vm.createContext({
    window: windowObj,
    document: { createElement: element, createTextNode: (s) => s, body: element("body") },
    location: { origin: "https://wms.test", pathname: "/PODWeb/DeliveryPreparation" },
    WebSocket: class {}, URL, AbortController, TextEncoder, TextDecoder,
    crypto: { randomUUID: () => "drag-test" },
    alert: (s) => { throw new Error(s); },
    setTimeout, clearTimeout, setInterval, clearInterval,
    fetch: async () => new Response("{}", { status: 200 }),
  });
  const config = { name: "WMS", temcoOrigin: "https://temco.test", wsUrl: "wss://temco.test/api/api-relay/ws", allowedOrigins: ["https://wms.test"], relayId: "wms", relayRevision: 5, pathPrefix: "/PODWeb", maxConcurrent: 4, maxResponseBytes: 1024 };
  const handle = vm.runInContext(`(()=>{${protocol}\n${executor}\nreturn startDmpRelay(${JSON.stringify(config)});})();`, context);
  t.after(() => windowObj.__temcoApiRelay?.stop());
  assert.ok(handle.actions);
  assert.ok(handle.header);
  assert.match(handle.host.style.cssText, /right:16px;bottom:16px/);
  handle.header.listeners.get("mousedown")({ button: 0, clientX: 720, clientY: 620, preventDefault() {} });
  assert.equal(handle.host.style.right, "auto");
  assert.equal(handle.host.style.bottom, "auto");
  winListeners.get("mousemove")({ clientX: 2000, clientY: -100 });
  assert.equal(handle.host.style.left, "724px");
  assert.equal(handle.host.style.top, "0px");
  winListeners.get("mouseup")();
  assert.equal(handle.header.style.cursor, "grab");
  handle.stop();
  assert.equal(winListeners.has("mousemove"), false);
  assert.equal(winListeners.has("mouseup"), false);
  assert.equal(winListeners.has("resize"), false);
});

test("executor streams binary responses as base64 with per-request maxResponseBytes", async (t) => {
  const payload = new Uint8Array(80);
  for (let i = 0; i < payload.length; i++) payload[i] = (i * 31 + 7) & 0xff;
  const elements = [], events = new Map(), sockets = [];
  const popup = { closed: false, close() { this.closed = true; } };
  const element = (tag) => {
    const el = { tag, textContent: "", style: {}, children: [], append(...children) { this.children.push(...children); }, remove() {}, setAttribute() {}, attachShadow() { return element("shadow"); } };
    elements.push(el); return el;
  };
  const windowObj = { addEventListener: (name, fn) => events.set(name, fn), removeEventListener: (name) => events.delete(name), open: () => popup };
  class Socket {
    static OPEN = 1; static CLOSING = 2;
    constructor(url) { this.url = url; this.readyState = 1; this.sent = []; sockets.push(this); }
    send(text) { this.sent.push(JSON.parse(text)); }
    close() { this.readyState = 3; }
    message(message) { return this.onmessage({ data: JSON.stringify(message) }); }
  }
  const context = vm.createContext({
    window: windowObj,
    document: { createElement: element, createTextNode: (s) => s, body: element("body") },
    location: { origin: "https://wms.test", pathname: "/PODWeb" },
    WebSocket: Socket, URL, URLSearchParams, AbortController, TextEncoder, TextDecoder, btoa,
    crypto: { randomUUID: () => "bin-nonce" },
    alert: (s) => { throw new Error(s); },
    setTimeout, clearTimeout, setInterval, clearInterval,
    fetch: async (url) => {
      if (new URL(url).pathname === "/identity/me") return new Response(JSON.stringify({ subject: "wms-user" }), { status: 200, headers: { "Content-Type": "application/json" } });
      return new Response(payload, { status: 200, headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" } });
    },
  });
  const config = { temcoOrigin: "https://temco.test", wsUrl: "wss://temco.test/api/api-relay/ws", allowedOrigins: ["https://wms.test"], maxConcurrent: 4, maxResponseBytes: 64 };
  vm.runInContext(`(()=>{${protocol}\n${executor}\nstartDmpRelay(${JSON.stringify(config)});})();`, context);
  t.after(() => windowObj.__temcoApiRelay?.stop());
  elements.find((e) => e.tag === "button" && e.textContent === "Connect").onclick();
  await events.get("message")({ origin: "https://temco.test", source: popup, data: { type: "temco-api-relay-pair", nonce: "bin-nonce", token: "token" } });
  const binWs = sockets.at(-1); binWs.onopen();
  await binWs.message({ type: "paired", identity: { path: "/identity/me", timeoutMs: 1000 }, subjectPath: "subject" });
  await binWs.message({ type: "ready" });
  await binWs.message({ type: "request", requestId: "bin-1", request: { path: "/report.xlsx", responseType: "base64", maxResponseBytes: 128 } });
  await tick(); await tick();
  const res = binWs.sent.find((m) => m.requestId === "bin-1");
  assert.equal(res.ok, true);
  assert.equal(res.bodyEncoding, "base64");
  assert.deepEqual(Buffer.from(res.body, "base64"), Buffer.from(payload));
});

test("a verified pairing can style the relay workflow using only recognized colors", async (t) => {
  const applied = [];
  const style = { setProperty: (key, value) => applied.push([key, value]) };
  const f = fixture(t, { dialog: { style } });
  const data = { type: "temco-api-relay-pair", nonce: "test-nonce", token: "token",
    palette: { scheme: "dark", colors: { primary: "red", unknown: "red", neutral: "invalid" } } };
  await f.pair({ origin: "https://other.test", data });
  assert.equal(style.colorScheme, undefined);
  assert.deepEqual(applied, []);
  await f.pair({ data });
  assert.equal(style.colorScheme, "dark");
  assert.deepEqual(applied, [["--color-primary", "red"]]);
  assert.equal(f.sockets.length, 1);
});

async function resultFor(ws, id) {
  for (let n=0; n<200; n++) {
    const result = ws.sent.find(m => m.requestId === id && m.type === "result");
    if (result) return result;
    await new Promise(r => setTimeout(r, 20));
  }
  assert.fail("No result for " + id);
}

test("WMS retries malformed read JSON, and a transient post-edit identity failure never repeats the edit", async t => {
  const f = fixture(t, { relayId:"wms" }), ws = await f.ready();
  const path = "/PODWeb/OrderInquiry/GetOrderDetails";
  let reads = 0, edits = 0, checks = 0;
  f.responses.set(path, () => new Response(++reads === 1 ? "broken" : "{}"));
  await ws.message({ type:"request", requestId:"read", request:{path, method:"POST"} });
  assert.equal((await resultFor(ws,"read")).body, "{}");
  assert.equal(reads,2);
  f.responses.set("/edit", () => {
    edits++;
    f.responses.set("/identity/me", () => ++checks === 1 ? new Response("delay",{status:429}) : Response.json({subject:"user-one"}));
    return new Response("ok");
  });
  await ws.message({ type:"request", requestId:"edit", request:{path:"/edit", method:"POST"} });
  assert.equal((await resultFor(ws,"edit")).body,"ok");
  assert.equal(edits,1); assert.equal(checks,2); assert.equal(ws.readyState,1);
});

test("exhausted session checks withhold data and recover on the same socket", async t => {
  const f = fixture(t,{ relayId:"wms" }), ws = await f.ready();
  f.responses.set("/identity/me", () => Response.json({subject:"podweb-session"}));
  await ws.message({type:"request",requestId:"held",request:{path:"/edit",method:"POST"}});
  assert.equal((await resultFor(ws,"held")).ok,false);
  assert.equal(f.requests.some(r => r.url.endsWith("/edit")),false);
  f.responses.delete("/identity/me");
  await ws.message({type:"request",requestId:"next",request:{path:"/status"}});
  assert.equal((await resultFor(ws,"next")).ok,true);
  assert.equal(ws.readyState,1);
});

test("a buffered write arriving after its deadline is refused, and a confirmed logout still disconnects", async t => {
  const f = fixture(t), ws = await f.ready();
  await ws.message({type:"request",requestId:"expired",acceptedAt:Date.now()-5000,request:{path:"/stale",method:"POST",timeoutMs:1000}});
  assert.equal((await resultFor(ws,"expired")).ok,false);
  assert.equal(f.requests.some(r => r.url.endsWith("/stale")),false);
  f.responses.set("/identity/me", () => new Response("signed out",{status:401}));
  await ws.message({type:"request",requestId:"logout",request:{path:"/private"}});
  await tick();
  assert.equal(ws.readyState,3);
});

test("standalone WMS board retries reads serially and never retries a timed-out edit", async () => {
  const calls = [];
  const context = vm.createContext({URL, Response, AbortController, location:{origin:"https://wms.test"}, setTimeout,clearTimeout});
  const adapter = vm.runInContext("(()=>{" + executor + "\nreturn createWmsFetch;})()",context);
  const request = adapter(async url => {
    calls.push(url);
    if (url === "/edit") throw new Error("lost response");
    return calls.length === 1 ? new Response("busy",{status:503}) : Response.json([]);
  });
  const path = "/PODWeb/DeliveryPreparation/GetDeliveryRoutes";
  const read = request(path,{method:"POST"});
  const edit = assert.rejects(request("/edit",{method:"POST"}),/lost response/);
  assert.deepEqual(await (await read).json(),[]);
  await edit;
  assert.deepEqual(calls,[path,path,"/edit"]);
});

test("reverse label workbook uses a browser multipart boundary, warehouse 162 and no POST replay", async () => {
  const { relayPayload, mayRetryRead } = vm.runInNewContext(executor + "\n({ relayPayload, mayRetryRead })",
    { AbortController, atob, FormData, Blob });
  const request = { path: "/PODWeb/ReverseLabeling/UploadMatchInventory", method: "POST",
    headers: { "Content-Type": "application/x-temco-reverse-xlsx" }, body: btoa("PKtest") };
  const result = relayPayload("wms", request);
  assert.equal(result.headers["Content-Type"], undefined);
  assert.equal(result.body.get("warehouseUid"), "162");
  assert.equal(await result.body.get("file").text(), "PKtest");
  assert.throws(() => relayPayload("dmp", request));
  assert.throws(() => relayPayload("wms", { ...request, path: "/another" }));
  for (const name of ["UploadMatchInventory", "MatchReturnInventory", "PrintLabelsReverseLabeling"]) {
    assert.equal(mayRetryRead("wms", { ...request, path: "/PODWeb/ReverseLabeling/" + name }), false);
  }
});

test("WMS executor runs receiving during the LPN report and blocks unrelated work", async t => {
  const f = fixture(t, { relayId: "wms" }), ws = await f.ready();
  let finish;
  const path = "/PODWeb/CustomReports/CustomReportRun";
  f.responses.set(path, () => new Promise(resolve => { finish = resolve; }));
  await ws.message({ type: "request", requestId: "report", request: { method: "POST", path,
    responseType: "base64", body: "poCustomReportUid=16&filterSysID=5296" } });
  await tick();
  await ws.message({ type: "request", requestId: "asn", request: { path: "/PODWeb/Receiving/ShowReceivingDetailLpn" } });
  await tick(); await tick();
  assert.equal(ws.sent.find(m => m.requestId === "asn").ok, true);
  await ws.message({ type: "request", requestId: "edit", request: { method: "POST", path: "/edit" } });
  await tick();
  assert.equal(ws.sent.find(m => m.requestId === "edit").ok, false);
  assert.equal(f.requests.some(r => r.url.endsWith("/edit")), false);
  finish(new Response("done"));
  await tick();
});

test("Paycom recorder never calls the upstream identity or executes an offered request", async t => {
  const mounted = [];
  const f = fixture(t, { relayId:"paycom", relayRevision:1, mounts: {
    mountPaycomWarnings() { mounted.push("warnings"); },
    mountPaycomPoints() { mounted.push("points"); },
    mountDebugPanel() { mounted.push("debug"); },
  } });
  await f.pair();
  const ws = f.sockets.at(-1);
  ws.onopen();
  await ws.message({ type:"paired", connectionId:"synthetic", recordingOnly:true });
  await ws.message({ type:"ready", paycomImport:true, debugAdmin:false });
  assert.deepEqual(mounted, ["points","warnings"]);
  await ws.message({ type:"offer", requestId:"ignored" });
  await ws.message({ type:"request", requestId:"ignored", request:{path:"/v4/cl/web.php/"} });
  assert.deepEqual(ws.sent.map(m => m.type), ["pair"]);
  assert.equal(f.requests.length,0);
});
