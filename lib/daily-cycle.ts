import { checklistFields, manifestChecks } from "./finals-checklist";
import { warehouseDayRange } from "./warehouse-days";
import { Prisma } from "@prisma/client";
import { prisma } from "./db/warehouse";
import { nextDispatchDay, warehouseCalendarDay } from "./pick-waves-manifest-core";
import { readParts } from "./parts";
import { dailyReceiving, savedReceiving, type DailyReceiving } from "./daily-receiving";
import { reconciliationProgress } from "./property-reviews";
import { finalsReadiness, type FinalsSources } from "./finals-readiness";
import { previewAudit } from "./property-audit";

const audit = "/tools/inventory-audit";
const walkLink = (id: string) => audit + "?id=" + encodeURIComponent(id);
type Tx = Prisma.TransactionClient;
type Plan = Awaited<ReturnType<typeof previewAudit>>;
type Step = { name: string; done: boolean; detail: string; at: string | null; href: string };
type Phase = { name: string; steps: Step[]; checks?: Step[]; receiving?: DailyReceiving };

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

// Without a walk there is no locked preparation snapshot. Only show completed
// syncs for this day and dispatch. Never rebuild lane assignments from today's rules.
async function savedPreparation(tx: Prisma.TransactionClient, day: string, dispatch: string) {
  const range = warehouseDayRange(day);
  const [inventory, manifest, dmp, sth] = await Promise.all([
    tx.wmsInventorySync.findFirst({
      where: { createdAt: range, uniqueLpns: { gt: 0 }, asnSummary: { not: Prisma.AnyNull } },
      orderBy: { createdAt: "desc" }, select: { id: true, createdAt: true },
    }),
    tx.routeManifestSnapshot.findFirst({
      where: { manifestDate: dispatch, physicalCount: { gt: 0 }, OR: [{ createdAt: range }, { lastLoadedAt: range }] },
      orderBy: { revision: "desc" }, select: { id: true, createdAt: true, lastLoadedAt: true },
    }),
    tx.dmpSync.findFirst({
      where: { phase: "complete", startedAt: range, finishedAt: range, AND: [
        { plan: { path: ["mode"], equals: "morning" } },
        { plan: { path: ["dispatch"], equals: dispatch } },
      ] },
      orderBy: { finishedAt: "desc" }, select: { id: true, finishedAt: true },
    }),
    tx.sthSync.findFirst({
      where: { phase: "complete", mode: "morning", dispatch, startedAt: range, finishedAt: range,
        state: { path: ["mars", "batchId"], not: Prisma.AnyNull } },
      orderBy: { finishedAt: "desc" }, select: { id: true, finishedAt: true },
    }),
  ]);
  const loaded = manifest?.lastLoadedAt && manifest.lastLoadedAt < range.lt ? manifest.lastLoadedAt : manifest?.createdAt;
  return {
    inventoryId: inventory?.id, inventoryAt: inventory?.createdAt.toISOString() ?? null,
    manifestId: manifest?.id, loadedAt: loaded?.toISOString() ?? null,
    dmpId: dmp?.id, dmpAt: dmp?.finishedAt?.toISOString() ?? null,
    sthId: sth?.id, sthAt: sth?.finishedAt?.toISOString() ?? null,
    assignments: [],
  };
}

