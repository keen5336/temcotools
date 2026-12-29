import { createServer } from "node:http";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";
import { WebSocketServer, WebSocket } from "ws";
import { stagingRead, inventoryRead, inventoryPair, LEASE_MS, MAX_BINARY_RESPONSE_BYTES, MAX_CONCURRENT, MAX_QUEUE, MAX_RESPONSE_BYTES, subjectFromBody, validateRequest } from "./protocol.mjs";

// Independent of app configuration and any programs restored in the dev snapshot.
function copyLookup(connection, request) {
  if (connection.relayId === "wms") return Boolean(inventoryRead(request)) || stagingRead(request);
  if (connection.relayId === "dmp-sth" && request.method === "GET" && request.responseType === "base64" &&
      !Object.keys(request.headers).length && request.maxResponseBytes === 4 * 1024 * 1024 &&
      request.path === "/api/mars/ApplianceReturnRequests/v1/returnRequests/download?deliveryAgentNbr=5288") return true;
  if (request.method !== "GET" || request.responseType || Object.keys(request.headers).length) return false;
  if (connection.relayId === "dmp-sth") {
    if (request.path === "/api/dmp/user/v2") return true;
    const [path, query, ...extra] = request.path.split("?");
    if (extra.length || !query) return false;
    const q = new URLSearchParams(query);
    const code = key => /^[A-Za-z0-9_-]{1,100}$/.test(q.get(key) || "");
    if (path === "/api/dmp/v1/dmp/deliveryDetails") {
      return q.size === 3 && code("workOrderNumber") && code("customerOrderNumber") &&
        /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(q.get("reservationId") || "");
    }
    if (path !== "/api/dmp/v3/dmp/deliveryInfo" || q.get("deliveryType") !== "SHIP_TO_HOME" ||
        q.get("latestReservationsOnly") !== "true" || q.get("pageSize") !== "100" ||
        !/^[1-9]\d{0,6}$/.test(q.get("pageNumber") || "")) return false;
    if (q.get("searchType") === "customerOrderNumber") return q.size === 6 && code("searchTerm");
    return q.size === 7 && q.get("searchType") === "scheduledDeliveryDate" && q.get("deliveryLocation") === "5288" &&
      /^20\d\d-\d\d-\d\d$/.test(q.get("searchTerm") || "");
  }
  if (connection.relayId !== "dmp") return false;
  if (request.path === "/identity/me") return true;
  const prefix = "/api/dashboard/v1/driversDeliveries?";
  if (!request.path.startsWith(prefix)) return false;
  const q = new URLSearchParams(request.path.slice(prefix.length));
  if (q.size === 2) {
    return q.get("LocationNumber") === "5288" && /^\d{2}\/\d{2}\/\d{4}$/.test(q.get("DeliveryDate") || "");
  }
  if (q.size !== 1) return false;
  if (q.has("DeliveryID")) return /^(?=\d*[1-9])\d{1,32}$/.test(q.get("DeliveryID"));
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(q.get("OrderNumber") || q.get("MSNumber") || "");
}

export function controlKey(secret) {
  if (!secret || secret.length < 32) throw new Error("API relay requires a SESSION_SECRET of at least 32 characters.");
  return createHash("sha256").update(`temco-api-relay-control-v1:${secret}`).digest("hex");
}
const digest = (token) => createHash("sha256").update(token).digest("hex");
const challengeDigest = (verifier) => createHash("sha256").update(verifier).digest("base64url");
const validChallenge = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
const send = (ws, message) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message)); };
const fault = (message, status = 400) => Object.assign(new Error(message), { status });

