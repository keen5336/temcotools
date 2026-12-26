export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const MAX_BINARY_RESPONSE_BYTES = 32 * 1024 * 1024;
export const MAX_REQUEST_BYTES = 128 * 1024;
export const MAX_TIMEOUT_MS = 240_000;
export const MAX_CONCURRENT = 4;
export const MAX_QUEUE = 32;
// Allow for background browser timer throttling and active MCP usage while retaining bounded expiry.
export const LEASE_MS = 30 * 60 * 1000;

export function relayPathMatches(pathname, prefix) {
  return typeof pathname === "string" && typeof prefix === "string" && (prefix === "/" || pathname === prefix || pathname.startsWith(prefix + "/"));
}

// This validator is shared by the broker and the served executor. Only data,
// never JavaScript, crosses the request protocol.
export function validateRequest(value) {
  if (!value || typeof value !== "object") throw new Error("Invalid API request.");
  const { method = "GET", path, headers = {}, body, timeoutMs = 30000, responseType, maxResponseBytes } = value;
  if (!["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].includes(method)) throw new Error("Unsupported HTTP method.");
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || /[\\\s#]/.test(path) || path.length > 8192) throw new Error("Use a site-relative API path.");
  if (!headers || typeof headers !== "object" || Array.isArray(headers) || Object.keys(headers).length > 32) throw new Error("Invalid API headers.");
  for (const [key, val] of Object.entries(headers)) {
    if (!/^[!#$%&'*+.^_`|~0-9a-z-]+$/i.test(key) || /^(cookie|host|origin|referer|authorization|proxy-|sec-)/i.test(key) || typeof val !== "string" || /[\r\n]/.test(val) || val.length > 4096) throw new Error("Unsupported API header.");
  }
  if (body !== undefined && (typeof body !== "string" || ["GET", "HEAD"].includes(method))) throw new Error("Invalid request body.");
  if (new TextEncoder().encode(JSON.stringify(value)).length > MAX_REQUEST_BYTES) throw new Error("API request is too large.");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > MAX_TIMEOUT_MS) throw new Error("Invalid API timeout.");
  if (responseType !== undefined && responseType !== "text" && responseType !== "base64") throw new Error("Invalid API response type.");
  if (maxResponseBytes !== undefined && (!Number.isInteger(maxResponseBytes) || maxResponseBytes < 1 || maxResponseBytes > MAX_BINARY_RESPONSE_BYTES)) throw new Error("Invalid API response size limit.");
  return {
    method,
    path,
    headers,
    ...(body === undefined ? {} : { body }),
    timeoutMs,
    ...(responseType && responseType !== "text" ? { responseType } : {}),
    ...(maxResponseBytes !== undefined ? { maxResponseBytes } : {}),
  };
}

export function subjectFromBody(body, subjectPath) {
  let value = JSON.parse(body);
  for (const key of subjectPath.split(".")) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) throw new Error("External identity is missing.");
    value = value[key];
  }
  if (!["string", "number"].includes(typeof value) || String(value).length === 0 || String(value).length > 256) throw new Error("Invalid External identity.");
  return String(value);
}

// Only the long-running LPN report may share a WMS tab with a receiving
// lookup. Never overlap two reports, two lookups or a warehouse mutation.
export function inventoryRead(request) {
  const path = request.path.split("?")[0];
  if (request.method === "GET" && /^\/PODWeb\/Receiving\/(GetReceivingTotals|GetReceivingDetails|ShowReceivingDetailLpn)$/.test(path)) return "asn";
  if (request.method === "POST" && request.path === "/PODWeb/CustomReports/CustomReportRun" && request.responseType === "base64") {
    const form = new URLSearchParams(request.body);
    if ([...form].length === 2 && form.get("poCustomReportUid") === "16" && form.get("filterSysID") === "5296") return "report";
  }
  return null;
}

export function inventoryPair(first, second) {
  const a = inventoryRead(first), b = inventoryRead(second);
  return Boolean(a && b && a !== b);
}

// Separate from inventoryRead so staging never overlaps another WMS request.
export function stagingRead(request) {
  if (request.responseType || request.headers["X-Requested-With"] !== "XMLHttpRequest") return false;
  if (request.method === "GET") return Object.keys(request.headers).length === 1 &&
    request.path === "/PODWeb/WarehouseOptions/GetWarehouseRoutes?warehouseUid=162";
  if (request.method !== "POST" || Object.keys(request.headers).length !== 2 ||
    request.headers["Content-Type"] !== "application/x-www-form-urlencoded; charset=UTF-8") return false;
  const form = new URLSearchParams(request.body);
  if (form.get("warehouseUid") !== "162" || !/^\d{4}\/\d{2}\/\d{2}$/.test(form.get("dispatchDate"))) return false;
  if (request.path === "/PODWeb/DeliveryPreparation/GetDeliveryRoutes") return form.size === 2;
  return request.path === "/PODWeb/DeliveryPreparation/GetDeliveryRouteDetailsTree" && form.size === 4 &&
    /^\d+ Routes?$/i.test(form.get("routeNumber")) &&
    ["LinkedDeliverLPNs", "InTransitLPNs", "NotShippedLPNs"].includes(form.get("columnName"));
}
