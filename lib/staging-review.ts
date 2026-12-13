import { createHash } from "node:crypto";
import { isSameWarehouseDay, warehouseCalendarDay } from "./pick-waves-manifest-core";
import { StagingLaneValidationError, type StagingPlanResult, type StagingLaneRuleState, type WmsWarehouseRoute } from "./staging-lanes-core";

export function nextDispatchDate(now = new Date()) {
  const day = new Date(warehouseCalendarDay(now) + "T00:00:00Z");
  day.setUTCDate(day.getUTCDate() + 1);
  return day.toISOString().slice(0, 10);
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

export function requireReviewedPlan(expected: string, actual: string, plan: StagingPlanResult) {
  if (!expected || expected !== actual) {
    throw new StagingLaneValidationError("The staging plan changed. Review the latest assignments before approving.");
  }
  if (plan.warnings.length || !plan.summary.activeManifestRoutes) {
    throw new StagingLaneValidationError("Resolve the staging warnings and review the plan again.");
  }
}

export function unverifiedRoutes(plan: StagingPlanResult, current: WmsWarehouseRoute[]) {
  const byUid = new Map(current.map(row => [row.uid, row]));
  return plan.assignments.filter(row => {
    const saved = row.wmsUid && byUid.get(row.wmsUid);
    return !saved || saved.routeNumber !== row.routeCode || saved.stagingLocation !== (row.targetLane ?? "");
  }).map(row => row.routeCode);
}
