import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import WebSocket from "ws";
import { controlKey, createApiRelayServer } from "./server.mjs";

const secret = "api-relay-test-secret-at-least-32-characters";
const origin = "https://dmp.test";
const alice = { userId: "alice", sessionId: "alice-session" };
const bob = { userId: "bob", sessionId: "bob-session" };
const identity = { path: "/api/me", timeoutMs: 1000 };

async function fixture(t, options = {}) {
  const relay = createApiRelayServer({ secret, allowedOrigins: [origin], heartbeatMs: 60000, ...options });
  relay.server.listen(0, "127.0.0.1"); await once(relay.server, "listening");
  t.after(() => relay.close());
  const url = `http://127.0.0.1:${relay.server.address().port}`;
  async function control(action, owner = alice, data = {}, key = controlKey(secret)) {
    const res = await fetch(`${url}/control`, { method: "POST", headers: { "X-Api-Relay-Key": key, "Content-Type": "application/json" }, body: JSON.stringify({ action, owner, ...data }) });
    return { status: res.status, ...await res.json() };
  }
  async function token(owner = alice, relayId) {
    const result = await control("pair", owner, { origin, identity, subjectPath: "user.id", relayId });
    assert.equal(result.status, 200);
    return result.token;
  }
  async function connect(tokenValue, wsOrigin = origin, resume) {
    const ws = new WebSocket(`${url.replace("http:", "ws:")}/api/api-relay/ws`, { origin: wsOrigin });
    const messages = [], waiters = [];
    ws.on("error", () => {});
    ws.on("message", (raw) => {
      const message = JSON.parse(raw.toString());
      const index = waiters.findIndex((w) => w.matches(message));
      if (index >= 0) waiters.splice(index, 1)[0].resolve(message); else messages.push(message);
    });
    const next = (type) => new Promise((resolve, reject) => {
      const index = messages.findIndex((m) => m.type === type);
      if (index >= 0) { resolve(messages.splice(index, 1)[0]); return; }
      const timer = setTimeout(() => reject(new Error(`No ${type} message`)), 2000);
      waiters.push({ matches: (m) => m.type === type, resolve: (m) => { clearTimeout(timer); resolve(m); } });
    });
    await once(ws, "open");
    ws.send(JSON.stringify(resume ?? { type: "pair", token: tokenValue }));
    return { ws, next, messages, send: (m) => ws.send(JSON.stringify(m)) };
  }
  async function paired(owner = alice, subject = "dmp-alice") {
    const client = await connect(await token(owner));
    const result = await client.next("paired");
    client.send({ type: "identity", subject });
    await client.next("ready");
    return { ...client, id: result.connectionId, subject };
  }
  const request = (c, path = "/api/data", owner = alice, timeoutMs = 1000) => control("request", owner, { connectionId: c.id, request: { path, timeoutMs } });
  const respond = (c, job, body = "done", extra = {}) => c.send({ type: "result", requestId: job.requestId, ok: true, status: 200, body, subject: c.subject, ...extra });
  return { url, control, token, connect, paired, request, respond };
}

test("control authentication and exact DMP Origin are required", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.control("connections", alice, {}, "wrong")).status, 401);
  assert.equal((await f.control("connections", alice, {}, "é".repeat(64))).status, 401);
  assert.equal((await f.control("connections")).status, 200);
  const ws = new WebSocket(`${f.url.replace("http:", "ws:")}/api/api-relay/ws`, { origin: "https://attacker.test" });
  ws.on("error", () => {});
  const status = await new Promise((resolve) => ws.on("unexpected-response", (_req, res) => { res.resume(); resolve(res.statusCode); ws.terminate(); }));
  assert.equal(status, 403);
});

test("pairing tokens are one-use and cannot choose their owner", async (t) => {
  const f = await fixture(t);
  const token = await f.token();
  const first = await f.connect(token); await first.next("paired");
  const replay = await f.connect(token);
  assert.equal((await once(replay.ws, "close"))[0], 1008);
  assert.equal((await f.control("connections", bob)).connections.length, 0);
});

