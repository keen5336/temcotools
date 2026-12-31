import { matchFinalsLines, type FinalsManifestSourceItem } from "./finals-core";
import { nextDispatchDay } from "./pick-waves-manifest-core";
import { parseLookup } from "./dmp-core";

export class PutAwayDateError extends Error {}

export function putAwayDispatch(received: string, audit?: string | null, override?: string) {
  if (override) {
    const day = parseLookup("date", override)?.query;
    if (!day || day < received) throw new PutAwayDateError("Choose a dispatch date on or after the receipt date.");
    return { dispatchDate: day, dispatchSource: "manual" as const };
  }
  const day = parseLookup("date", audit)?.query;
  if (day && day >= received) return { dispatchDate: day, dispatchSource: "audit" as const };
  return { dispatchDate: nextDispatchDay(received), dispatchSource: "calendar" as const };
}

export type StagingLine = Pick<
  FinalsManifestSourceItem,
  "routeCode" | "customerOrderNumber" | "sku" | "description" | "qty" | "isServiceOrAccessory"
> & { lpn: string | null };
type Receipt = { lpn: string; orderNumber: string; sku: string; status: string };
const key = (s: string) => s.trim().toUpperCase();

export function putAwayList<T extends Receipt>(
  rows: readonly T[],
  lines: readonly StagingLine[],
) {
  const unique = new Map<string, T>();
  for (const row of rows) {
    const lpn = key(row.lpn);
    if (!lpn) continue;
    const previous = unique.get(lpn);
    // A conflicting duplicate in a workbook must never generate a put-away barcode.
    if (previous && key(previous.status) !== key(row.status)) unique.set(lpn, { ...row, status: "Conflict" });
    else if (!previous) unique.set(lpn, row);
  }
  const routes = new Map<string, string>();
  const remaining: StagingLine[] = [];
  for (const line of lines) {
    if (line.isServiceOrAccessory) continue;
    const lpn = key(line.lpn ?? "");
    // An explicit LPN consumes a slot even if it arrived on another day.
    if (lpn) routes.set(lpn, line.routeCode || "Staging");
    const qty = Math.max(line.qty, 1) - (lpn ? 1 : 0);
    if (qty > 0) remaining.push({ ...line, qty });
  }
  // Match the same way as Finals. Reserve exact SKUs before model numbers,
  // use each label once, and never exclude an entire multi-item order.
  const candidates = [...unique.values()]
    .filter((r) => !routes.has(key(r.lpn)) && ["SHIPPING", "PLACING"].includes(key(r.status)))
    // A shipping unit already accounts for a slot before an identical spare.
    .sort((a, b) => Number(key(a.status) === "PLACING") - Number(key(b.status) === "PLACING")
      || a.lpn.localeCompare(b.lpn));
  const matches = matchFinalsLines(remaining, candidates, () => true);
  matches.forEach((group, i) => {
    for (const row of group) routes.set(key(row.lpn), remaining[i].routeCode || "Staging");
  });
  const pending: T[] = [];
  const stagingRows: (T & { stagingRoute: string })[] = [];
  let putAway = 0, other = 0;
  for (const [id, row] of unique) {
    const status = key(row.status);
    const route = routes.get(id);
    if (status === "PICK WAIT" || status === "PUT AWAY") putAway++;
    else if (status === "SHIPPING" || (status === "PLACING" && route)) {
      stagingRows.push({ ...row, stagingRoute: route || "WMS shipping only" });
    } else if (status === "PLACING") pending.push(row);
    else other++;
  }
  return {
    rows: pending,
    stagingRows,
    counts: { received: unique.size, staging: stagingRows.length, putAway, remaining: pending.length, other },
  };
}
