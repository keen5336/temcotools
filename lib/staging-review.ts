import { createHash } from "node:crypto";
import { isSameWarehouseDay, nextDispatchDay, warehouseCalendarDay } from "./pick-waves-manifest-core";
import { pendingTruck, StagingLaneValidationError, type StagingPlanResult, type StagingLaneRuleState, type WmsWarehouseRoute } from "./staging-lanes-core";

export function nextDispatchDate(now = new Date()) {
  return nextDispatchDay(warehouseCalendarDay(now));
}

export function stagingReadiness(snapshot: {
  manifestDate: string; revision: number; createdAt: Date; lastLoadedAt: Date | null; routeCount: number;
} | null, now = new Date()) {
  if (!snapshot) return null;
  const loaded = snapshot.lastLoadedAt ?? snapshot.createdAt;
  return {
    manifestDate: snapshot.manifestDate, revision: snapshot.revision, routeCount: snapshot.routeCount,
    loadedAt: loaded.toISOString(), fresh: isSameWarehouseDay(loaded, now),
  };
}

export function reviewId(connectionId: string, manifestId: string, lanes: StagingLaneRuleState[], plan: StagingPlanResult) {
  // Bind approval to the exact ordered edits, including intermediate clears and preserved WMS fields.
  return createHash("sha256").update(JSON.stringify([connectionId, manifestId, lanes, plan])).digest("hex");
}

export function requireReviewedPlan(expected: string, actual: string, plan: StagingPlanResult, editor = false) {
  if (!expected || expected !== actual) {
    throw new StagingLaneValidationError("The staging plan changed. Review the latest assignments before approving.");
  }
  if (plan.warnings.length || (!editor && !plan.summary.activeManifestRoutes)) {
    throw new StagingLaneValidationError("Resolve the staging warnings and review the plan again.");
  }
}

export function unverifiedRoutes(plan: StagingPlanResult, current: WmsWarehouseRoute[]) {
  const byUid = new Map(current.map(row => [row.uid, row]));
  return plan.assignments.filter(row => {
    if (pendingTruck(row.routeCode) || row.deferred || row.status === "missing_in_wms") return false;
    const saved = row.wmsUid && byUid.get(row.wmsUid);
    return !saved || saved.routeNumber !== row.routeCode || saved.stagingLocation !== (row.targetLane ?? "");
  }).map(row => row.routeCode);
}