test("expired tokens and tokens revoked by logout cannot connect", async (t) => {
  const f = await fixture(t, { pairMs: 1 });
  const expired = await f.token();
  // A round trip deterministically outlives the one-millisecond token lease.
  await new Promise((resolve) => setTimeout(resolve, 10));
  const c = await f.connect(expired);
  assert.equal((await once(c.ws, "close"))[0], 1008);
  const g = await fixture(t);
  const revoked = await g.token(); await g.control("revoke");
  const d = await g.connect(revoked);
  assert.equal((await once(d.ws, "close"))[0], 1008);
});

test("connection lists, requests, and disconnects are isolated per Temco user", async (t) => {
  const f = await fixture(t);
  const a = await f.paired(), b = await f.paired(bob, "dmp-bob");
  assert.deepEqual((await f.control("connections")).connections.map((c) => c.id), [a.id]);
  assert.deepEqual((await f.control("connections", bob)).connections.map((c) => c.id), [b.id]);
  assert.equal((await f.request(a, "/api/data", bob)).status, 404);
  assert.equal((await f.control("disconnect", bob, { connectionId: a.id })).status, 404);
  assert.equal(a.messages.length, 0);
});

test("concurrent requests are correlated when results finish out of order", async (t) => {
  const f = await fixture(t);
  const c = await f.paired();
  const first = f.request(c, "/api/one"); const a = await c.next("request");
  const second = f.request(c, "/api/two"); const b = await c.next("request");
  assert.notEqual(a.requestId, b.requestId);
  f.respond(c, b, "second"); f.respond(c, a, "first");
  assert.equal((await first).body, "first"); assert.equal((await second).body, "second");
});

test("a different connection cannot submit another connection's results", async (t) => {
  const f = await fixture(t);
  const a = await f.paired(), b = await f.paired(bob, "dmp-bob");
  const result = f.request(a); const job = await a.next("request");
  f.respond(b, job, "forged"); f.respond(a, job, "real");
  assert.equal((await result).body, "real");
});

test("queue bounds and per-tab concurrency do not serialize other users", async (t) => {
  const f = await fixture(t, { maxConcurrent: 1, maxQueue: 2 });
  const a = await f.paired(), b = await f.paired(bob, "dmp-bob");
  const one = f.request(a, "/one"); const job1 = await a.next("request");
  const two = f.request(a, "/two");
  // Await a separate control round trip to allow the second request to queue.
  await f.control("connections");
  assert.equal((await f.request(a, "/full")).status, 429);
  const other = f.request(b, "/other", bob); const jobB = await b.next("request");
  f.respond(b, jobB, "bob"); assert.equal((await other).body, "bob");
  assert.equal(a.messages.filter((m) => m.type === "request").length, 0);
  f.respond(a, job1); await one;
  const job2 = await a.next("request"); assert.equal(job2.request.path, "/two"); f.respond(a, job2); await two;
});

test("timeout cancels a job, ignores late results, and does not retry", async (t) => {
  const f = await fixture(t);
  const c = await f.paired();
  const result = f.request(c, "/slow", alice, 100); const job = await c.next("request");
  assert.match((await result).error, /timed out/);
  assert.equal((await c.next("cancel")).requestId, job.requestId);
  f.respond(c, job, "late");
  const next = f.request(c, "/next"); const job2 = await c.next("request");
  assert.equal(job2.request.path, "/next"); f.respond(c, job2, "next"); assert.equal((await next).body, "next");
});

test("logout revokes only its creating session and settles outstanding work", async (t) => {
  const f = await fixture(t);
  const a = await f.paired(), b = await f.paired(bob, "dmp-bob");
  const result = f.request(a); await a.next("request");
  await f.control("revoke"); assert.match((await result).error, /session ended/);
  assert.equal((await f.control("connections", bob)).connections[0].id, b.id);
});

test("session leases expire without an authenticated Temco tab", async (t) => {
  const f = await fixture(t, { leaseMs: 60, heartbeatMs: 20 });
  const c = await f.paired();
  await once(c.ws, "close");
  assert.equal((await f.control("connections")).connections.length, 0);
});

