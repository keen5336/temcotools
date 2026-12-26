import { readWmsLane, pendingTruck, StagingLaneValidationError, type StagingPlanResult, type WmsWarehouseRoute } from "./staging-lanes-core";

type Row = Record<string, unknown>;
type Item = {routeCode: string; customerOrderNumber: string};
type Reader = (operation: string, input: Record<string, string>) => Promise<unknown>;
const clean = (v: unknown) => String(v ?? "").trim().toUpperCase();
const columns = ["LinkedDeliverLPNs", "InTransitLPNs", "NotShippedLPNs"];
export type Board = {
  lanes: Record<string, string>;
  matches: {truck: string; code: string; count: number}[];
  issues: string[];
};

async function rows(read: Reader, op: string, input: Record<string, string>): Promise<Row[]> {
  const r = await read(op, input) as {ok?: boolean; status?: number; body?: string};
  if (r?.ok && (!r.status || (r.status >= 200 && r.status < 300)) && r.body) {
    try {
      const data = JSON.parse(r.body);
      if (data?.Success === true && Array.isArray(data.Data) &&
          data.Data.every((v: unknown) => v && typeof v === "object")) return data.Data;
    } catch { /* Do not expose response bodies in the workflow. */ }
  }
  throw new StagingLaneValidationError("Could not read the WMS Dispatch Board. Check the connected WMS tab and try again.");
}

function group(map: Map<string, Set<string>>, key: string, value: string) {
  if (!map.has(key)) map.set(key, new Set());
  map.get(key)!.add(value);
}

export async function readBoard(date: string, codes: string[], items: Item[], read: Reader): Promise<Board> {
  const dispatchDate = date.replaceAll("-", "/");
  const list = await rows(read, "get_delivery_routes", {dispatchDate});
  const routes = new Map<string,string>();
  let total: Row | undefined;
  for (const row of list) {
    const code = clean(row.RouteNumber);
    if (/^\d+ ROUTES?$/.test(code) || /^TOTALS?:?$/.test(clean(row.Equipment))) {
      total = row;
      continue;
    }
    if (code === "-NO ROUTE-") continue;
    if (!code || routes.has(code)) throw new StagingLaneValidationError("Blank or duplicate Dispatch Board route. Check WMS before staging.");
    const lane = readWmsLane({ LoadLocation: row.LoadLocation });
    routes.set(code, lane === "NO LOC" ? "" : lane);
  }
  const board: Board = {lanes: Object.fromEntries([...routes].sort()), matches: [], issues: []};
  const trucks = codes.filter(pendingTruck);
  if (!trucks.length || ![...routes.keys()].some(c => !codes.includes(c))) return board;
  // Never guess from a truck number or a shared order. Check every populated
  // group, including not-shipped lines without an LPN.
  if (!total?.RouteNumber || columns.some(c => total![c] == null || !Number.isFinite(Number(total![c])))) {
    board.issues.push("WMS did not return complete route totals. Truck matching is pending.");
    return board;
  }
  const owners = new Map<string, Set<string>>();
  for (const i of items) if (clean(i.customerOrderNumber)) group(owners, clean(i.customerOrderNumber), clean(i.routeCode));
  const evidence = new Map<string, Set<string>>();
  const claimants = new Map<string, Set<string>>();
  const orders = new Map<string, Set<string>>();
  for (const columnName of columns) {
    if (Number(total[columnName]) <= 0) continue;
    const detail = await rows(read, "get_delivery_route_details_tree", {
      dispatchDate, routeNumber: String(total.RouteNumber).trim(), columnName,
    });
    if (!detail.some(r => clean(r.PartNumber))) {
      board.issues.push("Incomplete WMS order details. Truck matching is pending.");
      return board;
    }
    for (const row of detail) {
      const order = clean(row.Order), code = clean(row.Route);
      const owner = owners.get(order);
      if (!clean(row.PartNumber) || !owner || owner.size !== 1 || !code || code === "-NO ROUTE-") continue;
      const [truck] = owner;
      group(claimants, code, truck);
      group(evidence, truck, code);
      group(orders, truck, order);
    }
  }
  for (const truck of trucks) {
    const candidates = evidence.get(truck);
    const count = orders.get(truck)?.size ?? 0;
    if (candidates?.size !== 1 || count < 2) continue;
    const [code] = candidates;
    if (/^SH\d+$/.test(code) && routes.has(code) && !codes.includes(code) && claimants.get(code)?.size === 1)
      board.matches.push({truck, code, count});
  }
  return board;
}

export function boardIssues(plan: StagingPlanResult, board: Board, warehouse: WmsWarehouseRoute[]) {
  const issues = [...board.issues];
  const active = new Set(plan.assignments.filter(r => r.onManifest).map(r => r.routeCode));
  for (const row of plan.assignments) {
    const code = row.routeCode;
    if (!row.onManifest) continue;
    if (pendingTruck(code)) {
      issues.push(code + " · SH?? · No unique order match. Its lane stays in TemcoTools.");
      continue;
    }
    if (row.status === "missing_in_wms") issues.push(code + " is missing from Warehouse Routes.");
    if (row.deferred) issues.push(code + " deferred · " + row.deferred);
    const actual = board.lanes[code];
    if (actual === undefined) issues.push(code + " is missing from the Dispatch Board. Check publication.");
    else if (!actual || actual !== row.targetLane)
      issues.push(code + " · Board " + (actual || "No Loc") + " → planned " + (row.targetLane || "unassigned"));
    for (const other of warehouse) {
      if (other.routeNumber !== code && other.stagingLocation === row.targetLane)
        issues.push(other.routeNumber + " holds " + row.targetLane + " in Warehouse Routes, planned for " + code + ".");
    }
  }
  for (const code of Object.keys(board.lanes)) if (!active.has(code)) issues.push(code + " is on the Dispatch Board only. Check the manifest.");
  return issues;
}
