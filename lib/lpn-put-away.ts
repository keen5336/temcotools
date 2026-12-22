import { matchFinalsLines, type FinalsManifestSourceItem } from "./finals-core";

export type StagingLine = Pick<
  FinalsManifestSourceItem,
  "routeCode" | "customerOrderNumber" | "sku" | "description" | "qty" | "isServiceOrAccessory"
> & { lpn: string | null };
type Receipt = { lpn: string; orderNumber: string; sku: string };
const key = (s: string) => s.trim().toUpperCase();

export function putAwayList<T extends Receipt>(
  rows: readonly T[],
  lines: readonly StagingLine[],
  showStaging: boolean,
) {
  const unique = new Map<string, T>();
  for (const row of rows) {
    const lpn = key(row.lpn);
    if (lpn && !unique.has(lpn)) unique.set(lpn, row);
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
    .filter((r) => !routes.has(key(r.lpn)))
    .sort((a, b) => a.lpn.localeCompare(b.lpn));
  const matches = matchFinalsLines(remaining, candidates, () => true);
  matches.forEach((group, i) => {
    for (const row of group) routes.set(key(row.lpn), remaining[i].routeCode || "Staging");
  });
  const all = [...unique].map(([id, row]) => ({ ...row, stagingRoute: routes.get(id) }));
  const putAway = all.filter((r) => !r.stagingRoute);
  return { rows: showStaging ? all : putAway, staged: all.length - putAway.length, total: all.length };
}