test("renewing an expired lease cannot revive old connections before the sweep", async (t) => {
  const f = await fixture(t, { leaseMs: 40, heartbeatMs: 60000 });
  await f.paired();
  await new Promise((resolve) => setTimeout(resolve, 60));
  await f.control("lease");
  assert.equal((await f.control("connections")).connections.length, 0);
});

test("logout preserves another authenticated session of the same user", async (t) => {
  const f = await fixture(t);
  await f.paired();
  const secondSession = { userId: alice.userId, sessionId: "alice-another-session" };
  const second = await f.paired(secondSession);
  await f.control("revoke", alice);
  assert.deepEqual((await f.control("connections", secondSession)).connections.map((c) => c.id), [second.id]);
});

test("DMP identity change disconnects and fails pending requests", async (t) => {
  const f = await fixture(t);
  const c = await f.paired();
  const result = f.request(c); await c.next("request");
  c.send({ type: "identity-changed" }); assert.match((await result).error, /account changed/);
  assert.equal((await f.control("connections")).connections.length, 0);
});

test("off-origin paths and credential headers are rejected before dispatch", async (t) => {
  const f = await fixture(t); const c = await f.paired();
  for (const request of [{ path: "https://evil.test" }, { path: "//evil.test/api" }, { path: "/\\evil.test" }, { path: "/api", headers: { Cookie: "secret" } }, { path: "/api", method: "TRACE" }]) {
    assert.equal((await f.control("request", alice, { connectionId: c.id, request })).status, 400);
  }
  assert.equal(c.messages.length, 0);
});

test("broker disconnect fails jobs without replaying to a spare tab", async (t) => {
  const f = await fixture(t); const c = await f.paired(); const spare = await f.paired();
  const result = f.request(c); await c.next("request"); c.ws.close();
  assert.match((await result).error, /not retried/);
  assert.equal(spare.messages.length, 0);
});

test("managed sites need a current one-use pairing token and keep their definition binding", async t => {
  const f = await fixture(t, { allowedOrigins: [], managedOrigins: true, authorize: async binding => binding.relayId === "warehouse" && binding.relayRevision === 3 });
  const site = "https://warehouse.test";
  const token = await f.control("pair", alice, { origin: site, pathname: "/ops", relayId: "warehouse", relayRevision: 3, identity, subjectPath: "user.id" });
  assert.equal(token.status, 200);
  const client = await f.connect(token.token, site); const paired = await client.next("paired");
  client.send({ type: "identity", subject: "warehouse-alice" }); await client.next("ready");
  const connection = (await f.control("connections")).connections[0];
  assert.equal(connection.id, paired.connectionId); assert.equal(connection.relayId, "warehouse"); assert.equal(connection.relayRevision, 3); assert.equal(connection.pathname, "/ops");
  const stale = await f.control("pair", alice, { origin: site, pathname: "/ops", relayId: "warehouse", relayRevision: 2, identity, subjectPath: "user.id" });
  const refused = await f.connect(stale.token, site); assert.equal((await once(refused.ws, "close"))[0], 1008);
});

test("queued work rechecks policy after an admin revision change and is never sent", async t => {
  let allowed = true, checks = 0;
  const f = await fixture(t, { maxConcurrent: 1, authorize: async () => { checks++; return allowed; } });
  const client = await f.paired();
  const first = f.request(client, "/first"); const job = await client.next("request");
  const queued = f.request(client, "/must-not-run");
  await f.control("connections"); allowed = false;
  f.respond(client, job, "first finished");
  assert.equal((await first).body, "first finished");
  assert.match((await queued).error, /configuration or account changed/);
  assert.equal(client.messages.some(message => message.type === "request" && message.request.path === "/must-not-run"), false);
  assert.ok(checks >= 3);
});

test("authorization outages block dispatch but leave the connection usable", async t => {
  let outage = false;
  const f = await fixture(t, { authorize: async () => { if (outage) throw new Error("offline"); return true; } });
  const client = await f.paired(); outage = true;
  assert.match((await f.request(client)).error, /authorization is unavailable/);
  assert.equal(client.messages.some(message => message.type === "request"), false);
  outage = false;
  const later = f.request(client);
  f.respond(client, await client.next("request"));
  assert.equal((await later).body, "done");
});

