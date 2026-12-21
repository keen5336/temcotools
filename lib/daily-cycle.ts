import type { Prisma } from "@prisma/client";
import { prisma } from "./db/warehouse";
import { nextDispatchDay, warehouseCalendarDay } from "./pick-waves-manifest-core";
import { reconciliationProgress } from "./property-reviews";
import { previewAudit } from "./property-audit";

const audit = "/tools/inventory-audit";
const walkLink = (id: string) => audit + "?id=" + encodeURIComponent(id);
type Tx = Prisma.TransactionClient;
type Plan = Awaited<ReturnType<typeof previewAudit>>;
type Step = { name: string; done: boolean; detail: string; at: string | null; href: string };
type Phase = { name: string; steps: Step[] };

// One completed milestone per check. Scan volume isn't a measure of warehouse coverage.
export function cycleProgress(phases: Phase[]) {
  const steps = phases.flatMap((phase) => phase.steps);
  const done = steps.filter((step) => step.done).length;
  return {
    phases,
    done,
    total: steps.length,
    percent: steps.length ? Math.round((100 * done) / steps.length) : 0,
  };
}

async function readCycle(tx: Tx, day: string) {
  const latest = await tx.propertyAudit.findFirst({
    where: { mode: "walk" },
    orderBy: { startedAt: "desc" },
    select: {
      id: true,
      active: true,
      startedAt: true,
      startedBy: true,
      finishedAt: true,
      finishedBy: true,
      sources: true,
      dispatchDate: true,
    },
  });
  // A Saturday count closed on Monday still belongs to Saturday.
  const walk = latest && warehouseCalendarDay(latest.startedAt) === day ? latest : null;
  const earlier = !walk && latest?.active ? latest : null;
  const partial = await tx.propertyAudit.findFirst({
    where: { mode: "recovery" },
    orderBy: { startedAt: "desc" },
    select: { id: true, startedAt: true },
  });
  const recovery = partial && warehouseCalendarDay(partial.startedAt) === day ? partial : null;
  const dispatch = walk?.dispatchDate ?? nextDispatchDay(day);
  // Once a walk starts, its source snapshot survives later refreshes and date changes.
  const plan = walk ? null : await previewAudit(dispatch, tx);
  const s = plan?.sources ?? (walk!.sources as Plan["sources"]);
  const [inventory, manifest, appliances, shipping, scans] = await Promise.all([
    s.inventoryId &&
      tx.wmsInventorySync.findUnique({ where: { id: s.inventoryId }, select: { syncedByUserId: true } }),
    s.manifestId &&
      tx.routeManifestSnapshot.findUnique({
        where: { id: s.manifestId },
        select: { createdByUserId: true, createdAt: true },
      }),
    s.dmpId && tx.dmpSync.findUnique({ where: { id: s.dmpId }, select: { userId: true } }),
    s.sthId && tx.sthSync.findUnique({ where: { id: s.sthId }, select: { userId: true } }),
    tx.propertyObservation.groupBy({
      by: ["auditId", "operatorId"],
      where: { auditId: { in: [walk, recovery].flatMap((run) => (run ? [run.id] : [])) } },
      _count: true,
    }),
  ]);
  // Identical re-uploads record a time only. Never credit the original author for a later reload.
  const originalLoad = manifest && manifest.createdAt.toISOString() === s.loadedAt;
  const actors = [
    inventory && inventory.syncedByUserId,
    manifest && manifest.createdByUserId,
    appliances && appliances.userId,
    shipping && shipping.userId,
    walk?.startedBy,
    walk?.finishedBy,
    ...scans.map((row) => row.operatorId),
  ];
  const people = await tx.user.findMany({
    where: { id: { in: [...new Set(actors.filter((id): id is string => !!id))] } },
    select: { id: true, displayName: true },
  });
  const names = new Map(people.map((u) => [u.id, u.displayName]));
  const by = (id?: string | null) => (id && names.get(id)) || "Operator unavailable";
  function activity(id: string) {
    const group = scans.filter((row) => row.auditId === id);
    return {
      count: group.reduce((n, row) => n + row._count, 0),
      operators: group.map((row) => by(row.operatorId)).sort(),
    };
  }
  const live = walk ? activity(walk.id) : null;
  const detail = walk ? walkLink(walk.id) : audit;
  const steps: Step[] = [];
  function check(
    name: string,
    done: boolean,
    who: string,
    at: string | null,
    href: string,
    pending = "Pending",
  ) {
    steps.push({ name, done, detail: done ? who : pending, at: done ? at : null, href });
  }
  check(
    "WMS inventory",
    plan?.inventoryReady ?? !!s.inventoryAt,
    by(inventory && inventory.syncedByUserId),
    s.inventoryAt,
    "/tools/inventory",
  );
  check(
    "Route manifest",
    plan?.manifestReady ?? !!s.loadedAt,
    originalLoad && manifest ? by(manifest.createdByUserId) : "Reloaded",
    s.loadedAt,
    "/tools/manifests?date=" + dispatch,
  );
  check(
    "Appliance DMP",
    plan?.dmpReady ?? !!s.dmpAt,
    by(appliances && appliances.userId),
    s.dmpAt,
    "/tools/dmp?dispatch=" + dispatch,
    "Morning sync needed",
  );
  check(
    "STH / MARS",
    plan?.sthReady ?? !!s.sthAt,
    by(shipping && shipping.userId),
    s.sthAt,
    "/tools/dmp/sth?dispatch=" + dispatch,
    "Morning sync needed",
  );
  const lanes = s.assignments?.length ?? 0;
  check(
    "Staging lanes",
    plan ? plan.manifestReady && plan.stagingReady : lanes > 0 && s.assignments.every((a) => !!a.targetLane),
    lanes + (lanes === 1 ? " route" : " routes") + " in TemcoTools",
    null,
    "/tools/staging-lanes?date=" + dispatch,
    plan && !plan.manifestReady ? "Waiting for manifest" : "Check saved rules",
  );
  check(
    "Begin audit",
    !!walk,
    by(walk?.startedBy),
    walk?.startedAt.toISOString() ?? null,
    detail,
    plan?.ready ? "Ready to begin" : "Waiting for preparation",
  );
  check(
    "Finish scanning",
    !!walk?.finishedAt,
    by(walk?.finishedBy),
    walk?.finishedAt?.toISOString() ?? null,
    walk?.finishedAt ? detail + "&results=1" : detail,
    walk ? "In progress" : "Waiting for audit",
  );
  // Each full count owns its checklist, even if a second walk starts the same day.
  const closed = walk ? await tx.propertyAudit.findMany({
    where: { mode: "walk", startedAt: { gte: new Date(day + "T00:00:00Z") }, finishedAt: { not: null } },
    orderBy: { startedAt: "asc" },
    select: { id: true, startedAt: true },
  }) : [];
  const reviews = await Promise.all(closed.filter((c) => warehouseCalendarDay(c.startedAt) === day)
    .map(async (c) => ({ id: c.id, ...await reconciliationProgress(tx, c.id) })));
  const pending = reviews.find((r) => !r.complete);
  const answered = reviews.reduce((sum, r) => sum + r.answered, 0);
  const total = reviews.reduce((sum, r) => sum + r.total, 0);
  const reviewers = [...new Set(reviews.flatMap((r) => r.reviewers))];
  const ready = !!walk?.finishedAt && reviews.length > 0;
  const reviewLink = (pending ? walkLink(pending.id) : detail) + "&results=1";
  const reconciliation: Step = {
    name: "Review every flagged item",
    done: ready && !pending,
    detail: ready
      ? [total ? answered + " of " + total + " answered" : "No flagged items",
          pending && !pending.remaining ? "Check snapshot" : "", ...reviewers].filter(Boolean).join(" · ")
      : walk ? "Finish scanning first" : "Waiting for audit",
    at: null,
    href: ready ? reviewLink : detail,
  };
  const progress = cycleProgress([
    { name: "Inventory audit", steps },
    { name: "Reconciliation", steps: [reconciliation] },
  ]);
  const next = earlier
    ? { label: "Review earlier count", href: walkLink(earlier.id) }
    : walk?.finishedAt
      ? { label: pending ? "Reconcile items" : "View results", href: reviewLink }
      : walk
        ? { label: "View live count", href: detail }
        : { label: plan?.ready ? "Begin audit" : "Prepare audit", href: audit };
  return {
    ...progress,
    day,
    dispatch,
    next,
    live: live && { ...live, closed: !!walk?.finishedAt },
    reconciliation: ready ? { answered, total, href: reviewLink } : null,
    earlier: earlier ? warehouseCalendarDay(earlier.startedAt) : null,
    partial: recovery ? { ...activity(recovery.id), href: walkLink(recovery.id) } : null,
  };
}

export function dailyCycle() {
  return prisma.$transaction((tx) => readCycle(tx, warehouseCalendarDay()), {
    isolationLevel: "RepeatableRead",
    timeout: 15000,
  });
}
export type DailyCycle = Awaited<ReturnType<typeof dailyCycle>>;
