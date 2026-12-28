// Shared by the loader and the app. Keep structure and allowlisted operations, never raw URLs,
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

// Restrict extra operational values to the return workflow. Both the browser
// and the recording store apply this same policy, including to nested rows.
export function isReturnDebugPath(relayId, path) {
  return relayId === "wms" && /^\/PODWeb\/(?:RouteReconcile\/|ConfirmStopOutcomes\/|CheckInOutDriver\/(?:GetCheckInOutDriver|CanPerformUnloadCheckInOut|UnloadCheckIn|UnloadCheckOut)$)/i.test(path);
}

const returnDebugStates = new Set([
  "open", "closed", "pending", "in progress", "not started", "ready", "new", "active", "complete", "completed",
  "incomplete", "partial", "partially completed", "cancelled", "canceled", "failed", "exception", "exceptions",
  "route open", "route closed", "route complete", "route completed", "delivery prep", "routed", "not routed",
  "ml departed", "ml returned", "ml arrived", "departed", "dispatched", "arrived", "in transit", "on route",
  "out for delivery", "en route", "return", "returned", "returning", "back at warehouse", "returned to warehouse",
  "loading", "loaded", "unloading", "unloaded", "check in", "check out", "checked in", "checked out",
  "not checked in", "unload check in", "unload check out", "unload checked in", "unload checked out",
  "reconcile", "reconciled", "not reconciled", "unreconciled", "partially reconciled", "fully reconciled",
  "ready to reconcile", "pending reconciliation", "reconciling", "reconcile complete", "reconciliation complete",
  "delivery", "deliver", "delivered", "not delivered", "partial delivery", "partially delivered",
  "pick up", "pickup", "picked up", "service", "additional service", "additional services", "install", "exchange",
  "refused", "refusal", "delivery refused", "pickup refused", "pick up refused", "service refused",
  "missed", "missed stop", "missed with attempt", "missed without attempt", "attempted", "not attempted",
  "skipped", "rescheduled", "accepted", "confirmed", "successful", "success", "done", "none", "n/a",
]);

function returnDebugValue(value, field) {
  const text = String(value);
  if (/^(pocdl_Uid|CarrierDispatchLegUid|PO_AllocationDetailId)$/i.test(field) && /^\d{1,12}$/.test(text)) return value;
  if (/^(open|includeRoutesExpectedAfterToday|isRouteReconcile)$/i.test(field) && /^(true|false|0|1)$/i.test(text)) return value;
  if (/^(Stops|Missed|Skipped|Completed|Remaining|PickedUpPieces|ToPickUpPieces|DeliveredPieces|ToDeliverPieces|ReconciledPieces|BalanceToReconcile|ExpectedPiecesToReconcile|Qty|QtyCount|Quantity|PickUpRefused|ServiceRefused|DeliveryRefused|PickUpCompleted|ServiceCompleted|DeliveryCompleted|ServiceAdditional)$/i.test(field)
      && /^-?\d{1,5}(?:\.0{1,3})?$/.test(text)) return value;
  if (/^(ReturnDate|EndUnloadDate|StartUnloadDate|ClosedDateTimeStr)$/i.test(field)
      && /^(?:20\d{2}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]20\d{2})(?:[T ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d{1,7})?)?(?:Z|[+-]\d\d:\d\d| [AP]M)?)?$/i.test(text)) return value;
  if (/^(RouteStatus|ReconcileStatus|StopStatus|Action|Outcome|Status)$/i.test(field) && text.length <= 48) {
    if (/^\d{1,3}$/.test(text)) return value;
    const state = text.trim().replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[ _-]+/g, " ").toLowerCase();
    if (/^\d{1,4} open stops?$/.test(state)) return text.trim();
    if (returnDebugStates.has(state)) return text.trim();
  }
}

export function debugFields(value, relayId, path) {
  return debugShape(value, "", 0, { left: 65, returns: isReturnDebugPath(relayId, path) });
}

export function debugShape(value, field = "", depth = 0, budget = { left: 65 }) {
  if (--budget.left < 0 || depth > 5) return "[limited]";
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.length ? [debugShape(value[0], "", depth + 1, budget)] : [];
  if (typeof value === "object") {
    const result = Object.create(null);
    for (const key of Object.keys(value).slice(0, 36)) {
      if (budget.left <= 0) break;
      // A required driver parameter was previously indistinguishable from an
      // omitted field. Preserve presence only, including on the second pass.
      if (/^(pocd_DriverName|DriverName|Driver)$/i.test(key)) {
        result[key] = "[masked]";
        budget.left--;
        continue;
      }
      if (!/^[a-zA-Z][a-zA-Z0-9_.[\]-]{0,52}$/.test(key) || /\d{4}|__proto__|prototype|constructor|auth|cookie|token|secret|session|passw|password|csrf|credential|signature|apikey|private|pin$|email|phone|address|contact|name|street|zip|notes?|comment|message|customer(?!order)|driver(?!s?deliver)|ldap|user|serial|barcode|label(s|data)?$|photo|image|base64/i.test(key)) continue;
      result[key] = debugShape(value[key], key, depth + 1, budget);
    }
    return result;
  }
  if (typeof value === "boolean") return value;
  if (budget.returns) {
    const allowed = returnDebugValue(value, field);
    if (allowed !== undefined) return allowed;
  }
  // Only named operational fields. Never relax general customer/order IDs,
  // arbitrary UIDs, credentials or free text.
  if (/^(pocd_uid|pocde_uid|loadingDockUid|PO_LoadingDock_UID|warehouseRouteUid|shipmentImportUid|deliveryId)$/i.test(field)
      && /^\d{1,12}$/.test(String(value))) return value;
  if (/^(dispatchDate|deliveryDate|scheduledDeliveryDate|receivedDate|eta|dateRequested)$/i.test(field)
      && /^(?:20\d{2}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]20\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,7})?)?(?:Z|[+-]\d\d:\d\d)?)?$/.test(String(value))) return value;
  if (/^(checkIn|checkOut|hideCheckOuted|hasCheckInDate|hasCheckOutDate|show|isEdit|forcedDelivery|latestReservationsOnly)$/i.test(field)
      && /^(true|false|0|1)$/i.test(String(value))) return value;
  if (/^RouteNumber$/i.test(field) && /^(?:SH\d{1,3}|TRUCK-\d{1,3}|-NO ROUTE-)$/i.test(String(value))) return value;
  if (/^(LoadLocation|StagingLocation)$/i.test(field) && /^STG-\d{1,2}-[A-E]$/i.test(String(value))) return value;
  if (/^(page|pageNumber|pageSize|dpi|warehouseUid|deliveryLocation|locationNumber|consignee|state|totalPages|totalRecords|filterSysID|poCustomReportUid)$/i.test(field)
      && /^\d{1,6}$/.test(String(value))) return value;
  if (/^(status|deliveryStatus|shipmentStatus|deliveryType|searchType|latestReservationsOnly|isEdit|success)$/i.test(field)
      && /^(true|false|late|today|tomorrow|aftertomorrow|arrived|unloading|completed|scheduled|cancelled|canceled|ship_to_home|scheduledDeliveryDate|customerOrderNumber|orderNumber|in transit|delivered|loading|placing|pending|processed|delivery prep|checked-in|checked-out|ml departed|route closed|not routed|staging|staged|loaded|picking|received)$/i.test(String(value))) return value;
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
    query: debugFields(event.query, relayId, event.path), request: debugFields(event.request, relayId, event.path),
    response: debugFields(event.response, relayId, event.path) };
}