test("revoking a queued MCP requester cancels only its job, preserving the browser connection", async t => {
  const requester = { userId: alice.userId, sessionId: "mcp-device" }; let active = true;
  const f = await fixture(t, { maxConcurrent: 1, authorize: async binding => !binding.requester || binding.requester.sessionId !== requester.sessionId || active });
  const client = await f.paired(); const first = f.request(client, "/first"); const job = await client.next("request");
  const queued = f.request(client, "/revoked", requester); await f.control("connections"); active = false;
  f.respond(client, job); await first;
  assert.match((await queued).error, /requesting device was signed out/);
  assert.equal(client.messages.some(message => message.type === "request" && message.request.path === "/revoked"), false);
  assert.equal((await f.control("connections")).connections.length, 1);
  const later = f.request(client, "/later"); const next = await client.next("request"); f.respond(client, next); assert.equal((await later).body, "done");
});

test("managed-origin mode without an authorization provider refuses pairing", async t => {
  const f = await fixture(t, { managedOrigins: true });
  const client = await f.connect(await f.token());
  assert.equal((await once(client.ws, "close"))[0], 1008);
  assert.equal((await f.control("connections")).connections.length, 0);
});

test("COOP challenge/verifier pairing connects automatically when waiting before or after approval", async t => {
  const site = "https://wms.test";
  const f = await fixture(t, { allowedOrigins: [], managedOrigins: true, authorize: async binding => binding.relayId === "wms" && binding.relayRevision === 1 });
  const verifier1 = randomBytes(32).toString("base64url");
  const challenge1 = createHash("sha256").update(verifier1).digest("base64url");

  // Case 1: External tab parks via pair-wait after pair page registers await-pair, then admin approves.
  assert.equal((await f.control("await-pair", alice, { origin: site, challenge: challenge1 })).status, 200);
  const ws1 = new WebSocket(`${f.url.replace("http:", "ws:")}/api/api-relay/ws`, { origin: site });
  const msgs1 = [];
  ws1.on("message", raw => msgs1.push(JSON.parse(raw.toString())));
  await once(ws1, "open");
  ws1.send(JSON.stringify({ type: "pair-wait", verifier: verifier1 }));
  // Round trip ensures pair-wait is registered before approval arrives.
  await f.control("connections");
  assert.equal((await f.control("pair", alice, { origin: site, pathname: "/PODWeb/DeliveryPreparation", relayId: "wms", relayRevision: 1, identity, subjectPath: "subject", challenge: challenge1 })).status, 200);
  while (!msgs1.some(m => m.type === "paired")) await new Promise(r => setTimeout(r, 10));
  ws1.send(JSON.stringify({ type: "identity", subject: "wms-alice" }));
  while (!msgs1.some(m => m.type === "ready")) await new Promise(r => setTimeout(r, 10));
  assert.equal((await f.control("connections")).connections.length, 1);

  // Case 2: Admin approves first, then external tab connects with pair-wait.
  const verifier2 = randomBytes(32).toString("base64url");
  const challenge2 = createHash("sha256").update(verifier2).digest("base64url");
  assert.equal((await f.control("pair", alice, { origin: site, pathname: "/PODWeb/DeliveryPreparation", relayId: "wms", relayRevision: 1, identity, subjectPath: "subject", challenge: challenge2 })).status, 200);
  const ws2 = new WebSocket(`${f.url.replace("http:", "ws:")}/api/api-relay/ws`, { origin: site });
  const msgs2 = [];
  ws2.on("message", raw => msgs2.push(JSON.parse(raw.toString())));
  await once(ws2, "open");
  ws2.send(JSON.stringify({ type: "pair-wait", verifier: verifier2 }));
  while (!msgs2.some(m => m.type === "paired")) await new Promise(r => setTimeout(r, 10));
  ws2.send(JSON.stringify({ type: "identity", subject: "wms-alice-2" }));
  while (!msgs2.some(m => m.type === "ready")) await new Promise(r => setTimeout(r, 10));
  assert.equal((await f.control("connections")).connections.length, 2);

  // Wrong verifier is rejected and cannot replay used challenge.
  const wsBad = new WebSocket(`${f.url.replace("http:", "ws:")}/api/api-relay/ws`, { origin: site });
  wsBad.on("error", () => {});
  const badStatus = await new Promise(resolve => wsBad.on("unexpected-response", (_req, res) => { res.resume(); resolve(res.statusCode); wsBad.terminate(); }));
  assert.equal(badStatus, 403);
});

