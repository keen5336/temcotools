import { z } from "zod";
import {
  computeStagingPlan, parseDistance, pendingTruck, stagingOperations, StagingLaneValidationError,
  type StagingAssignmentRow, type StagingPlanResult,
} from "./staging-lanes-core";

type Inputs = Parameters<typeof computeStagingPlan>[0];
const moves = z.array(z.object({
  routeCode: z.string().min(1).max(100), lane: z.string().min(1).max(32).nullable(),
}).strict()).max(500);
export type LaneMove = z.infer<typeof moves>[number];

export function parseLayout(value: unknown) {
  if (value === undefined) return undefined; // Existing reviewed plan API
  const result = moves.safeParse(value);
  if (!result.success) throw new StagingLaneValidationError("Invalid layout. Reload the lanes.");
  return result.data;
}

// The tray is a real destination. A swap from the tray parks the displaced route there.
export function moveRoute(rows: StagingAssignmentRow[], code: string, lane: string | null) {
  const source = rows.find(r => r.routeCode === code);
  if (!source || source.targetLane === lane) return rows;
  const occupants = lane ? rows.filter(r => r.targetLane === lane) : [];
  if (occupants.length > 1) throw new StagingLaneValidationError("Move one of the overlapping routes out first.");
  return rows.map(r => r === source ? {...r, targetLane: lane} :
    r === occupants[0] ? {...r, targetLane: source.targetLane} : r);
}

// Keep the reviewed baseline so Undo and Save use the same diff as individual moves.
export function clearBoard(rows: StagingAssignmentRow[]) {
  return rows.map(r => r.targetLane ? {...r, targetLane: null} : r);
}

export function layoutChanges(rows: StagingAssignmentRow[]) {
  return rows.filter(r => r.currentLane !== r.targetLane)
    .map(r => ({routeCode: r.routeCode, lane: r.targetLane}));
}

