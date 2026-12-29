// Only installed during a user-started recording. Never issue a second
// request, read the original fetch stream, or change application callbacks.
export function beginRelayRecording({ config, identityPath, actualPage }, onChange, onLimit) {
  const cap = config.relayId === "paycom" ? 1048576 : 65536;
  const entries = [];
  const origin = location.origin;
  const native = window.fetch;
  const proto = window.XMLHttpRequest?.prototype;
  const open = proto?.open, send = proto?.send;
  const requests = new WeakMap(), listeners = new Set(), readers = new Set();
  const until = Date.now() + 300000;
  let active = true, timer;
  const safe = fn => { try { return fn(); } catch { return undefined; } };
  // Pin each board refresh to the dispatch in focus when that request began.
  // Multiple refreshes may finish out of order as the operator changes routes.
  const routeSamples = new WeakMap();
  let dispatchId;
  function sample(event, value) {
    const id = routeSamples.get(event);
    if (id && Array.isArray(value?.Data)) {
      const row = value.Data.find(r => String(r?.Pocd_Uid) === id);
      value = { ...value, Data: row ? [row] : [],
        debugRouteSample: { Pocd_Uid: id, found: Boolean(row) } };
    }
    return debugFields(value, config.relayId, event.path);
  }
  function payload(body) {
    if (body == null) return null;
    if (typeof body === "string") {
      if (body.length > cap) return "[limited]";
      if (/^\s*[[{]/.test(body)) return safe(() => JSON.parse(body)) ?? "[omitted]";
      if (!/^[\w%.[\]-]+=/.test(body)) return "[omitted]";
      body = new URLSearchParams(body);
    }
    if (body instanceof URLSearchParams || body instanceof FormData) {
      const fields = Object.create(null);
      for (const [key, value] of body) {
        fields[key] = typeof value === "string" ? value : "[binary]";
        if (Object.keys(fields).length >= 36) break;
      }
      return fields;
    }
    return "[binary]";
  }
  function begin(source, method, input, body) {
    if (!active) return;
    if (Date.now() >= until || entries.length >= 100) { onLimit(); return; }
    actualPage();
    const url = new URL(input, document.baseURI);
    if (url.origin !== origin || url.pathname === identityPath.split("?")[0] ||
        !debugPath(config.relayId, url.pathname, config.debugPaths)) return;
    const event = debugEvent({ at: Date.now(), ms: 0, source, method: method.toUpperCase(),
      path: url.pathname, status: 0, issue: "pending", format: "empty",
      query: payload(url.searchParams), request: payload(body) }, config.relayId, config.debugPaths);
    if (!event) return;
    if (isReturnDebugPath(config.relayId, event.path)) {
      const id = event.query?.pocd_Uid ?? event.request?.pocd_Uid;
      if (/^[1-9]\d{0,11}$/.test(String(id))) dispatchId = String(id);
      if (dispatchId && /^\/PODWeb\/RouteReconcile\/GetRoutes$/i.test(event.path)) routeSamples.set(event, dispatchId);
    }
    entries.push(event);
    safe(() => onChange(entries));
    return event;
  }
  function finish(e, status, type, size, issue = "") {
    if (!active || !e) return;
    e.status = status;
    e.ms = Math.max(0, Date.now() - e.at);
    e.issue = issue || (!status ? "network" : "");
    e.format = /json/i.test(type) ? "json" : /spreadsheet|excel/i.test(type) ? "xlsx" :
      /zip/i.test(type) ? "zip" : /pdf/i.test(type) ? "pdf" : /html/i.test(type) ? "html" :
      /octet-stream/i.test(type) ? "binary" : /text/i.test(type) ? "text" : type ? "other" : "empty";
    e.bytes = size == null || size === "" ? null : Number(size);
    if (e.bytes > cap && e.format === "json") e.issue = "limited";
    safe(() => onChange(entries));
  }
  async function inspect(e, response) {
    if (!active || !e) return;
    if (response.redirected) { finish(e, response.status, "", null, "omitted"); return; }
    finish(e, response.status, response.headers.get("content-type"), response.headers.get("content-length"));
    if (e.issue || e.format !== "json" || !response.body) return;
    const reader = response.clone().body.getReader();
    readers.add(reader);
    try {
      let bytes = 0, text = "";
      const decoder = new TextDecoder();
      while (active) {
        const part = await reader.read();
        if (!active) return;
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > cap) {
          e.issue = "limited";
          void reader.cancel().catch(() => {});
          return;
        }
        text += decoder.decode(part.value, { stream: true });
      }
      if (active) e.response = sample(e, JSON.parse(text + decoder.decode()));
    } finally { readers.delete(reader); }
  }
  function observedFetch(input, init) {
    const event = safe(() => begin("fetch", init?.method || input?.method || "GET", input?.url || input, init?.body));
    if (event && init?.body == null && safe(() => input?.body)) event.request = "[omitted]";
    let result;
    try { result = Reflect.apply(native, this, arguments); }
    catch (error) { safe(() => finish(event, 0, "", null, "network")); throw error; }
    if (event) void result.then(response => inspect(event, response),
      error => finish(event, 0, "", null, error?.name === "AbortError" ? "aborted" : "network"))
      .catch(() => { if (active) event.issue = "omitted"; });
    return result;
  }
  function observedOpen(method, url) {
    const result = Reflect.apply(open, this, arguments);
    if (active) requests.set(this, { method, url });
    return result;
  }
  function observedSend(body) {
    const meta = requests.get(this);
    const event = meta && safe(() => begin("xhr", meta.method, meta.url, body));
    if (!event) return Reflect.apply(send, this, arguments);
    // Compare redirects against the original path even when the recorded path is masked.
    const path = config.relayId === "paycom" ? safe(() => new URL(meta.url, document.baseURI).pathname) : event.path;
    const complete = ({ type }) => {
      cleanup();
      if (!active) return;
      safe(() => {
        if (this.responseURL && (new URL(this.responseURL).origin !== origin || new URL(this.responseURL).pathname !== path)) {
          finish(event, this.status, "", null, "omitted"); return;
        }
        finish(event, this.status, this.getResponseHeader("content-type"), this.getResponseHeader("content-length"),
          type === "abort" ? "aborted" : type === "timeout" ? "timeout" : "");
        if (event.issue || event.format !== "json") return;
        if (this.responseType === "json") event.response = sample(event, this.response);
        else if (!this.responseType || this.responseType === "text") {
          if (this.responseText.length > cap) event.issue = "limited";
          else {
            const parsed = safe(() => JSON.parse(this.responseText));
            if (parsed === undefined) event.issue = "omitted";
            else event.response = sample(event, parsed);
          }
        }
      });
    };
    const types = ["load", "error", "abort", "timeout"];
    const cleanup = () => {
      listeners.delete(cleanup);
      for (const t of types) this.removeEventListener(t, complete);
    };
    listeners.add(cleanup);
    safe(() => { for (const t of types) this.addEventListener(t, complete); });
    try { return Reflect.apply(send, this, arguments); }
    catch (error) { cleanup(); safe(() => finish(event, 0, "", null, "network")); throw error; }
  }
  function stop() {
    active = false;
    clearTimeout(timer);
    if (window.fetch === observedFetch) safe(() => { window.fetch = native; });
    if (proto?.open === observedOpen) safe(() => { proto.open = open; });
    if (proto?.send === observedSend) safe(() => { proto.send = send; });
    for (const cleanup of listeners) safe(cleanup);
    for (const reader of readers) void reader.cancel().catch(() => {});
    return entries;
  }
  try {
    window.fetch = observedFetch;
    if (proto) { proto.open = observedOpen; proto.send = observedSend; }
    timer = setTimeout(onLimit, 300000);
    return stop;
  } catch (error) { stop(); throw error; }
}