async function wmsClient(f, offers = true, inventoryPair = false) {
  const pair = await f.control("pair", alice, { origin, identity, subjectPath: "user.id", relayId: "wms", relayRevision: 10 });
  const client = await f.connect(pair.token);
  const result = await client.next("paired");
  assert.equal(result.offers, true);
  client.send({ type: "identity", subject: "test", offers, inventoryPair });
  await client.next("ready");
  return { ...client, id: result.connectionId, subject: "test" };
}

test("an expired sleeping-tab offer cannot dispatch a stale request on wake", async t => {
  const f = await fixture(t, { queueMs: 150 });
  const c = await wmsClient(f);
  const first = f.request(c);
  const offer = await c.next("offer");
  assert.equal(offer.request, undefined);
  assert.match((await first).error, /without being sent/);
  c.send({ type: "accept", requestId: offer.requestId, at: Date.now() });
  const second = f.request(c, "/next");
  const next = await c.next("offer");
  c.send({ type: "accept", requestId: next.requestId, at: Date.now() });
  const job = await c.next("request");
  assert.equal(job.request.path, "/next");
  f.respond(c, job);
  assert.equal((await second).body, "done");
});

test("WMS serializes each tab and limits the broker to two active warehouse jobs", async t => {
  const f = await fixture(t);
  const [a,b,c] = await Promise.all([wmsClient(f,false),wmsClient(f,false),wmsClient(f,false)]);
  const first = f.request(a), second = f.request(b);
  const one = await a.next("request"), two = await b.next("request");
  const third = f.request(c), fourth = f.request(a, "/later");
  await new Promise(r => setTimeout(r, 60));
  assert.equal(c.messages.length + a.messages.length, 0);
  f.respond(b,two);
  const three = await c.next("request");
  assert.equal(a.messages.length, 0);
  f.respond(a,one);
  const four = await a.next("request");
  f.respond(c,three); f.respond(a,four);
  for (const result of await Promise.all([first,second,third,fourth])) assert.equal(result.ok, true);
});

test("temporary Temco authorization failure retries before one dispatch", async t => {
  let transient = false;
  const f = await fixture(t, { authorize: async () => {
    if (transient) { transient = false; throw new Error("outage"); }
    return true;
  } });
  const c = await wmsClient(f,false);
  transient = true;
  const result = f.request(c);
  f.respond(c, await c.next("request"));
  assert.equal((await result).ok, true);
  assert.equal(c.messages.length, 0);
});

test("freezing parks unsent work and requires a fresh account check on the same logical connection", async t => {
  const f = await fixture(t, {managedOrigins:true, allowedOrigins:[], authorize: async () => true});
  const c = await wmsClient(f);
  const sent = f.request(c, "/in-flight");
  const offer = await c.next("offer");
  c.send({type:"accept",requestId:offer.requestId,at:Date.now()});
  await c.next("request");
  const verifier = randomBytes(32).toString("base64url");
  c.send({type:"sleep",verifier});
  await once(c.ws,"close");
  assert.match((await sent).error,/went to sleep/);
  assert.equal((await f.control("connections")).connections[0].sleeping,true);
  const unsent = f.request(c,"/parked");
  const resume = {type:"resume",connectionId:c.id,verifier};
  const next = await f.connect(null,origin,resume);
  const paired = await next.next("paired");
  assert.equal(paired.connectionId,c.id);
  assert.equal(paired.resumed,true);
  assert.equal(next.messages.length,0);
  next.send({type:"identity",subject:c.subject,offers:true});
  await next.next("ready");
  const held = await next.next("offer");
  next.send({type:"accept",requestId:held.requestId,at:Date.now()});
  const job = await next.next("request");
  assert.equal(job.request.path,"/parked");
  f.respond({...next,subject:c.subject},job);
  assert.equal((await unsent).ok,true);
  assert.equal((await f.control("connections")).connections[0].sleeping,false);
});

