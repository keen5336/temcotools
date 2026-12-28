import type { Prisma } from "@prisma/client";
import type { ManifestRouteSummary } from "./manifests-core";
import { isSameWarehouseDay } from "./pick-waves-manifest-core";
import { dispatchLayout } from "./staging-editor";
import { pendingTruck, stagingConfig, StagingLaneValidationError, type DispatchLane, type StagingEdit, type StagingPlanResult } from "./staging-lanes-core";
import { requireReviewedPlan, reviewId } from "./staging-review";

type Tx = Prisma.TransactionClient;
type Source = { id: string; routesJson: Prisma.JsonValue };

export async function savedDispatch(tx: Tx, dispatchDate: string) {
  const row = await tx.dispatchStaging.findFirst({ where: { dispatchDate }, orderBy: { revision: "desc" } });
  return {
    revision: row?.revision ?? 0,
    manifestId: row?.manifestId,
    assignments: (row?.assignments ?? []) as DispatchLane[],
  };
}

// A board-derived SH belongs to the reviewed snapshot and Route Planner ID.
// A later published manifest always supplies its own route code.
export function approvedRoutes(routes: readonly ManifestRouteSummary[], id: string, saved: Awaited<ReturnType<typeof savedDispatch>>) {
  return routes.map(r => {
    if (id !== saved.manifestId || !pendingTruck(r.routeCode)) return r;
    const match = saved.assignments.find(a => a.routeId === r.routeId && a.truck === r.routeCode && /^SH\d+$/.test(a.routeCode));
    return match ? {...r, routeCode: match.routeCode} : r;
  });
}

export async function dispatchPlan(tx: Tx, dispatchDate: string, manifest: Source, edits?: StagingEdit[]) {
  const [saved, config, rules] = await Promise.all([
    savedDispatch(tx, dispatchDate),
    tx.stagingLaneConfig.findUnique({ where: { id: "default" } }),
    tx.stagingLaneRule.findMany({ orderBy: [{ door: "asc" }, { letter: "asc" }, { lane: "asc" }] }),
  ]);
  const raw = Array.isArray(manifest.routesJson) ? manifest.routesJson as ManifestRouteSummary[] : [];
  const routes = approvedRoutes(raw, manifest.id, saved);
  const aliases = Object.fromEntries(routes.flatMap((r,i) => r.routeCode !== raw[i].routeCode ? [[raw[i].routeCode, r.routeCode]] : [])) as Record<string,string>;
  const plan = dispatchLayout({
    config: stagingConfig(config), rules, edits, previous: saved.assignments,
    manifestRoutes: routes,
  }, saved.manifestId === manifest.id);
  const current = saved.manifestId === manifest.id && !plan.removed.length && !plan.warnings.length &&
    plan.links.every(l => l.lane === l.previousLane && l.routeCode === l.previousCode);
  return {
    plan, saved, current, aliases,
    reviewId: reviewId("local:" + dispatchDate + ":" + saved.revision, manifest.id, rules, plan),
  };
}

// Called inside the same transaction as a wave or audit, or from the separate
// local approval action. A concurrent approval cannot replace a reviewed plan.
export async function saveTruckPlan(tx: Tx, dispatchDate: string, token: string, userId: string, edits?: StagingEdit[]) {
  const latest = await tx.routeManifestSnapshot.findFirst({
    where: { manifestDate: dispatchDate }, orderBy: { revision: "desc" },
    select: { id: true, routesJson: true, lastLoadedAt: true, createdAt: true },
  });
  if (!latest || !isSameWarehouseDay(latest.lastLoadedAt ?? latest.createdAt))
    throw new StagingLaneValidationError("Reload the manifest and check staging again.");
  const { plan, saved, current, reviewId: actual } = await dispatchPlan(tx, dispatchDate, latest, edits);
  requireReviewedPlan(token, actual, plan);
  if (!plan.pending || plan.links.length !== plan.summary.activeManifestRoutes)
    throw new StagingLaneValidationError("The truck list changed. Review staging again.");
  if (current) return saved.revision;
  return recordDispatch(tx, dispatchDate, latest.id, plan, saved.revision, userId);
}

export async function recordDispatch(tx: Tx, dispatchDate: string, manifestId: string, plan: StagingPlanResult, previous: number, userId: string) {
  const revision = previous + 1;
  const result = await tx.dispatchStaging.createMany({
    data: [{
      dispatchDate, revision, manifestId, savedBy: userId,
      assignments: plan.links.map(({ routeId, routeCode, truck, lane, manual = false, exact = false }) => ({ routeId, routeCode, truck, lane, manual, exact })),
    }],
    skipDuplicates: true,
  });
  if (!result.count) throw new StagingLaneValidationError("Another plan was saved. Refresh staging.");
  return revision;
}