export function createApiRelayServer({ secret, allowedOrigins = [], managedOrigins = false, inventoryOnly = false, authorize, heartbeatMs = 10000, leaseMs = LEASE_MS, pairMs = 90000, maxConcurrent = MAX_CONCURRENT, maxQueue = MAX_QUEUE, queueMs = 60000 }) {
  const key = controlKey(secret);
  const tokens = new Map();
  const pendingChallenges = new Map();
  const connections = new Map();
  const leases = new Map();
  const clearChallenge = (challenge, reason = "Pairing ended") => {
    const p = pendingChallenges.get(challenge);
    if (!p) return;
    pendingChallenges.delete(challenge);
    if (p.ws && p.ws.readyState < WebSocket.CLOSING) p.ws.close(1008, reason);
  };
  // Support both escaped text responses and explicit base64 binary downloads (up to MAX_BINARY_RESPONSE_BYTES).
  const wss = new WebSocketServer({ noServer: true, maxPayload: Math.max(MAX_RESPONSE_BYTES * 6, Math.ceil((MAX_BINARY_RESPONSE_BYTES * 4) / 3)) + 262144, perMessageDeflate: false });
  const leaseKey = ({ userId, sessionId }) => JSON.stringify([userId, sessionId]);
  const live = (owner) => (leases.get(leaseKey(owner)) || 0) > Date.now();
  const authorized = async (binding, debug) => {
    if (debug && (!binding.debugAdmin || !authorize)) return false;
    if (typeof authorize !== "function") return !managedOrigins;
    try { return await authorize({ ...(debug ? { debug } : {}), owner: binding.owner, relayId: binding.relayId, relayRevision: binding.relayRevision, origin: binding.origin, pathname: binding.pathname, ...(binding.requester ? { requester: binding.requester } : {}) }) === true; }
    catch { return null; }
  };
  const json = (res, status, body) => { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(body)); };
  const renew = (owner) => {
    const id = leaseKey(owner);
    const previous = leases.get(id);
    if (previous !== undefined && previous <= Date.now()) {
      for (const [hash, t] of tokens) if (leaseKey(t.owner) === id) tokens.delete(hash);
      for (const [challenge, p] of pendingChallenges) if (leaseKey(p.owner) === id) clearChallenge(challenge, "Temco session lease expired.");
      for (const c of connections.values()) if (leaseKey(c.owner) === id) disconnect(c, "Temco session lease expired. Pair again.");
    }
    leases.set(id, Date.now() + leaseMs);
  };
  const owned = (owner, id) => {
    const c = connections.get(id);
    if (!c || c.owner.userId !== owner.userId || !live(c.owner)) throw fault("API connection is unavailable.", 404);
    return c;
  };
  // One WMS job per tab except a report + ASN pair, two across all tabs. Sleeping
  // tabs awaiting an acknowledgement do not take up a warehouse slot.
  const wmsSlots = new Set();
  const releaseSlot = (job) => {
    if (!wmsSlots.delete(job)) return;
    queueMicrotask(() => {
      for (const connection of connections.values()) if (connection.relayId === "wms") dispatch(connection);
    });
  };
  const complete = (c, id, result) => {
    const job = c.pending.get(id);
    if (!job) return;
    clearTimeout(job.timer);
    c.pending.delete(id);
    releaseSlot(job);
    job.resolve(result);
    if (c.relayId !== "wms" || !job.started) dispatch(c);
  };
  const disconnect = (c, message = "API relay disconnected. Changes were not retried. Check unconfirmed changes before repeating an operation.") => {
    connections.delete(c.id);
    clearTimeout(c.identityTimer);
    clearTimeout(c.authTimer);
    // Remove all jobs before resolving; none can be dispatched during teardown.
    const jobs = [...c.pending.values()];
    c.pending.clear();
    for (const job of jobs) { releaseSlot(job); clearTimeout(job.timer); job.resolve({ ok: false, error: message }); }
    c.ws.close(1000, "Relay ended");
  };
  const dispatch = async (c) => {
    if (c.dispatching) { c.again = true; return; }
    if (c.sleepHash || !connections.has(c.id) || !c.ready || !live(c.owner) || c.ws.readyState !== WebSocket.OPEN) return;
    c.dispatching = true;
    try { for (const [requestId, job] of c.pending) {
      if (job.started || job.offered || c.authTimer) continue;
      const busy = [...c.pending.values()].filter(j => j.started || j.offered);
      if (c.relayId === "wms" && busy.length) {
        if (!c.inventoryPair || busy.length > 1) break;
        if (!inventoryPair(busy[0].request, job.request)) continue;
      } else if (busy.length >= maxConcurrent) break;
      // Browser network pongs can continue while JS is suspended. First ask the
      // executor to acknowledge an empty offer. A late ack cannot revive expired work.
      if (c.relayId === "wms" && wmsSlots.size >= 2) { job.ack = undefined; return; }
      if (c.offers && !job.ack) {
        job.offered = true;
        send(c.ws, { type: "offer", requestId });
        continue;
      }
      if (c.relayId === "wms") wmsSlots.add(job);
      const transport = c.ws;
      const ownerAllowed = await authorized(c);
      const deviceAllowed = ownerAllowed && job.owner ? await authorized({ ...c, requester: job.owner }) : true;
      if (transport !== c.ws || c.sleepHash || !c.ready || !connections.has(c.id) || !live(c.owner) || c.ws.readyState !== WebSocket.OPEN) {
        releaseSlot(job);
        return;
      }
      if (ownerAllowed === false) { disconnect(c, "Relay configuration or account changed. Unsent queued work was cancelled; check already-sent changes before repeating them."); return; }
      if (!c.pending.has(requestId)) continue;
      if (ownerAllowed === null || deviceAllowed === null) {
        // Keep work unsent and retry the checks, never the operation itself.
        releaseSlot(job);
        if (job.authAttempts++ < 2) {
          c.authTimer = setTimeout(() => { c.authTimer = undefined; dispatch(c); }, 300 * job.authAttempts);
          return;
        }
        complete(c, requestId, { ok: false, error: "Temco authorization is unavailable. The request was not sent." });
        continue;
      }
      if (!deviceAllowed) { complete(c, requestId, { ok: false, error: "The requesting device was signed out. Queued work was cancelled without sending." }); continue; }
      job.started = true;
      clearTimeout(job.timer);
      job.timer = setTimeout(() => {
        // A timed-out fetch may already have changed upstream state; never replay it.
        send(c.ws, { type: "cancel", requestId });
        complete(c, requestId, { ok: false, error: "API request timed out. Check any unconfirmed changes before repeating them." });
      }, job.request.timeoutMs + 1000);
      send(c.ws, { type: "request", requestId, request: job.request, acceptedAt: job.ack });
    } } finally {
      c.dispatching = false;
      if (c.again) { c.again = false; dispatch(c); }
    }
  };
  const read = async (req) => {
    let bytes = 0;
    const parts = [];
    for await (const part of req) {
      bytes += part.length;
      if (bytes > 200000) throw fault("Control request is too large.", 413);
      parts.push(part);
    }
    try { return JSON.parse(Buffer.concat(parts).toString()); } catch { throw fault("Invalid control request."); }
  };
  const server = createServer(async (req, res) => {
    if (req.url === "/health" && req.method === "GET") { json(res, 200, { ok: true }); return; }
    if (req.url !== "/control" || req.method !== "POST") { json(res, 404, { error: "Not found." }); return; }
    const supplied = req.headers["x-api-relay-key"];
    const suppliedBytes = Buffer.from(typeof supplied === "string" ? supplied : "");
    const keyBytes = Buffer.from(key);
    if (suppliedBytes.length !== keyBytes.length || !timingSafeEqual(suppliedBytes, keyBytes)) { json(res, 401, { error: "Unauthorized." }); return; }
    try {
      const { action, owner, ...data } = await read(req);
      if (!owner || typeof owner.userId !== "string" || !owner.userId || typeof owner.sessionId !== "string" || !owner.sessionId) throw fault("Authenticated owner is required.", 401);
      if (action === "revoke") {
        leases.delete(leaseKey(owner));
        for (const [hash, t] of tokens) if (leaseKey(t.owner) === leaseKey(owner)) tokens.delete(hash);
        for (const [challenge, p] of pendingChallenges) if (leaseKey(p.owner) === leaseKey(owner)) clearChallenge(challenge, "Temco session ended.");
        for (const c of connections.values()) if (leaseKey(c.owner) === leaseKey(owner)) disconnect(c, "Temco session ended. Pair again after signing in.");
        json(res, 200, { ok: true }); return;
      }
      renew(owner);
      if (action === "lease") { json(res, 200, { ok: true }); return; }
      if (action === "await-pair") {
        let validOrigin = false;
        try { const url = new URL(data.origin); validOrigin = url.origin === data.origin && (url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))); } catch { /* Refuse malformed origins. */ }
        if (!validOrigin || (!managedOrigins && !allowedOrigins.includes(data.origin))) throw fault("This relay origin is not configured.");
        if (!validChallenge(data.challenge)) throw fault("Invalid pairing challenge.");
        const existing = pendingChallenges.get(data.challenge);
        if (existing) {
          if (existing.owner.userId !== owner.userId || existing.origin !== data.origin) throw fault("Invalid pairing challenge.");
          existing.owner = owner;
          existing.expires = Date.now() + pairMs;
          json(res, 200, { ok: true, expiresIn: pairMs / 1000 }); return;
        }
        if ([...pendingChallenges.values()].filter((p) => p.owner.userId === owner.userId && p.expires > Date.now()).length >= 8 || pendingChallenges.size >= 1024) throw fault("Too many pending API pairings.", 429);
        pendingChallenges.set(data.challenge, { owner, origin: data.origin, expires: Date.now() + pairMs, ws: undefined, promote: undefined });
        json(res, 200, { ok: true, expiresIn: pairMs / 1000 }); return;
      }
      if (action === "pair") {
        if (inventoryOnly) {
          const wms = data.relayId === "wms" && data.origin === "https://temco.podirect.descartes.com" && data.identity?.path === "/PODWeb/";
          const dmp = data.relayId === "dmp" && data.origin === "https://dmp.extapps.homedepot.com" && data.identity?.path === "/identity/me";
          const sth = data.relayId === "dmp-sth" && data.origin === "https://delivery-management.homedepot.com" && data.identity?.path === "/api/dmp/user/v2";
          if ((!wms && !dmp && !sth) || data.identity.method !== "GET" || data.subjectPath !== (sth ? "ldapId" : "subject") ||
              Object.keys(data.identity.headers ?? {}).length) throw fault("This site is unavailable in Copy mode.", 403);
        }
        let validOrigin = false;
        try { const url = new URL(data.origin); validOrigin = url.origin === data.origin && (url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))); } catch { /* Refuse malformed origins. */ }
        if (!validOrigin || (!managedOrigins && !allowedOrigins.includes(data.origin))) throw fault("This relay origin is not configured.");
        const recording = data.relayId === "paycom";
        if (recording || data.origin === "https://www.paycomonline.net") {
          if (!recording || !authorize || data.paycomImport !== true || data.identity || data.subjectPath ||
              data.origin !== "https://www.paycomonline.net" || !/^\/v4\/cl\/(?:web\.php(?:\/|$)|ta-schrpt-exception(?:proc)?\.php$)/.test(data.pathname))
            throw fault("Paycom requires an authorized local import connection.", 403);
        }
        const identity = recording ? null : validateRequest(data.identity);
        if (!recording && (identity.method !== "GET" || typeof data.subjectPath !== "string" || !/^[a-zA-Z0-9_.-]{1,200}$/.test(data.subjectPath))) throw fault("Configure the API identity endpoint.");
        const challenge = data.challenge === undefined ? undefined : validChallenge(data.challenge) ? data.challenge : null;
        if (challenge === null) throw fault("Invalid pairing challenge.");
        if ([...tokens.values()].filter((t) => t.owner.userId === owner.userId).length >= 8 || [...connections.values()].filter((c) => c.owner.userId === owner.userId).length >= 8 || tokens.size >= 1024) throw fault("Too many API pairings. Disconnect an existing tab first.", 429);
        const token = randomBytes(32).toString("base64url");
        const hash = digest(token);
        tokens.set(hash, { debugAdmin: data.debugAdmin === true, owner, origin: data.origin, pathname: data.pathname || "/", relayId: data.relayId, relayRevision: data.relayRevision, identity, subjectPath: data.subjectPath, ...(challenge ? { challenge } : {}), expires: Date.now() + pairMs });
        if (challenge) {
          const pending = pendingChallenges.get(challenge);
          if (pending?.promote && pending.origin === data.origin && pending.expires > Date.now()) {
            void pending.promote(hash);
          }
        }
        json(res, 200, { token, expiresIn: pairMs / 1000 }); return;
      }
      if (action === "connections") {
        json(res, 200, { connections: [...connections.values()].filter((c) => c.owner.userId === owner.userId && live(c.owner)).sort((a,b) => Number(Boolean(a.sleepHash)) - Number(Boolean(b.sleepHash))).map((c) => ({ id: c.id, creatingSessionId: c.owner.sessionId, origin: c.origin, pathname: c.pathname, relayId: c.relayId, relayRevision: c.relayRevision, ready: c.ready, sleeping: Boolean(c.sleepHash), dmpUser: c.subject || null, pending: c.pending.size, connectedAt: c.connectedAt })) }); return;
      }
      const c = owned(owner, data.connectionId);
      if (action === "disconnect") { disconnect(c); json(res, 200, { ok: true }); return; }
      if (action !== "request") throw fault("Unknown API relay action.");
      if (c.relayId === "paycom") throw fault("Remote Paycom requests are disabled.", 403);
      if (!c.ready) throw fault("API identity is still being checked.", 409);
      if (c.pending.size >= maxQueue) throw fault("API request queue is full.", 429);
      const request = validateRequest(data.request);
      if (inventoryOnly && !copyLookup(c, request)) throw fault("Only approved reads are available in Copy mode.", 403);
      const requestId = randomUUID();
      const result = await new Promise((resolve) => {
        c.pending.set(requestId, { owner, request, resolve, started: false, authAttempts: 0, timer: setTimeout(() => complete(c, requestId, { ok: false, error: "API request expired without being sent. Bring the relay tab to the foreground and try again." }), queueMs) });
        dispatch(c);
        res.on("close", () => {
          if (res.writableEnded || !c.pending.has(requestId)) return;
          send(c.ws, { type: "cancel", requestId });
          complete(c, requestId, { ok: false, error: "Caller disconnected." });
        });
      });
      if (!res.destroyed) json(res, 200, { requestId, ...result });
    } catch (error) { if (!res.destroyed) json(res, error.status || 400, { error: error.message || "API relay failed." }); }
  });
  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => {});
    // The external tab has no Temco cookie. Ownership is established by a one-use token in
    // the first frame, never in a URL, browser storage, or Origin alone.
    const managedOrigin = managedOrigins && (
      [...connections.values()].some(t => t.sleepHash && t.origin === req.headers.origin && t.sleepUntil > Date.now() && live(t.owner)) ||
      [...tokens.values()].some(t => t.origin === req.headers.origin && t.expires > Date.now() && live(t.owner)) ||
      [...pendingChallenges.values()].some(p => p.origin === req.headers.origin && p.expires > Date.now() && live(p.owner))
    );
    if (req.url !== "/api/api-relay/ws" || (!allowedOrigins.includes(req.headers.origin) && !managedOrigin) || wss.clients.size >= 1024) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      let c, pairing = false, waitingChallenge, waitTimer;
      const timer = setTimeout(() => ws.close(1008, "Pairing timed out"), 5000);
      const clearWait = () => {
        if (waitTimer) { clearTimeout(waitTimer); waitTimer = undefined; }
        if (waitingChallenge) {
          const p = pendingChallenges.get(waitingChallenge);
          if (p?.ws === ws) { p.ws = undefined; p.promote = undefined; }
          waitingChallenge = undefined;
        }
      };
      const promote = async (hash) => {
        if (c || pairing) return;
        const t = tokens.get(hash);
        if (!t || t.expires <= Date.now() || !live(t.owner) || t.origin !== req.headers.origin) throw fault("Pairing expired.");
        tokens.delete(hash);
        clearWait();
        if (t.challenge) pendingChallenges.delete(t.challenge);
        pairing = true;
        if (!await authorized(t)) throw fault("Relay configuration changed or authorization is unavailable.");
        if (ws.readyState !== WebSocket.OPEN || !live(t.owner)) return;
        clearTimeout(timer);
        c = { id: randomUUID(), ws, debugAdmin: t.debugAdmin, owner: t.owner, origin: t.origin, pathname: t.pathname, relayId: t.relayId, relayRevision: t.relayRevision, identity: t.identity, subjectPath: t.subjectPath, ready: false, pending: new Map(), lastSeen: Date.now(), connectedAt: new Date().toISOString(), expires: Date.now() + 8 * 60 * 60 * 1000 };
        pairing = false;
        connections.set(c.id, c);
        if (c.relayId === "paycom") {
          c.ready = true;
          send(ws, { type: "paired", connectionId: c.id, recordingOnly: true });
          send(ws, { type: "ready", paycomImport: true, debugAdmin: c.debugAdmin });
          return;
        }
        send(ws, { type: "paired", offers: true, sleep: true, connectionId: c.id, identity: c.identity, subjectPath: c.subjectPath, maxConcurrent, maxResponseBytes: MAX_RESPONSE_BYTES });
        c.identityTimer = setTimeout(() => disconnect(c, "API identity check timed out."), 3 * c.identity.timeoutMs + 5000);
      };
      ws.on("error", () => {});
      ws.on("pong", () => { if (c?.ws === ws) c.lastSeen = Date.now(); });
      ws.on("message", async (raw, binary) => {
        try {
          if (binary) throw fault("JSON messages required.");
          const m = JSON.parse(raw.toString());
          if (!c) {
            if (pairing || waitingChallenge) throw fault("Pairing is already being verified.");
            if (m.type === "resume") {
              const prior = connections.get(m.connectionId);
              if (!prior?.sleepHash || !validChallenge(m.verifier) || prior.sleepHash !== digest(m.verifier) ||
                  prior.origin !== req.headers.origin || !live(prior.owner) || prior.sleepUntil <= Date.now() ||
                  prior.expires <= Date.now()) throw fault("Resume expired.");
              // A freeze hands off only unsent jobs. Consume the in-memory
              // secret once, reauthorize the binding, then recheck the account.
              pairing = true;
              prior.sleepHash = undefined;
              prior.ready = false;
              prior.ws = ws;
              c = prior;
              clearTimeout(timer);
              c.lastSeen = Date.now();
              c.identityTimer = setTimeout(() => disconnect(c, "Resume timed out."), 3 * c.identity.timeoutMs + 20000);
              let allowed = await authorized(c);
              if (allowed === null) allowed = await authorized(c);
              if (!allowed || !connections.has(c.id) || !live(c.owner)) throw fault("Resume denied.");
              pairing = false;
              send(ws, { type: "paired", resumed: true, offers: true, sleep: true, connectionId: c.id, identity: c.identity, subjectPath: c.subjectPath });
              return;
            }
            if (m.type === "pair") {
              if (typeof m.token !== "string" || m.token.length !== 43) throw fault("Pairing required.");
              await promote(digest(m.token));
              return;
            }
            if (m.type === "pair-wait") {
              if (typeof m.verifier !== "string" || !/^[A-Za-z0-9_-]{43,128}$/.test(m.verifier)) throw fault("Pairing required.");
              const challenge = challengeDigest(m.verifier);
              let matchedHash;
              for (const [hash, t] of tokens) {
                if (t.challenge === challenge && t.origin === req.headers.origin && t.expires > Date.now() && live(t.owner)) { matchedHash = hash; break; }
              }
              if (matchedHash) {
                await promote(matchedHash);
                return;
              }
              const pending = pendingChallenges.get(challenge);
              if (!pending || pending.expires <= Date.now() || !live(pending.owner) || pending.origin !== req.headers.origin || pending.ws) throw fault("Pairing expired.");
              clearTimeout(timer);
              waitingChallenge = challenge;
              pending.ws = ws;
              pending.promote = (hash) => promote(hash).catch(() => { if (c) disconnect(c, "Invalid API relay message."); else ws.close(1008, "Invalid pairing"); });
              waitTimer = setTimeout(() => { clearWait(); ws.close(1008, "Pairing timed out"); }, Math.max(1, pending.expires - Date.now()));
              return;
            }
            throw fault("Pairing required.");
          }
          if (c.ws !== ws || c.sleepHash || !connections.has(c.id)) return;
          if (pairing) throw fault("Resume not verified.");
          if (!live(c.owner)) { disconnect(c, "Temco session expired. Pair again."); return; }
          if (m.type === "points-check" && c.relayId === "paycom") {
            if (!c.ready || c.pointsBusy || !Number.isSafeInteger(m.id)) return;
            c.pointsBusy = true;
            try {
              const ok = await authorized(c);
              if (ws === c.ws && connections.has(c.id) && live(c.owner))
                send(ws, { type: "points-access", id: m.id, ok: ok === true });
            } finally { c.pointsBusy = false; }
            return;
          }
          if (m.type === "debug-start" || m.type === "debug-save") {
            // Debug has no dispatch path. Never let a failed save fail the relay.
            const start = m.type === "debug-start";
            const respond = (ok) => send(ws, { type: "debug-result", start, ok });
            if (!c.ready || !c.debugAdmin || c.debugBusy || raw.length > 205000 ||
                (!start && (!c.recordingId || c.debugUntil < Date.now() || !Array.isArray(m.events)))) {
              respond(false); return;
            }
            c.debugBusy = true;
            try {
              const debug = start ? "start" : { id: c.recordingId, title: m.title, events: m.events };
              const ok = await authorized(c, debug);
              if (ws !== c.ws || !connections.has(c.id) || !live(c.owner)) return;
              if (ok) {
                c.recordingId = start ? randomUUID() : undefined;
                c.debugUntil = Date.now() + 15 * 60000;
              }
              respond(ok === true);
            } finally { c.debugBusy = false; }
            return;
          }
          if (m.type === "sleep" && c.ready && c.offers && validChallenge(m.verifier)) {
            c.sleepHash = digest(m.verifier);
            c.sleepUntil = Math.min(c.expires, Date.now() + leaseMs);
            for (const [id, job] of c.pending) {
              if (job.started) complete(c, id, { ok: false, error: "Relay tab went to sleep. Check any unconfirmed changes before repeating them." });
              else { job.offered = false; job.ack = undefined; }
            }
            ws.close(1000, "Suspended");
            return;
          }
          if (m.type === "identity" && !c.ready) {
            if (typeof m.subject !== "string" || !m.subject || m.subject.length > 256) throw fault("API identity is missing.");
            if (c.subject && m.subject !== c.subject) throw fault("External account changed.");
            c.subject = m.subject;
            c.offers = m.offers === true;
            c.inventoryPair = m.inventoryPair === true;
            c.ready = true;
            clearTimeout(c.identityTimer);
            send(ws, { type: "ready", dmpUser: c.subject, ...(c.debugAdmin ? { debugAdmin: true } : {}) }); dispatch(c); return;
          }
          if (m.type === "accept" && c.offers) {
            const job = c.pending.get(m.requestId);
            if (!job?.offered || !Number.isSafeInteger(m.at) || m.at < 1) return;
            job.offered = false;
            job.ack = m.at;
            dispatch(c);
            return;
          }
          if (m.type === "identity-changed") { disconnect(c, "API account changed or signed out. Pair again."); return; }
          if (m.type !== "result") throw fault("Unknown message.");
          const job = c.pending.get(m.requestId);
          if (!job?.started) return; // Late or foreign request IDs never settle a job.
          if (m.ok === false) { complete(c, m.requestId, { ok: false, error: String(m.error || "API request failed.").slice(0, 500) }); return; }
          const baseLimit = job.request.maxResponseBytes || MAX_RESPONSE_BYTES;
          const bodyEncoding = m.bodyEncoding === "base64" ? "base64" : m.bodyEncoding === undefined ? undefined : null;
          const bodyLimit = bodyEncoding === "base64" ? Math.ceil((baseLimit * 4) / 3) + 64 : baseLimit;
          if (m.ok !== true || !Number.isInteger(m.status) || m.status < 100 || m.status > 599 || typeof m.body !== "string" || bodyEncoding === null || (bodyEncoding === "base64" && job.request.responseType !== "base64") || Buffer.byteLength(m.body) > bodyLimit || m.subject !== c.subject) throw fault("Invalid API response.");
          // Identity responses are checked by the broker as well as the browser.
          if (job.request.path === c.identity.path) {
            let current;
            try {
              if (m.status < 200 || m.status >= 300) throw new Error();
              current = subjectFromBody(m.body, c.subjectPath);
            } catch {
              complete(c, m.requestId, { ok: false, error: "Could not confirm the external session. Try again." });
              return;
            }
            if (current !== c.subject) { disconnect(c, "API identity changed. Pair again."); return; }
          }
          const retryAfter = c.relayId === "dmp" && Number.isSafeInteger(m.retryAfter) && m.retryAfter > 0
            ? Math.min(m.retryAfter, 86400000) : 0;
          complete(c, m.requestId, { ok: true, status: m.status, ...(retryAfter ? { retryAfter } : {}), contentType: typeof m.contentType === "string" ? m.contentType.slice(0, 200) : "", body: m.body, ...(bodyEncoding ? { bodyEncoding } : {}) });
        } catch { if (c?.ws === ws && !c.sleepHash) disconnect(c, "Invalid API relay message."); else ws.close(1008, "Invalid pairing"); }
      });
      ws.on("close", () => { clearTimeout(timer); clearWait(); if (c && c.ws === ws && !c.sleepHash) { clearTimeout(c.identityTimer); disconnect(c); } });
    });
  });
  const interval = setInterval(() => {
    const now = Date.now();
    for (const [hash, t] of tokens) if (t.expires <= now || !live(t.owner)) tokens.delete(hash);
    for (const [challenge, p] of pendingChallenges) if (p.expires <= now || !live(p.owner)) clearChallenge(challenge, "Pairing expired.");
    for (const [id, expires] of leases) if (expires <= now) leases.delete(id);
    for (const c of connections.values()) {
      if (!live(c.owner) || c.expires <= now || (c.sleepHash ? now >= c.sleepUntil : now - c.lastSeen > Math.max(heartbeatMs * 3, 120000))) disconnect(c, "Relay session expired. Pair again.");
      else if (!c.sleepHash) c.ws.ping();
    }
  }, heartbeatMs);
  interval.unref();
  return { server, close: () => {
    clearInterval(interval);
    for (const challenge of [...pendingChallenges.keys()]) clearChallenge(challenge, "Relay ended");
    for (const c of [...connections.values()]) { clearTimeout(c.identityTimer); disconnect(c); }
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    return new Promise((resolve) => server.close(resolve));
  } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const secret = process.env.SESSION_SECRET;
  const relay = createApiRelayServer({ secret, managedOrigins: true, inventoryOnly: process.env.TEMCO_DEV_MODE === "copy", authorize: async binding => {
    const url = new URL("/api/internal/relay-authorization", process.env.API_RELAY_APP_URL || "http://127.0.0.1:3000");
    const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-Api-Relay-Key": controlKey(secret) }, body: JSON.stringify(binding), redirect: "error", signal: AbortSignal.timeout(5000) });
    if ([401, 403, 404, 409].includes(response.status)) return false;
    if (!response.ok) throw new Error("Authorization unavailable.");
    const result = await response.json();
    return result.ok === true && (!binding.debug || result.debugApproved === true);
  } });
  relay.server.listen(Number(process.env.API_RELAY_PORT || 3003), process.env.API_RELAY_HOST || "127.0.0.1", () => console.log("API relay listening"));
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => { void relay.close().then(() => process.exit(0)); });
}