test("a parked relay refuses the wrong secret, a different identity and replay", async t => {
  const f = await fixture(t);
  const c = await wmsClient(f);
  const verifier = randomBytes(32).toString("base64url");
  c.send({type:"sleep",verifier});
  await once(c.ws,"close");
  const resume = {type:"resume",connectionId:c.id,verifier};
  const bad = await f.connect(null,origin,{...resume,verifier:"z".repeat(43)});
  await once(bad.ws,"close");
  const next = await f.connect(null,origin,resume);
  await next.next("paired");
  const replay = await f.connect(null,origin,resume);
  await once(replay.ws,"close");
  next.send({type:"identity",subject:"different"});
  await once(next.ws,"close");
  assert.equal((await f.control("connections")).connections.length,0);
});

test("one report overlaps receiving, with other WMS jobs held until both finish", async t => {
  const f = await fixture(t), c = await wmsClient(f, false, true);
  const report = f.control("request", alice, { connectionId: c.id, request: {
    method: "POST", path: "/PODWeb/CustomReports/CustomReportRun", responseType: "base64",
    body: "filterSysID=5296&poCustomReportUid=16",
  } });
  const one = await c.next("request");
  const details = f.request(c, "/PODWeb/Receiving/GetReceivingDetails?status=Today");
  const two = await c.next("request");
  const unrelated = f.request(c, "/unrelated");
  f.respond(c, two);
  assert.equal((await details).ok, true);
  const next = f.request(c, "/PODWeb/Receiving/ShowReceivingDetailLpn?shipmentImportUid=11");
  const three = await c.next("request");
  assert.match(three.request.path, /ShowReceiving/);
  f.respond(c, one);
  assert.equal((await report).ok, true);
  f.respond(c, three);
  f.respond(c, await c.next("request"));
  assert.ok((await unrelated).ok && (await next).ok);
});

test("copy broker rejects other sites, other reports and WMS writes before dispatch", async t => {
  const f = await fixture(t, { inventoryOnly: true, managedOrigins: true, authorize: async () => true });
  const wms = "https://temco.podirect.descartes.com";
  const spec = { origin: wms, relayId: "wms", identity: { path: "/PODWeb/", method: "GET" }, subjectPath: "subject" };
  assert.equal((await f.control("pair", alice, { ...spec, origin })).status, 403);
  const client = await f.connect((await f.control("pair", alice, spec)).token, wms);
  const { connectionId } = await client.next("paired");
  client.send({ type: "identity", subject: "test" });
  await client.next("ready");
  for (const request of [
    { path: "/PODWeb/OrderInquiry/GetOrders" },
    { method: "POST", path: "/PODWeb/ReverseLabeling/MatchReturnInventory" },
    { method: "POST", path: "/PODWeb/CustomReports/CustomReportRun", body: "poCustomReportUid=2&filterSysID=5296", responseType: "base64" },
  ]) assert.equal((await f.control("request", alice, { connectionId, request })).status, 403);
  assert.equal(client.messages.length, 0);
});

test("dev copy binds DMP to its exact site, identity and approved read paths only", async t => {
  const f = await fixture(t, { inventoryOnly:true, managedOrigins:true, authorize:async()=>true });
  const spec = { relayId:"dmp", origin:"https://dmp.extapps.homedepot.com", subjectPath:"subject",
    identity:{method:"GET",path:"/identity/me"} };
  for (const override of [{origin}, {relayId:"wms"}, {identity:{method:"GET",path:"/anything"}}, {subjectPath:"user.id"}]) {
    assert.equal((await f.control("pair",alice,{...spec,...override})).status,403);
  }
  const c = await f.connect((await f.control("pair",alice,spec)).token,spec.origin);
  const {connectionId} = await c.next("paired");
  c.send({type:"identity",subject:"test"});
  await c.next("ready");
  const base = "/api/dashboard/v1/driversDeliveries?";
  for (const request of [
    {path:"/PODWeb/Receiving/GetReceivingDetails"},
    {path:base+"DeliveryID=123",method:"POST"}, {path:"/identity/me?account=x"},
    {path:base+"DeliveryID=123&MSNumber=ABC"}, {path:base+"DeliveryID=0"},
    {path:base+"DeliveryDate=12%2F17%2F2026&LocationNumber=1111"},
    {path:base+"OrderNumber=ABC%26other%3D1"}, {path:base+"OrderNumber=A",headers:{"X-Other":"x"}},
  ]) assert.equal((await f.control("request",alice,{connectionId,request})).status,403);
  assert.equal(c.messages.length,0);
  for (const path of ["/identity/me",base+"OrderNumber=H100-1",base+"MSNumber=A009",base+"DeliveryID=1",
    base+"DeliveryDate=12%2F17%2F2026&LocationNumber=5288"]) {
    const promise=f.request({id:connectionId},path);
    const job=await c.next("request");
    f.respond({...c,subject:"test"},job,'{"subject":"test"}');
    assert.equal((await promise).ok,true);
  }
});