async function finalsPhase(tx: Tx, day: string, dispatch: string, history: boolean) {
  const create = "/tools/finals/create?dispatch=" + dispatch;
  const latest = await tx.finalsReport.findFirst({
    where: { dispatchDate: dispatch, archivedAt: history ? undefined : null, createdAt: warehouseDayRange(day) },
    orderBy: [{ archivedAt: { sort: "desc", nulls: "first" } }, { createdAt: "desc" }, { id: "desc" }],
    select: {
      ...checklistFields, id: true, archivedAt: true, createdAt: true, createdByUser: { select: { displayName: true } },
      items: { where: { removedInAmendment: null }, select: {
        ...checklistFields.items.select, finalizedAt: true, finalizedByUser: { select: { displayName: true } },
      } },
    },
  });
  const report = latest && warehouseCalendarDay(latest.createdAt) === day ? latest : null;
  const href = report ? "/tools/finals/" + encodeURIComponent(report.id) + "/board" : create;
  const current = report || history ? null : await finalsReadiness(tx, dispatch);
  const sources = current?.snapshot ?? (report?.generationSources as FinalsSources | null);
  const status = current?.status;
  const ids = sources ? [sources.manifest, sources.inventory, sources.dmp, sources.sth]
    .flatMap((s) => s.userId ? [s.userId] : []) : [];
  const users = ids.length ? await tx.user.findMany({
    where: { id: { in: ids } }, select: { id: true, displayName: true },
  }) : [];
  const names = new Map(users.map((u) => [u.id, u.displayName]));
  const checks: Step[] = [];
  function source(name: string, key: "manifest" | "inventory" | "dmp" | "sth", ready: boolean | undefined,
    link: string, pending: string) {
    if (!sources) return; // Older Finals have no saved evidence for these checks.
    const entry = sources[key];
    const done = ready ?? true;
    checks.push({
      name, done, href: report ? href : link, at: done ? entry.at : null,
      detail: done ? names.get(entry.userId ?? "") ?? (key === "manifest" ? "Reloaded" : "Synced")
        : status?.open ? "Finish scanning first" : pending,
    });
  }
  source("Route manifest", "manifest", status?.manifestReady, "/tools/manifests?date=" + dispatch, "Reload manifest");
  source("WMS inventory", "inventory", status?.inventoryReady, "/tools/inventory", "Update inventory");
  source("Appliance DMP", "dmp", status?.dmpReady, "/tools/dmp?dispatch=" + dispatch, "Morning sync needed");
  source("STH / MARS", "sth", status?.sthReady, "/tools/dmp/sth?dispatch=" + dispatch, "Morning sync needed");
  const rows = report ? [...report.items, ...manifestChecks(report).map(i => ({
    finalizedAt: i.finalizedAt ? new Date(i.finalizedAt) : null, finalizedByUser: { displayName: i.finalizedBy },
  }))] : [];
  const total = rows.length;
  const finished = rows.filter(i => i.finalizedAt);
  const operators = [...new Set(finished.map((i) => i.finalizedByUser?.displayName).filter(Boolean))];
  const complete = total > 0 && finished.length === total;
  const steps: Step[] = [
    {
      name: "Generate Final", done: !!report, href, at: report?.createdAt.toISOString() ?? null,
      detail: report ? report.createdByUser?.displayName ?? "Operator unavailable"
        : status?.ready ? "Ready to generate" : "Check sources",
    },
    {
      name: "Complete all Finals checks", done: complete, href,
      at: complete ? finished.map((i) => i.finalizedAt!.toISOString()).sort().at(-1)! : null,
      detail: report ? [finished.length + " of " + total, ...operators].join(" · ") : "Waiting for Final",
    },
  ];
  const parts = report ? await readParts(tx, report.id, history) : null;
  const packed = parts?.bins.flatMap(b => b.lines.flatMap(l => l.confirmation ? [l.confirmation] : [])) ?? [];
  const ready = !!parts && parts.complete === parts.bins.length && !parts.warnings.length;
  const bins: Step = {
    name: "Prepare route bins",
    href: parts ? "/tools/parts?id=" + encodeURIComponent(parts.id) : "/tools/parts",
    done: ready,
    at: ready ? packed.map(c => c.at).sort().at(-1) ?? null : null,
    detail: parts ? [
      parts.bins.length ? parts.complete + " of " + parts.bins.length + " bins" : "No parts listed",
      parts.shortages ? parts.shortages + " short" : "",
      parts.warnings.length ? "Check excluded codes" : "",
      ...new Set(packed.map(c => c.by)),
    ].filter(Boolean).join(" · ") : "Waiting for Final",
  };
  return {
    parts: { name: "Parts", steps: [bins] },
    binProgress: parts && { href: bins.href, complete: parts.complete, total: parts.bins.length, shortages: parts.shortages },
    phase: { name: "Finals", steps, checks },
    next: { label: report ? "Open Finals Board" : status?.ready ? "Generate Final" : "Prepare Finals", href },
    archived: !!report?.archivedAt,
    progress: report ? { finalized: finished.length, total, href } : null,
  };
}

// History and sign-off must choose the same dispatch, even when a later
// Final was built for a different dispatch than the morning count.
type History = { dispatches?: string[] };

