// Shared by the loader and the app. Keep only API structure, never raw URLs,
// headers, free text, opaque identifiers, filenames or unbounded arrays.
export function debugPath(relayId, path, configured = []) {
  if (typeof path !== "string" || path.length > 220 || !/^\/[a-zA-Z][a-zA-Z0-9_./-]*$/.test(path)) return false;
  if (/(auth|password|identity|signin|signout|login|logout|session|token|credential|secret|profile|account|security|cookie|__relay|\/users?(\/|$)|\/me(\/|$)|\.\.)/i.test(path)) return false;
  if (/\.(?!aspx?$|ashx$|do$|svc$|json$)/i.test(path) || path.split("/").some(p => /\d{4}|[a-zA-Z0-9]{55,}|^[-0-9]/.test(p))) return false;
  const scope = {
    wms: /^\/PODWeb\/[a-z][\w-]*\/[a-z]/i,
    dmp: /^\/api\/dashboard\//i,
    "dmp-sth": /^\/api\/(dmp|mars)\//i,
    routeplanner: /^\/RP\/[a-z]/i,
  };
  return (Object.hasOwn(scope, relayId) && scope[relayId].test(path)) || configured.includes(path);
}

export function debugShape(value, field = "", depth = 0, budget = { left: 65 }) {
  if (--budget.left < 0 || depth > 5) return "[limited]";
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.length ? [debugShape(value[0], "", depth + 1, budget)] : [];
  if (typeof value === "object") {
    const result = Object.create(null);
    for (const key of Object.keys(value).slice(0, 36)) {
      if (budget.left <= 0) break;
      if (!/^[a-zA-Z][a-zA-Z0-9_.[\]-]{0,52}$/.test(key) || /\d{4}|__proto__|prototype|constructor|auth|cookie|token|secret|session|passw|password|csrf|credential|signature|apikey|private|pin$|email|phone|address|contact|name|street|zip|notes?|comment|message|customer(?!order)|driver(?!s?deliver)|ldap|user|serial|barcode|label(s|data)?$|photo|image|base64/i.test(key)) continue;
      result[key] = debugShape(value[key], key, depth + 1, budget);
    }
    return result;
  }
  if (typeof value === "boolean") return value;
  if (/^(page|pageNumber|pageSize|dpi|warehouseUid|deliveryLocation|locationNumber|consignee|state|totalPages|totalRecords|filterSysID|poCustomReportUid)$/i.test(field)
      && /^\d{1,6}$/.test(String(value))) return value;
  if (/^(status|deliveryStatus|shipmentStatus|deliveryType|searchType|latestReservationsOnly|isEdit|success)$/i.test(field)
      && /^(true|false|late|today|tomorrow|aftertomorrow|arrived|unloading|completed|scheduled|cancelled|canceled|ship_to_home|scheduledDeliveryDate|customerOrderNumber|orderNumber|in transit|delivered|loading|placing|pending|processed)$/i.test(String(value))) return value;
  if (["[number]", "[string]", "[limited]", "[binary]", "[omitted]"].includes(value)) return value;
  return typeof value === "number" ? "[number]" : "[string]";
}

export function debugEvent(event, relayId, configured) {
  const int = (v, limit) => Number.isSafeInteger(v) && v >= 0 && v <= limit;
  if (!event || !debugPath(relayId, event.path, configured) ||
      !["GET","HEAD","POST","PUT","PATCH","DELETE"].includes(event.method) ||
      !["fetch","xhr"].includes(event.source) || !int(event.at, 8640000000000000) ||
      !int(event.ms, 3600000) || !int(event.status, 599) ||
      !["json","text","html","xlsx","zip","pdf","binary","empty","other"].includes(event.format) ||
      !["","aborted","timeout","network","pending","omitted","limited"].includes(event.issue)) return null;
  return { at: event.at, source: event.source, method: event.method, path: event.path,
    status: event.status, ms: event.ms, format: event.format, issue: event.issue,
    bytes: int(event.bytes, Number.MAX_SAFE_INTEGER) ? event.bytes : null,
    query: debugShape(event.query), request: debugShape(event.request), response: debugShape(event.response) };
}