test("only DMP results carry bounded Retry-After milliseconds", async (t) => {
  const f = await fixture(t);
  const c = await f.connect(await f.token(alice, "dmp"));
  c.id = (await c.next("paired")).connectionId;
  c.subject = "alice";
  c.send({ type: "identity", subject: c.subject });
  await c.next("ready");
  const other = await f.paired();
  for (const [client, delay, expected] of [[c, 13500, 13500], [c, -1, undefined], [c, 1e9, 86400000], [other, 3000, undefined]]) {
    const pending = f.request(client);
    f.respond(client, await client.next("request"), "", { status: 429, retryAfter: delay });
    assert.equal((await pending).retryAfter, expected);
  }
});

test("Copy STH permits only the signed-in site, Shakopee schedule, order and detail GETs", async t => {
  const f = await fixture(t, { inventoryOnly: true, managedOrigins: true, authorize: async () => true });
  const spec = {
    relayId: "dmp-sth", origin: "https://delivery-management.homedepot.com", subjectPath: "ldapId",
    identity: { method: "GET", path: "/api/dmp/user/v2" },
  };
  for (const override of [{ origin }, { subjectPath: "subject" }, { identity: { method: "GET", path: "/identity/me" } }])
    assert.equal((await f.control("pair", alice, { ...spec, ...override })).status, 403);
  const c = await f.connect((await f.control("pair", alice, spec)).token, spec.origin);
  const { connectionId } = await c.next("paired");
  c.send({ type: "identity", subject: "test" });
  await c.next("ready");
  const base = "/api/dmp/v3/dmp/deliveryInfo?searchType=";
  const params = "&pageNumber=1&pageSize=100&latestReservationsOnly=true";
  const schedule = base + "scheduledDeliveryDate&searchTerm=2026-12-21" + params + "&deliveryLocation=5288&deliveryType=SHIP_TO_HOME";
  const order = base + "customerOrderNumber&searchTerm=WN123" + params + "&deliveryType=SHIP_TO_HOME";
  const detail = "/api/dmp/v1/dmp/deliveryDetails?workOrderNumber=WN123-12345678&customerOrderNumber=WN123&reservationId=41d09f34-3ac7-44eb-9270-e1da4d0e98a9";
  for (const request of [
    { path: schedule.replace("5288", "5257") }, { path: order + "&searchTerm=another" },
    { path: detail + "&other=x" }, { path: order, method: "POST" }, { path: "/identity/me" },
    { path: schedule, headers: { "X-Test": "bad" } }, { path: order.replace("SHIP_TO_HOME", "OTHER") },
  ]) assert.equal((await f.control("request", alice, { connectionId, request })).status, 403);
  const mars = { path: "/api/mars/ApplianceReturnRequests/v1/returnRequests/download?deliveryAgentNbr=5288",
    responseType: "base64", maxResponseBytes: 4194304 };
  for (const change of [{path: mars.path.replace("5288","5257")},{method:"POST"},{responseType:"text"},
    {headers:{"X-Other":"1"}},{path:mars.path+"&extra=x"}]) {
    assert.equal((await f.control("request", alice, {connectionId, request:{...mars,...change}})).status,403);
  }
  const binary = f.control("request",alice,{connectionId,request:mars});
  f.respond({...c,subject:"test"},await c.next("request"),"UEs=",{bodyEncoding:"base64"});
  assert.equal((await binary).body,"UEs=");
  for (const path of [spec.identity.path, schedule, order, detail]) {
    const result = f.request({ id: connectionId }, path);
    f.respond({ ...c, subject: "test" }, await c.next("request"), '{"ldapId":"test"}');
    assert.equal((await result).ok, true);
  }
});