// Start from ALL Warehouse Routes. A local placeholder can only carry a previously
// saved lane while it has no WMS record. Never substitute a proposal for a WMS value.
export function editorPlan(inputs: Inputs, changes: LaneMove[], arrange = false): StagingPlanResult {
  const {rules, manifestRoutes, previous = [], wmsRoutes = []} = inputs;
  const warehouse = new Map(wmsRoutes.map(w => [w.routeNumber, w]));
  const prior = new Map(previous.map(l => [l.routeId, l]));
  const roster = new Map(manifestRoutes.map(m => [m.routeCode.trim().toUpperCase(), m]));
  const codes = [...new Set([...roster.keys(), ...warehouse.keys()])].filter(Boolean);
  const routes = new Set(codes);
  const allowed = new Set(rules.map(l => l.lane));
  const desired = new Map<string,string | null>();
  for (const {routeCode, lane} of changes) {
    if (!routes.has(routeCode) || desired.has(routeCode) || (lane !== null && !allowed.has(lane)))
      throw new StagingLaneValidationError("Unknown route, repeated move or invalid lane. Reload the lanes.");
    desired.set(routeCode, lane);
  }
  const warnings: string[] = [];
  if (arrange) {
    if (!roster.size) throw new StagingLaneValidationError("Load today's manifest for this dispatch date to auto-arrange.");
    const proposal = computeStagingPlan({...inputs, previous: []});
    warnings.push(...proposal.warnings);
    const kept = wmsRoutes.filter(w => w.stagingLocation && !roster.has(w.routeNumber) &&
      rules.some(r => r.lockedRoute && (r.lockedRoute === w.routeNumber || r.lane === w.stagingLocation)) &&
      !proposal.assignments.some(r => r.routeCode === w.routeNumber && r.status === "clear"));
    if (kept.length) warnings.push("Check publication before clearing these WMS assignments. The manifest and board do not confirm they are inactive. " +
      kept.map(w => w.routeNumber + " at " + w.stagingLocation).join(", "));
    for (const row of proposal.assignments) {
      if (row.deferred || row.status === "overflow") {
        if (row.deferred) warnings.push(row.routeCode + " stayed in place. " + row.deferred + ".");
        continue;
      }
      if (routes.has(row.routeCode) && (row.onManifest || row.status === "clear"))
        desired.set(row.routeCode, row.targetLane);
    }
  }
  const links: StagingPlanResult["links"] = [];
  const assignments = codes.map((routeCode): StagingAssignmentRow => {
    const m = roster.get(routeCode);
    const routeId = m?.routeId?.trim();
    const old = routeId ? prior.get(routeId) : undefined;
    const w = pendingTruck(routeCode) ? undefined : warehouse.get(routeCode);
    const currentLane = w ? w.stagingLocation || null : old?.lane || null;
    const targetLane = desired.has(routeCode) ? desired.get(routeCode)! : currentLane;
    if (routeId) {
      const num = m?.resourceKey?.match(/3PLShakopee_(\d+)/i)?.[1];
      links.push({routeId, routeCode, lane: targetLane ?? "", exact: true,
        truck: pendingTruck(routeCode) ? routeCode : old?.truck ?? (num ? "TRUCK-" + num : null),
        previousLane: old?.lane ?? null, previousCode: old?.routeCode ?? null});
    }
    return {routeCode, driverName: m?.driverName || w?.driverName || null, distanceKm: parseDistance(m?.totalDistance),
      onManifest: !!m, locked: false, currentLane, targetLane, wmsUid: w?.uid ?? null,
      status: !w ? "missing_in_wms" : targetLane === currentLane ? "unchanged" : !targetLane ? "clear" : currentLane ? "move" : "assign"};
  });
  const occupied = new Map<string,string>();
  for (const row of assignments) {
    if (!row.targetLane) continue;
    const holder = occupied.get(row.targetLane);
    if (holder) warnings.push(holder + " and " + row.routeCode + " share " + row.targetLane + ". Move one before saving.");
    occupied.set(row.targetLane, row.routeCode);
  }
  const ids = new Set(links.map(l => l.routeId));
  if (ids.size !== manifestRoutes.length || roster.size !== manifestRoutes.length)
    warnings.push("Missing or duplicate manifest route or ID. Reload the manifest before saving.");
  const targets = new Map(assignments.map(r => [r.routeCode, r.targetLane]));
  const changedCount = layoutChanges(assignments).length;
  return {
    assignments, links, removed: previous.filter(r => !ids.has(r.routeId)),
    pending: codes.filter(pendingTruck).length, warnings, doorZones: {}, openLaneOrder: [],
    wmsOperations: stagingOperations(wmsRoutes, assignments, targets),
    summary: {activeManifestRoutes: roster.size, lockedCount: 0, dynamicAssignedCount: 0,
      clearedCount: assignments.filter(r => r.status === "clear").length, changedCount,
      unchangedCount: assignments.length - changedCount, overflowCount: 0},
  };
}

// For this exact manifest only, consumers must not reflow a manually cleared
// slot or a one-day override through the normal lock and zone rules.
export function dispatchLayout(inputs: Inputs, sameManifest: boolean) {
  if (!sameManifest || !inputs.previous?.length || !inputs.previous.every(r => r.exact) || inputs.edits?.length)
    return computeStagingPlan(inputs);
  const plan = editorPlan(inputs, []);
  for (const r of plan.assignments) {
    if (!r.targetLane) plan.warnings.push(r.routeCode + " has no lane. Assign it in Set Staging Lanes.");
  }
  return plan;
}

export function manualBoardIssues(rows: StagingAssignmentRow[], lanes: Record<string, string>) {
  return rows.flatMap(r => (r.currentLane !== r.targetLane || Object.hasOwn(lanes, r.routeCode)) && lanes[r.routeCode] !== (r.targetLane ?? "")
    ? [r.routeCode + " · Dispatch Board " + (lanes[r.routeCode] === undefined ? "unpublished" : lanes[r.routeCode] || "No Loc") +
      " · Warehouse Routes " + (r.targetLane || "unassigned")] : []);
}