async function collectCycle(tx: Tx, day: string, history?: History) {
  const range = warehouseDayRange(day);
  const latest = await tx.propertyAudit.findFirst({
    where: { mode: "walk", startedAt: history ? range : undefined },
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
    where: { mode: "recovery", startedAt: range },
    orderBy: { startedAt: "desc" },
    select: { id: true, startedAt: true },
  });
  const recovery = partial && warehouseCalendarDay(partial.startedAt) === day ? partial : null;
  const dispatches = history ? history.dispatches ?? (await tx.finalsReport.findMany({
    where: { createdAt: range },
    orderBy: [{ archivedAt: { sort: "desc", nulls: "first" } }, { createdAt: "desc" }, { id: "desc" }],
    select: { dispatchDate: true },
  })).map(r => r.dispatchDate) : [];
  const dispatch = walk?.dispatchDate ?? dispatches[0] ?? nextDispatchDay(day);
  // Once a walk starts, its source snapshot survives later refreshes and date changes.
  const plan = walk || history ? null : await previewAudit(dispatch, tx);
  const s = plan?.sources ?? (walk ? walk.sources as Plan["sources"] : await savedPreparation(tx, day, dispatch));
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
      where: { auditId: { in: [walk, recovery, earlier].flatMap((run) => (run ? [run.id] : [])) } },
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
  const open = walk?.active ? walk : earlier;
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
    by(walk?.finishedBy) + (walk?.finishedAt && !live?.count ? " · No scans" : ""),
    walk?.finishedAt?.toISOString() ?? null,
    walk?.finishedAt ? detail + "&results=1" : detail,
    walk ? "In progress" : "Waiting for audit",
  );
  // Each full count owns its checklist, even if a second walk starts the same day.
  const closed = walk ? await tx.propertyAudit.findMany({
    where: { mode: "walk", startedAt: range, finishedAt: { not: null } },
    orderBy: { startedAt: "asc" },
    select: { id: true, startedAt: true },
  }) : [];
  const reviews = await Promise.all(closed.filter((c) => warehouseCalendarDay(c.startedAt) === day)
    .map(async (c) => ({ id: c.id, ...await reconciliationProgress(tx, c.id) })));
  const pending = reviews.find((r) => !r.complete);
  const answered = reviews.reduce((sum, r) => sum + r.answered, 0);
  const total = reviews.reduce((sum, r) => sum + r.total, 0);
  const reviewers = [...new Set(reviews.flatMap((r) => r.reviewers))];
  const ready = reviews.length > 0;
  const reviewLink = "/tools/reconciliation" + (ready ? "?id=" + encodeURIComponent((pending ?? reviews[0]).id) : "");
  const reconciliation: Step = {
    name: "Account for physical discrepancies",
    done: ready && !pending,
    detail: ready
      ? [total ? answered + " of " + total + " answered" : "No flagged items",
          pending && !pending.remaining ? "Check snapshot" : "", ...reviewers].filter(Boolean).join(" · ")
      : walk ? "Finish scanning first" : "Waiting for audit",
    at: null,
    href: reviewLink,
  };
  // Sync readiness guides creation. Count generation and finalization once, without
  // double-counting morning syncs or losing progress when a new walk begins.
  const finalDispatch = dispatches.includes(dispatch) ? dispatch : dispatches[0] ?? dispatch;
  const finals = await finalsPhase(tx, day, finalDispatch, !!history);
  const receiving = history ? await savedReceiving(tx, day) : await dailyReceiving(tx, day);
  const preview = receiving.breakdown?.auditAt === null;
  const received = receiving.current && !preview && receiving.received === receiving.expected;
  const receipt: Step = {
    name: "Receive today’s shipments",
    done: received,
    detail: !receiving.current ? "Update WMS inventory" : preview ? "Awaiting the first audit" : receiving.expected
      ? receiving.complete + " of " + receiving.shipments.length + " shipments received"
      : receiving.breakdown ? "No units outstanding at audit start" : "No shipments due",
    at: null,
    href: "/tools/inventory",
  };
  const progress = cycleProgress([
    { name: "Morning audit", steps },
    { name: "Reconciliation", steps: [reconciliation] },
    { name: "Receiving", steps: [receipt], receiving },
    finals.phase,
    finals.parts,
  ]);
  const next = earlier
    ? { label: "Review earlier count", href: walkLink(earlier.id) }
    : walk?.finishedAt
      ? pending ? { label: "Reconcile items", href: reviewLink } : finals.next
      : walk
        ? { label: "View live count", href: detail }
        : { label: plan?.ready ? "Begin audit" : "Prepare audit", href: audit };
  return {
    ...progress,
    openCount: open ? { id: open.id, day: warehouseCalendarDay(open.startedAt), count: activity(open.id).count } : null,
    day,
    dispatch,
    next,
    finalDispatch,
    archived: finals.archived,
    finals: finals.progress,
    parts: finals.binProgress,
    live: live && { ...live, closed: !!walk?.finishedAt },
    reconciliation: ready ? { answered, total, href: reviewLink } : null,
    earlier: earlier ? warehouseCalendarDay(earlier.startedAt) : null,
    partial: recovery ? { ...activity(recovery.id), href: walkLink(recovery.id) } : null,
  };
}

type CycleSnapshot = Awaited<ReturnType<typeof collectCycle>>;
export type Closure = { at: string; by: string; reason: string };
export type DailyCycle = CycleSnapshot & { revision: number; closure: Closure | null };

export async function readCycle(tx: Tx, day: string, history?: History): Promise<DailyCycle> {
  const saved = await tx.dailyClosure.findFirst({ where: { day }, orderBy: { id: "desc" } });
  if (saved && !saved.reopenedAt) {
    return {
      ...(saved.snapshot as unknown as CycleSnapshot),
      revision: saved.id,
      closure: { at: saved.closedAt.toISOString(), by: saved.name, reason: saved.reason },
    };
  }
  return { ...(await collectCycle(tx, day, history)), revision: saved?.id ?? 0, closure: null };
}

export function dailyCycle() {
  return prisma.$transaction((tx) => readCycle(tx, warehouseCalendarDay()), {
    isolationLevel: "RepeatableRead",
    timeout: 15000,
  });
}
