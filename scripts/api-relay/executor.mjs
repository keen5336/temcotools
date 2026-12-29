// The loader scopes this adapter to the managed WMS program. It never changes
// window.fetch or the host site's own requests.
const executorSignals = new WeakSet();
const boardLifetime = new AbortController();
let boardPending = 0;
function retryDelay(headers) {
  const value = headers.get("retry-after");
  if (!value) return 0;
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Math.max(0, ms || 0);
}
function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}
const wmsJsonReads = new Set([
  "GET /PODWeb/RouteReconcile/GetRoutes",
  "GET /PODWeb/RouteReconcile/HasRouteExceptions",
  "GET /PODWeb/CheckInOutDriver/CanPerformUnloadCheckInOut",
  "GET /PODWeb/Receiving/GetReceivingTotals",
  "GET /PODWeb/Receiving/GetReceivingDetails",
  "GET /PODWeb/OrderInquiry/GetOrders",
  "POST /PODWeb/OrderInquiry/GetOrderDetails",
  "GET /PODWeb/WarehouseOptions/GetWarehouseRoutes",
  "POST /PODWeb/DeliveryPreparation/GetDeliveryRoutes",
  "POST /PODWeb/DeliveryPreparation/GetDeliveryRouteDetailsTree",
]);
// Preserve the string-only broker protocol. Only the reverse-label upload
// needs a binary body. The browser supplies the multipart boundary.
function relayPayload(relayId, request) {
  const headers = { ...request.headers };
  if (headers["Content-Type"] !== "application/x-temco-reverse-xlsx") return { headers, body: request.body };
  if (relayId !== "wms" || request.method !== "POST" || request.path !== "/PODWeb/ReverseLabeling/UploadMatchInventory") {
    throw new Error("Invalid reverse label destination.");
  }
  const bytes = Uint8Array.from(atob(request.body), ch => ch.charCodeAt(0));
  if (bytes[0] !== 80 || bytes[1] !== 75) throw new Error("Expected a reverse label workbook.");
  const body = new FormData();
  body.append("file", new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), "Reverse Label.xlsx");
  body.append("warehouseUid", "162");
  delete headers["Content-Type"];
  return { headers, body };
}
function mayRetryRead(relayId, request) {
  if (relayId !== "wms") return ["GET", "HEAD"].includes(request.method);
  const key = request.method + " " + request.path.split("?")[0];
  return wmsJsonReads.has(key) || key === "GET /PODWeb/Receiving/ShowReceivingDetailLpn" || key === "POST /PODWeb/CustomReports/CustomReportRun" ||
    /^GET \/PODWeb\/(CheckInOutDriver\/(CanDriverCheckInOut|GetCheckInOutDriver|CanPerformLoadCheckInOut|ShowDriverCheckInOutButton)|Report\/GetRouteLabelString)$/.test(key);
}
function checkDeadline(signal, deadline) {
  signal.throwIfAborted();
  if (Date.now() >= deadline) throw new Error("Request timed out. Bring the relay tab to the foreground.");
}
// Retries share one deadline. The caller supplies a fresh session check before
// each brokered attempt. No mutation enters the retry path.
async function runOperation(relayId, request, signal, deadline, before, send) {
  const retryable = mayRetryRead(relayId, request);
  const json = relayId === "wms" && wmsJsonReads.has(request.method + " " + request.path.split("?")[0]);
  for (let attempt = 0; ; attempt++) {
    checkDeadline(signal, deadline);
    await before();
    checkDeadline(signal, deadline);
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    const remaining = deadline - Date.now();
    // Leave room for a second lookup if the first one stalls. A report can
    // legitimately take the entire four minutes.
    const budget = json && attempt === 0 ? Math.min(15000, remaining) : remaining;
    const timer = setTimeout(abort, budget);
    let result, failure;
    try {
      result = await send(controller);
      checkDeadline(signal, deadline);
      const transient = [408, 429, 500, 502, 503, 504].includes(result.status);
      let invalid = false;
      if (json && result.status >= 200 && result.status < 300) {
        try { JSON.parse(result.body); } catch { invalid = true; }
      }
      if (!retryable || (!transient && !invalid)) return result;
    } catch (error) {
      if (!retryable || signal.aborted || error.permanent) throw error;
      failure = error;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    }
    const delay = Math.max(result?.retryAfter || 0, 500 * 2 ** attempt);
    if (attempt >= 2 || Date.now() + delay + 250 >= deadline) {
      if (failure) throw failure;
      return result;
    }
    await pause(delay, signal);
  }
}
export function createWmsFetch(native) {
  // Board actions run locally, outside the broker. Serialize those separately
  // from the single broker slot, including reading each response body.
  let tail = Promise.resolve();
  return (url, init = {}) => {
    if (executorSignals.has(init.signal)) return native(url, init);
    const request = { path: new URL(url, location.origin).pathname, method: init.method || "GET" };
    const deadline = Date.now() + 30000;
    const signal = init.signal ? AbortSignal.any([init.signal, boardLifetime.signal]) : boardLifetime.signal;
    boardPending++;
    const work = tail.then(() => runOperation("wms", request, signal, deadline, () => {}, async controller => {
      const res = await native(url, { ...init, signal: controller.signal });
      return { status: res.status, headers: res.headers, body: await res.text(), retryAfter: retryDelay(res.headers) };
    }));
    tail = work.catch(() => {}).finally(() => { boardPending--; });
    return work.then(res => new Response([204, 205, 304].includes(res.status) ? null : res.body, res));
  };
}

