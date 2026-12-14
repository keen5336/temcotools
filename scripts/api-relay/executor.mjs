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
  let generation = 0, connectionId, readyConnection, cleanupWorkflow;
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
    window.removeEventListener("mousemove", onDragMove);
    window.removeEventListener("mouseup", onDragEnd);
    window.removeEventListener("resize", onViewportResize);
    header.removeEventListener?.("mousedown", onDragStart);
    host.remove();
    if (window.__temcoApiRelay?.stop === stop) delete window.__temcoApiRelay;
  }
  function fail(message) {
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
    const response = await fetch(url.href, { method: descriptor.method, headers: descriptor.headers, body: descriptor.body, credentials: "same-origin", mode: "same-origin", redirect: "error", cache: "no-store", signal: controller.signal });
    if (Number(response.headers.get("content-length")) > limit) { await response.body?.cancel(); throw new Error("External site response is too large."); }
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
            if (bytes > limit) { await reader.cancel(); throw new Error("External site response is too large."); }
            chunks.push(part.value);
          }
        } finally { reader.releaseLock(); }
      }
      const merged = new Uint8Array(bytes);
      let offset = 0;
      for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength; }
      return { status: response.status, contentType, body: toBase64(merged), bodyEncoding: "base64" };
    }
    const decoder = new TextDecoder();
    let body = "", bytes = 0;
    if (reader) {
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          bytes += part.value.byteLength;
          if (bytes > limit) { await reader.cancel(); throw new Error("External site response is too large."); }
          body += decoder.decode(part.value, { stream: true });
        }
        body += decoder.decode();
      } finally { reader.releaseLock(); }
    }
    return { status: response.status, contentType, body };
  }
  function actualPage() {
    if (!config.allowedOrigins.includes(location.origin) || (config.pathPrefix && !relayPathMatches(location.pathname, config.pathPrefix))) throw new Error("This tab moved outside its configured relay site/path. Reconnect on an approved page.");
  }
  function identify() {
    if (identityPromise) return identityPromise;
    const version = generation;
    identityPromise = (async () => {
      const controller = new AbortController(); controllers.add(controller);
      const timer = setTimeout(() => controller.abort(), identity.timeoutMs);
      try {
        const result = await perform(identity, controller);
        if (result.status < 200 || result.status >= 300) throw new Error("External session ended.");
        const current = subjectFromBody(result.body, subjectPath);
        if (subject !== undefined && current !== subject) throw new Error("External account changed.");
        return current;
      } catch {
        if (version === generation) {
          reply({ type: "identity-changed" });
          fail("External account changed or signed out. Connect again after signing in.");
        }
        throw new Error("External account changed or signed out.");
      } finally { clearTimeout(timer); controllers.delete(controller); }
    })().finally(() => { if (version === generation) identityPromise = undefined; });
    return identityPromise;
  }
  async function onRequest(message) {
    const version = generation;
    if (!subject || active.has(message.requestId)) return;
    if (active.size >= config.maxConcurrent) { reply({ type: "result", requestId: message.requestId, ok: false, error: "External site relay is busy." }); return; }
    const controller = new AbortController();
    active.set(message.requestId, controller); controllers.add(controller);
    let timer;
    try {
      const request = validateRequest(message.request);
      timer = setTimeout(() => controller.abort(), request.timeoutMs);
      await identify(); controller.signal.throwIfAborted();
      if (version !== generation) return;
      const result = await perform(request, controller);
      // Avoid returning a response from a different account if the external site changed
      // sessions while the API request was in flight.
      await identify(); controller.signal.throwIfAborted();
      if (version === generation) reply({ type: "result", requestId: message.requestId, ok: true, subject, ...result });
    } catch (error) {
      if (version === generation) reply({ type: "result", requestId: message.requestId, ok: false, error: error.name === "AbortError" ? "External site request cancelled or timed out; it was not retried." : error.message });
    } finally { clearTimeout(timer); active.delete(message.requestId); controllers.delete(controller); }
  }
  async function handleSocketMessage(current, message) {
    if (socket !== current || stopped) return;
    if (message.type === "paired") {
      connectionId = message.connectionId;
      identity = message.identity; subjectPath = message.subjectPath; subject = undefined;
      const version = generation;
      const user = await identify();
      if (version !== generation) return;
      subject = user;
      reply({ type: "identity", subject });
    } else if (message.type === "ready") {
      readyConnection = connectionId;
      say(`Connected as external account ${subject}. Keep this tab open.`);
      checkTimer = setInterval(() => { void identify().catch(() => {}); }, 15000);
    } else if (message.type === "request") { void onRequest(message); }
    else if (message.type === "cancel") active.get(message.requestId)?.abort();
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
      if (promoted && socket === current) { fail("Disconnected. Connect again to pair this tab; requests are never replayed."); return; }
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
    try { socket = new WebSocket(config.wsUrl); }
    catch { fail("External site blocked the Temco WebSocket connection. Check the page’s connection policy."); return; }
    const current = socket;
    socket.onopen = () => { if (socket === current) current.send(JSON.stringify({ type: "pair", token })); };
    socket.onmessage = async (event) => {
      if (socket !== current || stopped) return;
      try { await handleSocketMessage(current, JSON.parse(event.data)); }
      catch { if (socket === current) fail("External site relay could not initialize. Connect again."); }
    };
    socket.onerror = () => { if (socket === current) fail("Cannot reach Temco API relay. Check your connection and the source page permissions."); };
    socket.onclose = () => { if (socket === current) fail("Disconnected. Connect again to pair this tab; requests are never replayed."); };
    say("Checking external session…");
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
  window.__temcoApiRelay = { stop, busy: () => active.size > 0 };
  const ui = { host, panel, box, header, status, controls, actions, say, stop };
  // Site programs populate the drawer synchronously after startDmpRelay returns.
  if (typeof mountTemcoWorkflow === "function") queueMicrotask(() => {
    if (!stopped) cleanupWorkflow = mountTemcoWorkflow(ui, config, temcoWorkflowCss, () => readyConnection);
  });
  return ui;
}