test("debug approval belongs to the paired administrator and never dispatches requests", async t => {
  const checks = [];
  let allowed = true;
  const f = await fixture(t, { authorize: async binding => {
    if (!binding.debug) return true;
    checks.push(binding);
    return allowed;
  } });
  const ordinary = await f.paired();
  ordinary.send({ type: "debug-start", debugAdmin: true });
  assert.equal((await ordinary.next("debug-result")).ok, false);
  assert.equal(checks.length, 0);
  const pair = await f.control("pair", alice, { origin, identity, subjectPath: "user.id", debugAdmin: true });
  const tab = await f.connect(pair.token);
  await tab.next("paired");
  tab.send({ type: "identity", subject: "test" });
  assert.equal((await tab.next("ready")).debugAdmin, true);
  const save = { type: "debug-save", title: "Example", owner: bob, events: [{}] };
  tab.send(save);
  assert.equal((await tab.next("debug-result")).ok, false);
  tab.send({ type: "debug-start" });
  assert.equal((await tab.next("debug-result")).ok, true);
  allowed = false;
  tab.send(save);
  assert.equal((await tab.next("debug-result")).ok, false);
  allowed = true;
  tab.send(save);
  assert.equal((await tab.next("debug-result")).ok, true);
  assert.equal(checks[1].debug.id, checks[2].debug.id);
  assert.deepEqual(checks[2].owner, alice);
  tab.send(save);
  assert.equal((await tab.next("debug-result")).ok, false);
  assert.equal(tab.messages.length, 0);
});

test("Paycom rechecks local import access separately from admin debugging and refuses remote requests", async t => {
  const paycom = "https://www.paycomonline.net";
  const binding = { origin: paycom, pathname: "/v4/cl/web.php/", relayId: "paycom", relayRevision: 1, paycomImport: true, debugAdmin: true };
  let allowed = true;
  const f = await fixture(t, { managedOrigins: true, authorize: async () => allowed });
  for (const change of [{paycomImport:false}, {origin}, {pathname:"/v4/cl/web.php-fake"}, {identity}, {relayId:"other"}])
    assert.equal((await f.control("pair", alice, { ...binding, ...change })).status, 403);
  const manager = await f.control("pair", alice, { ...binding, debugAdmin: false });
  assert.equal(manager.status, 200);
  const local = await f.connect(manager.token, paycom);
  const paired = await local.next("paired");
  assert.deepEqual(await local.next("ready"), { type:"ready", paycomImport:true, debugAdmin:false });
  assert.equal((await f.request({id:paired.connectionId})).status, 403);
  local.send({ type:"debug-start" });
  assert.equal((await local.next("debug-result")).ok, false);
  for (const ok of [true, false]) {
    allowed = ok;
    local.send({type:"points-check", id:1});
    assert.equal((await local.next("points-access")).ok, ok);
  }
  allowed = true;
  const pair = await f.control("pair", alice, binding);
  assert.equal(pair.status, 200);
  const client = await f.connect(pair.token, paycom);
  const connected = await client.next("paired");
  assert.equal(connected.recordingOnly, true);
  assert.equal(connected.identity, undefined);
  assert.equal((await client.next("ready")).debugAdmin, true);
  assert.equal((await f.request({id:connected.connectionId})).status, 403);
  for (const ok of [true, false]) {
    allowed = ok;
    client.send({type:"points-check", id:3});
    assert.deepEqual(await client.next("points-access"), {type:"points-access", id:3, ok});
  }
  allowed = true;
  client.send({type:"debug-start"});
  assert.equal((await client.next("debug-result")).ok, true);
  client.send({type:"debug-save",title:"Attendance and absences",events:[{}]});
  assert.equal((await client.next("debug-result")).ok, true);
});