// Served as a classic script by the Next loader route. Keep every dependency
// explicit in that route: no build-time bundle or external site-specific operation here.
export function startDmpRelay(config) {
  if (!config.allowedOrigins.includes(location.origin)) { alert("This page is not a configured external site."); return; }
  if (window.__temcoApiRelay?.busy?.()) { alert("Relay work is still running. Wait for its original result."); return; }
  window.__temcoApiRelay?.stop();
  const toBase64Url = (bytes) => {
    let bin = "";
    for (const byte of bytes) bin += String.fromCharCode(byte);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  };
  const makePairSecret = async () => {
    if (typeof crypto?.getRandomValues !== "function" || typeof crypto?.subtle?.digest !== "function" || typeof btoa !== "function") return null;
    const verifier = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    return { verifier, challenge: toBase64Url(new Uint8Array(digest)) };
  };
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483647";
  const panel = host.attachShadow({ mode: "open" });
  const box = document.createElement("div");
  box.style.cssText = "background:#fff;color:#17202a;border:1px solid #888;border-radius:8px;padding:14px;box-shadow:0 3px 20px #0003;font:14px system-ui;width:300px;max-width:calc(100vw - 32px);box-sizing:border-box";
  const header = document.createElement("div");
  header.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;cursor:grab;user-select:none;margin:-14px -14px 10px -14px;padding:10px 14px;border-bottom:1px solid #e5e7eb;background:#f8fafc;border-radius:8px 8px 0 0";
  const title = document.createElement("strong"); title.textContent = `Temco ${config.name || "API"} Relay`;
  const grip = document.createElement("span"); grip.textContent = "⋮⋮"; grip.style.cssText = "color:#64748b;font-size:12px;letter-spacing:-1px";
  header.append(title, grip);
  const status = document.createElement("p"); status.textContent = "Connect this signed-in tab to your Temco account.";
  status.style.cssText = "margin:0 0 10px 0;font-size:13px;line-height:1.35";
  status.setAttribute("role", "status");
  const controls = document.createElement("div");
  controls.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;align-items:center";
  const connectButton = document.createElement("button"); connectButton.textContent = "Connect";
  const stopButton = document.createElement("button"); stopButton.textContent = "Disconnect";
  controls.append(connectButton, stopButton);
  const actions = document.createElement("div");
  actions.style.cssText = "margin-top:0";
  box.append(header, status, controls, actions); panel.append(box); document.body.append(host);
  let dragState = null, dragged = false;
  const clampPosition = (left, top, width, height) => {
    const vw = typeof window.innerWidth === "number" ? window.innerWidth : 1024;
    const vh = typeof window.innerHeight === "number" ? window.innerHeight : 768;
    const maxLeft = Math.max(0, vw - width);
    const maxTop = Math.max(0, vh - height);
    return { left: Math.min(Math.max(0, left), maxLeft), top: Math.min(Math.max(0, top), maxTop) };
  };
  const onDragStart = (event) => {
    if (event.button !== undefined && event.button !== 0) return;
    if (typeof host.getBoundingClientRect !== "function") return;
    const rect = host.getBoundingClientRect();
    dragState = { offsetX: event.clientX - rect.left, offsetY: event.clientY - rect.top, width: rect.width, height: rect.height };
    dragged = true;
    host.style.left = `${rect.left}px`;
    host.style.top = `${rect.top}px`;
    host.style.right = "auto";
    host.style.bottom = "auto";
    header.style.cursor = "grabbing";
    event.preventDefault?.();
  };
  const onDragMove = (event) => {
    if (!dragState) return;
    const pos = clampPosition(event.clientX - dragState.offsetX, event.clientY - dragState.offsetY, dragState.width, dragState.height);
    host.style.left = `${pos.left}px`;
    host.style.top = `${pos.top}px`;
  };
  const onDragEnd = () => {
    if (!dragState) return;
    dragState = null;
    header.style.cursor = "grab";
  };
  const onViewportResize = () => {
    if (!dragged || typeof host.getBoundingClientRect !== "function") return;
    const rect = host.getBoundingClientRect();
    const pos = clampPosition(rect.left, rect.top, rect.width, rect.height);
    host.style.left = `${pos.left}px`;
    host.style.top = `${pos.top}px`;
  };
  header.addEventListener?.("mousedown", onDragStart);
  window.addEventListener("mousemove", onDragMove);
  window.addEventListener("mouseup", onDragEnd);
  window.addEventListener("resize", onViewportResize);
  const active = new Map();
  const controllers = new Set();
  let stopped = false, socket, waitSocket, waitTimer, waitDeadline = 0, pairSecret = null, popup, nonce, subject, identity, subjectPath, identityPromise, checkTimer, popupPoll;
  let generation = 0, connectionId, readyConnection, cleanupWorkflow, debuggerPanel;
  let pointsPanel, warningsPanel;
  function endDebug() {
    warningsPanel?.destroy(); warningsPanel = undefined;
    pointsPanel?.destroy(); pointsPanel = undefined;
    debuggerPanel?.destroy(); debuggerPanel = undefined;
  }
  const refreshPairSecret = () => {
    pairSecret = null;
    void makePairSecret().then((secret) => { if (!stopped) pairSecret = secret; }).catch(() => {});
  };
  refreshPairSecret();
  const clearPairWait = () => {
    clearTimeout(waitTimer);
    waitTimer = undefined;
    waitDeadline = 0;
    const ws = waitSocket;
    waitSocket = undefined;
    if (ws && ws !== socket && ws.readyState < WebSocket.CLOSING) ws.close();
  };
  const say = (message) => { status.textContent = message; };
  const reply = (message) => { if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message)); };
  function stop() {
    if (stopped) return;
    stopped = true;
    boardLifetime.abort();
    endDebug();
    cleanupWorkflow?.();
    generation++;
    clearPairWait();
    clearInterval(checkTimer);
    clearInterval(popupPoll);
    for (const controller of controllers) controller.abort();
    active.clear();
    socket?.close(); popup?.close();
    window.removeEventListener("message", onPair);
    window.removeEventListener("pagehide", stop);
    document.removeEventListener?.("visibilitychange", onVisible);
    document.removeEventListener?.("freeze", freeze);
    document.removeEventListener?.("resume", resume);
    window.removeEventListener("mousemove", onDragMove);
    window.removeEventListener("mouseup", onDragEnd);
    window.removeEventListener("resize", onViewportResize);
    header.removeEventListener?.("mousedown", onDragStart);
    host.remove();
    if (window.__temcoApiRelay?.stop === stop) delete window.__temcoApiRelay;
  }
  function fail(message) {
    endDebug();
    generation++;
    identityPromise = undefined;
    readyConnection = undefined;
    say(message);
    clearPairWait();
    for (const controller of controllers) controller.abort();
    clearInterval(checkTimer);
    socket?.close();
    socket = undefined;
    connectButton.disabled = false;
  }
  const toBase64 = (bytes) => {
    const parts = [];
    const step = 24576; // Multiple of 3 so base64 chunks concatenate cleanly.
    for (let i = 0; i < bytes.length; i += step) {
      const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
      let bin = "";
      for (let j = 0; j < slice.length; j++) bin += String.fromCharCode(slice[j]);
      parts.push(btoa(bin));
    }
    return parts.join("");
  };
  async function perform(request, controller) {
    actualPage();
    const descriptor = validateRequest(request);
    const url = new URL(descriptor.path, location.origin);
    if (url.origin !== location.origin) throw new Error("External site requests must stay on this site.");
    const limit = descriptor.maxResponseBytes || config.maxResponseBytes;
    executorSignals.add(controller.signal);
    const response = await fetch(url.href, { method: descriptor.method, ...relayPayload(config.relayId, descriptor), credentials: "same-origin", mode: "same-origin", redirect: "error", cache: "no-store", signal: controller.signal });
    if (Number(response.headers.get("content-length")) > limit) { await response.body?.cancel(); throw Object.assign(new Error("External site response is too large."), { permanent: true }); }
    const reader = response.body?.getReader();
    const contentType = response.headers.get("content-type") || "";
    if (descriptor.responseType === "base64") {
      const chunks = [];
      let bytes = 0;
      if (reader) {
        try {
          while (true) {
            const part = await reader.read();
            if (part.done) break;
            bytes += part.value.byteLength;
            if (bytes > limit) { await reader.cancel(); throw Object.assign(new Error("External site response is too large."), { permanent: true }); }
            chunks.push(part.value);
          }
        } finally { reader.releaseLock(); }
      }
      const merged = new Uint8Array(bytes);
      let offset = 0;
      for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength; }
      return { status: response.status, retryAfter: retryDelay(response.headers), contentType, body: toBase64(merged), bodyEncoding: "base64" };
    }
    const decoder = new TextDecoder();
    let body = "", bytes = 0;
    if (reader) {
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          bytes += part.value.byteLength;
          if (bytes > limit) { await reader.cancel(); throw Object.assign(new Error("External site response is too large."), { permanent: true }); }
          body += decoder.decode(part.value, { stream: true });
        }
        body += decoder.decode();
      } finally { reader.releaseLock(); }
    }
    return { status: response.status, retryAfter: retryDelay(response.headers), contentType, body };
  }
  function actualPage() {
    if (!config.allowedOrigins.includes(location.origin) || (config.pathPrefix && !relayPathMatches(location.pathname, config.pathPrefix))) throw new Error("This tab moved outside its configured relay site/path. Reconnect on an approved page.");
  }
  const recordingOnly = config.relayId === "paycom";
  const connectedText = () => recordingOnly
    ? "Connected · Choose Points or Employee Warnings."
    : `Connected as external account ${subject}. Keep this tab open.`;
  let recovering = false;
  function identify() {
    if (identityPromise) return identityPromise;
    const version = generation;
    const lifetime = new AbortController();
    controllers.add(lifetime);
    function endSession(message) {
      if (version === generation) {
        reply({ type: "identity-changed" });
        fail(message);
      }
      throw new Error(message);
    }
    identityPromise = (async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        lifetime.signal.throwIfAborted();
        try { actualPage(); } catch (error) { endSession(error.message); }
        const controller = new AbortController();
        controllers.add(controller);
        const timer = setTimeout(() => controller.abort(), identity.timeoutMs);
        let result, current;
        try {
          result = await perform(identity, controller);
          if (result.status >= 200 && result.status < 300) current = subjectFromBody(result.body, subjectPath);
        } catch { /* Timeout, invalid JSON or a missing subject is inconclusive. */ }
        finally { clearTimeout(timer); controllers.delete(controller); }
        lifetime.signal.throwIfAborted();
        if (version !== generation) throw new Error("Relay ended.");
        if (result?.status === 401) endSession("External session ended. Sign in and connect again.");
        // These managed programs substitute a placeholder when they cannot
        // extract a username. Never downgrade a known account to that value.
        const placeholder = config.relayId === "wms" ? "podweb-session" : config.relayId === "routeplanner" ? "rp-session" : null;
        if (subject && current === placeholder && current !== subject) current = undefined;
        if (current) {
          if (subject !== undefined && current !== subject) endSession("External account changed. Connect again.");
          if (recovering && readyConnection) say(connectedText());
          recovering = false;
          return current;
        }
        recovering = true;
        say("Session check delayed. Retrying automatically…");
        const delay = Math.max(500 * 2 ** attempt, result?.retryAfter || 0);
        if (attempt === 2 || delay > 10000) break;
        await pause(delay, lifetime.signal);
      }
      say("Session unconfirmed. Open this tab and check your sign-in. The relay will check again.");
      throw new Error("Could not verify the external session. Check the signed-in relay tab.");
    })().finally(() => {
      controllers.delete(lifetime);
      if (version === generation) identityPromise = undefined;
    });
    return identityPromise;
  }
  function checkIdle() {
    if (recordingOnly) {
      try { actualPage(); } catch (e) { fail(e.message); }
      return;
    }
    if (readyConnection && !active.size && !boardPending && socket?.readyState === WebSocket.OPEN) void identify().catch(() => {});
  }
  // Chromium can drop even an idle WebSocket on freeze. Park the logical
  // connection first. The one-use secret lives only in this page's closure.
  let canSleep = false, wakeSecret;
  function freeze() {
    endDebug();
    if (!canSleep || !readyConnection || stopped || socket?.readyState !== WebSocket.OPEN) return;
    wakeSecret = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    reply({ type: "sleep", verifier: wakeSecret });
    const old = socket;
    socket = undefined;
    generation++;
    clearInterval(checkTimer);
    identityPromise = undefined;
    for (const controller of controllers) controller.abort();
    active.clear();
    old.close();
  }
  function resume() {
    if (!wakeSecret || stopped) { checkIdle(); return; }
    const verifier = wakeSecret;
    wakeSecret = undefined;
    try { actualPage(); } catch (error) { fail(error.message); return; }
    say("Session resuming. Checking the same account…");
    openSocket({ type: "resume", connectionId, verifier });
  }
  function onVisible() {
    if (document.visibilityState === "visible") resume();
  }
  async function onRequest(message) {
    const version = generation;
    if (!subject || active.has(message.requestId)) return;
    const controller = new AbortController();
    let timer, uncertain = false;
    try {
      const request = validateRequest(message.request);
      const busy = config.relayId === "wms"
        ? active.size > 1 || (active.size === 1 && !inventoryPair(active.values().next().value.request, request))
        : active.size >= config.maxConcurrent;
      if (busy) throw new Error("External site relay is busy.");
      active.set(message.requestId, { controller, request });
      controllers.add(controller);
      // Both timestamps come from this tab. A delayed JS timer must never
      // allow a write to start after the tab wakes with stale buffered frames.
      const deadline = (message.acceptedAt || Date.now()) + request.timeoutMs;
      timer = setTimeout(() => controller.abort(), Math.max(0, deadline - Date.now()));
      const result = await runOperation(config.relayId, request, controller.signal, deadline, identify, child => {
        uncertain = !mayRetryRead(config.relayId, request);
        return perform(request, child);
      });
      await identify();
      checkDeadline(controller.signal, deadline);
      if (version === generation) reply({ type: "result", requestId: message.requestId, ok: true, subject, ...result });
    } catch (error) {
      const reason = error.name === "AbortError" ? "External site request cancelled or timed out." : error.message;
      if (version === generation) reply({ type: "result", requestId: message.requestId, ok: false, error: uncertain ? reason + " Change unconfirmed. Check the external site before repeating it." : reason });
    } finally { clearTimeout(timer); active.delete(message.requestId); controllers.delete(controller); }
  }
  async function handleSocketMessage(current, message) {
    if (socket !== current || stopped) return;
    if (message.type === "paired") {
      connectionId = message.connectionId;
      if (recordingOnly) {
        if (!message.recordingOnly) fail("Reconnect to the Paycom recorder.");
        return;
      }
      canSleep = message.sleep === true;
      identity = message.identity; subjectPath = message.subjectPath;
      if (!message.resumed) subject = undefined;
      const version = generation;
      const user = await identify();
      if (version !== generation) return;
      subject = user;
      reply({ type: "identity", subject, offers: message.offers === true, inventoryPair: true });
    } else if (message.type === "ready") {
      readyConnection = connectionId;
      if (message.debugAdmin && typeof mountDebugPanel === "function") {
        try { debuggerPanel = mountDebugPanel({ controls, panel, config, reply, actualPage, identityPath: recordingOnly ? "" : identity.path }); }
        catch { /* Diagnostics are optional. */ }
      }
      if (recordingOnly && message.paycomImport && typeof mountPaycomPoints === "function") {
        pointsPanel = mountPaycomPoints({ config, panel, actions, actualPage, reply });
      }
      if (recordingOnly && message.paycomImport && typeof mountPaycomWarnings === "function") {
        warningsPanel = mountPaycomWarnings({ config, actions, actualPage, reply });
      }
      say(connectedText());
      checkTimer = setInterval(checkIdle, 15000);
    } else if (message.type === "points-access") {
      pointsPanel?.access(message);
      warningsPanel?.access(message);
    } else if (message.type === "debug-result") {
      try { debuggerPanel?.result(message); } catch { endDebug(); }
    } else if (recordingOnly) {
      return;
    } else if (message.type === "offer") {
      reply({ type: "accept", requestId: message.requestId, at: Date.now() });
    } else if (message.type === "request") { void onRequest(message); }
    else if (message.type === "cancel") active.get(message.requestId)?.controller.abort();
  }
  function attemptPairWait(verifier, version) {
    waitTimer = undefined;
    if (stopped || socket || version !== generation || Date.now() >= waitDeadline) return;
    try { actualPage(); } catch { clearPairWait(); return; }
    let current;
    try { current = new WebSocket(config.wsUrl); }
    catch { return; }
    waitSocket = current;
    let promoted = false;
    current.onopen = () => {
      if (waitSocket === current && !stopped && version === generation) current.send(JSON.stringify({ type: "pair-wait", verifier }));
    };
    current.onmessage = async (event) => {
      if (stopped || version !== generation) return;
      try {
        const message = JSON.parse(event.data);
        if (!promoted && message.type === "paired") {
          promoted = true;
          clearTimeout(waitTimer); waitTimer = undefined; waitDeadline = 0;
          waitSocket = undefined; nonce = undefined;
          clearInterval(popupPoll);
          identityPromise = undefined;
          socket = current;
          connectButton.disabled = true;
          say("Checking external session…");
          await handleSocketMessage(current, message);
          return;
        }
        if (promoted) await handleSocketMessage(current, message);
      } catch { if (promoted && socket === current) fail("External site relay could not initialize. Connect again."); }
    };
    current.onerror = () => { if (promoted && socket === current) fail("Cannot reach Temco API relay. Check your connection and the source page permissions."); };
    current.onclose = () => {
      if (promoted && socket === current) { fail("Connection lost. Connect again. Check any unconfirmed changes before repeating them."); return; }
      if (waitSocket === current) {
        waitSocket = undefined;
        if (!stopped && !socket && version === generation && Date.now() < waitDeadline) {
          waitTimer = setTimeout(() => attemptPairWait(verifier, version), 2000);
        }
      }
    };
  }
  function onPair(event) {
    if (stopped || event.origin !== config.temcoOrigin || event.source !== popup || event.data?.type !== "temco-api-relay-pair" || event.data.nonce !== nonce || typeof event.data.token !== "string") return;
    const token = event.data.token;
    try { actualPage(); } catch (error) { fail(error.message); return; }
    if (config.relayId && (event.data.relayId !== config.relayId || event.data.relayRevision !== config.relayRevision)) { fail("The relay configuration changed. Run Connect Temco again."); return; }
    const dialog = event.data.palette && panel.querySelector("dialog.temco-flow");
    if (dialog) {
      const { colors, scheme } = event.data.palette;
      dialog.style.colorScheme = scheme === "dark" ? "dark" : "light";
      for (const [key, value] of Object.entries(colors || {})) {
        if (/^(base-(100|200|300|content)|primary(-content)?|neutral(-content)?|accent|success|warning|error)$/.test(key)
            && typeof value === "string" && CSS.supports("color", value)) dialog.style.setProperty("--color-" + key, value);
      }
    }
    nonce = undefined; popup?.close();
    clearInterval(popupPoll);
    generation++;
    clearPairWait();
    identityPromise = undefined;
    openSocket({ type: "pair", token });
  }
  function openSocket(firstMessage) {
    try { socket = new WebSocket(config.wsUrl); }
    catch { fail("External site blocked the Temco WebSocket connection. Check the page’s connection policy."); return; }
    const current = socket;
    socket.onopen = () => { if (socket === current) current.send(JSON.stringify(firstMessage)); };
    socket.onmessage = async (event) => {
      if (socket !== current || stopped) return;
      try { await handleSocketMessage(current, JSON.parse(event.data)); }
      catch { if (socket === current) fail("External site relay could not initialize. Connect again."); }
    };
    socket.onerror = () => { if (socket === current) fail("Cannot reach Temco API relay. Check your connection and the source page permissions."); };
    socket.onclose = () => { if (socket === current) fail("Connection lost. Connect again. Check any unconfirmed changes before repeating them."); };
    if (firstMessage.type === "pair") say("Checking external session…");
  }
  connectButton.onclick = () => {
    if (socket && socket.readyState < WebSocket.CLOSING) return;
    try { actualPage(); } catch (error) { fail(error.message); return; }
    clearPairWait();
    generation++;
    const attemptVersion = generation;
    const activeSecret = pairSecret;
    refreshPairSecret();
    nonce = crypto.randomUUID();
    const url = new URL("/tools/api-relay/pair", config.temcoOrigin);
    url.searchParams.set("origin", location.origin); url.searchParams.set("nonce", nonce);
    if (activeSecret?.challenge) url.searchParams.set("challenge", activeSecret.challenge);
    if (config.relayId) {
      url.searchParams.set("relayId", config.relayId); url.searchParams.set("relayRevision", String(config.relayRevision)); url.searchParams.set("pathname", location.pathname);
    }
    popup = window.open(url.href, "_blank", "popup,width=560,height=650");
    if (!popup) { say("Allow this pairing popup, then press Connect again."); return; }
    connectButton.disabled = true; say("Confirm your account in the Temco pairing window.");
    if (activeSecret?.verifier) {
      waitDeadline = Date.now() + 90000;
      waitTimer = setTimeout(() => attemptPairWait(activeSecret.verifier, attemptVersion), 600);
    }
    clearInterval(popupPoll);
    popupPoll = setInterval(() => { if (stopped || popup?.closed) { clearInterval(popupPoll); if (!socket || socket.readyState >= WebSocket.CLOSING) connectButton.disabled = false; } }, 1000);
  };
  stopButton.onclick = stop;
  window.addEventListener("message", onPair);
  window.addEventListener("pagehide", stop);
  document.addEventListener?.("visibilitychange", onVisible);
  document.addEventListener?.("freeze", freeze);
  document.addEventListener?.("resume", resume);
  window.__temcoApiRelay = { stop, busy: () => active.size > 0 || boardPending > 0 };
  const ui = { host, panel, box, header, status, controls, actions, say, stop };
  // Site programs populate the drawer synchronously after startDmpRelay returns.
  if (typeof mountTemcoWorkflow === "function") queueMicrotask(() => {
    if (!stopped) cleanupWorkflow = mountTemcoWorkflow(ui, config, temcoWorkflowCss, () => readyConnection);
  });
  return ui;
}
