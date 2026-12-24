import { compareLanes, computePercent, matchFinalsLines, UNASSIGNED_LANE, type FinalsManifestSourceItem, type FinalsItemLike } from "./finals-core";

type InventoryStatus = { orderNumber: string; sku: string; lpn: string; status: string; reportPending?: boolean };
type BoardItem = Pick<FinalsItemLike, "id" | "lane" | "routeCode" | "stopNumber" | "driverName" | "customerOrderNumber" |
  "sku" | "description" | "lpn" | "inventoryStatus" | "finalizedAt" | "finalizedMethod" | "removedInAmendment">;

export type BoardLine = {
  manifestItemId: string | null;
  check?: FinalsItemLike;
  missingQty: number;
  reportPending: boolean;
  stop: number;
  order: string;
  manifestSku: string;
  description: string;
  item: BoardItem | null;
  status: string | null;
  newMatches: { lpn: string; status: string }[];
};

function key(value: string) {
  return value.trim().toUpperCase();
}

type BoardSource = FinalsManifestSourceItem & { id?: string };

export function finalsBoardRoutes(manifest: BoardSource[], items: BoardItem[], inventory: InventoryStatus[], checks: FinalsItemLike[] = []) {
  const active = items.filter(item => item.removedInAmendment === null && item.lpn).sort((a,b) => a.lpn.localeCompare(b.lpn));
  const byLpn = new Map(inventory.map(row => [key(row.lpn), row]));
  // Reconstruct coverage only against the locked Final. A later sync can
  // change a displayed status, but can never substitute a different LPN.
  const links = matchFinalsLines(manifest, active.map(item => ({ ...item, orderNumber: item.customerOrderNumber })),
    (line, item) => key(item.routeCode) === key(line.routeCode) && item.stopNumber === line.stopNumber);
  // Show new candidates on excluded lines for amendment review only.
  const saved = new Set(active.map(item => key(item.lpn)));
  const available = inventory.filter(row => !saved.has(key(row.lpn)));
  const gaps = manifest.map((line, i) => Math.max(0, line.qty - links[i].length));
  const additions = matchFinalsLines(manifest.map((line, i) => ({
    ...line, qty: gaps[i], isServiceOrAccessory: line.isServiceOrAccessory || !gaps[i],
  })), available, () => true);
  const routes = new Map<string, { driver: string | null; lines: BoardLine[] }>();
  const linked = new Set<string>();
  function append(source: Pick<BoardSource, "id" | "routeCode" | "driverName" | "stopNumber" | "sku" | "description" | "customerOrderNumber">, item: BoardItem | null, candidates: InventoryStatus[] = [], missingQty = 0) {
    const route = key(source.routeCode);
    const group = routes.get(route) ?? { driver: source.driverName, lines: [] };
    group.driver ||= source.driverName;
    const latest = item && byLpn.get(key(item.lpn));
    const same = item && latest && key(latest.orderNumber) === key(item.customerOrderNumber) && key(latest.sku) === key(item.sku);
    group.lines.push({
      check: item ? undefined : checks.find(c => c.manifestCheck?.manifestItemId === source.id),
      manifestItemId: item ? null : source.id ?? null, missingQty, reportPending: !!(same && latest?.reportPending),
      order: source.customerOrderNumber, stop: source.stopNumber, manifestSku: source.sku,
      newMatches: candidates.map(({ lpn, status }) => ({ lpn, status })),
      description: source.description || item?.description || "", item, status: same ? latest.status || null : null,
    });
    if (item) linked.add(item.id);
    routes.set(route, group);
  }

  manifest.forEach((line, index) => {
    if (line.isServiceOrAccessory) return;
    if (gaps[index]) append(line, null, additions[index], gaps[index]);
    for (const item of links[index]) append(line, item);
  });
  // Older reports can retain a moved LPN with different order metadata.
  for (const item of active) if (!linked.has(item.id)) append(item, item);

  return [...routes].map(([route, { driver, lines }]) => {
    lines.sort((a, b) => a.stop - b.stop || a.order.localeCompare(b.order) || a.manifestSku.localeCompare(b.manifestSku));
    const rows = lines.flatMap(line => line.item ? [line.item] : line.check ? [line.check] : []);
    const lanes = [...new Set(rows.map(item => item.lane))].sort(compareLanes);
    const done = rows.filter(item => item.finalizedAt).length;
    const manual = rows.filter(item => item.finalizedAt && item.finalizedMethod === "manual_ui").length;
    const missing = lines.filter(line => !line.item && !line.check?.finalizedAt).length;
    const unknown = lines.filter(line => line.item && !line.status).length;
    const needsReview = missing > 0 || unknown > 0 || lanes.includes(UNASSIGNED_LANE);
    const statuses = new Map<string, number>();
    for (const line of lines) {
      if (line.status) statuses.set(line.status, (statuses.get(line.status) ?? 0) + 1);
    }
    return {
      route, driver, lanes, lines, stops: new Set(lines.map(line => line.stop)).size, total: lines.length,
      done, manual, missing, unknown, statuses: [...statuses.entries()], remaining: lines.length - done,
      percent: computePercent(done, lines.length),
      state: needsReview ? "Review" : done === lines.length ? "Complete" : done ? "In progress" : "Not started",
    };
  }).sort((a, b) => a.route.localeCompare(b.route, "en", { numeric: true }));
}
