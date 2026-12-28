import { reviewMars } from "./property-mars";
import { Prisma, type DmpSyncJob } from "@prisma/client";
import { prisma } from "./db/warehouse";
import { RelayError } from "./api-relay/model";
import { lookupNames, parseLookup, type Lookup } from "./dmp-core";
import { currentPace, pacingStats, tune, type Timing } from "./dmp-pacing";
import { preview } from "./dmp-plan";
import {
  alternateLookup,
  combine,
  collapse,
  fallbackTasks,
  followUps,
  parseDeliveries,
  report,
  type Delivery,
  type JobResult,
  type SyncPlan,
  type SyncProgress,
  type SyncReport,
  type SyncTask,
} from "./dmp-deliveries";

type Reader = (
  lookup: Lookup,
) => Promise<{ ok?: boolean; status?: number; body?: string; retryAfter?: number; error?: string }>;
type Tx = Prisma.TransactionClient;
const metadata = {
  id: true,
  userId: true,
  phase: true,
  startedAt: true,
  finishedAt: true,
  plan: true,
  deferred: true,
  jobs: {
    orderBy: { ordinal: "asc" as const },
    select: { kind: true, query: true, checkedAt: true, error: true },
  },
};
type Run = Prisma.DmpSyncGetPayload<{ select: typeof metadata }>;
function replacement(plan: SyncPlan, order: string) {
  return plan.seeds
    .filter((s) => s.order === order)
    .map(alternateLookup)
    .find((q) => q !== null);
}

function progress(row: Run, user: string): SyncProgress {
  const plan = row.plan as SyncPlan;
  const next = row.jobs.find((j) => !j.checkedAt && j.error) ?? row.jobs.find((j) => !j.checkedAt);
  const now = Date.now();
  const invalid = next?.kind === "order" && !parseLookup("order", next.query);
  const recover = invalid ? replacement(plan, next.query) : null;
  return {
    id: row.id,
    pacing: pacingStats(currentPace(plan.pacing, now), now),
    phase: row.phase,
    started: row.startedAt.toISOString(),
    finished: row.finishedAt?.toISOString() ?? null,
    dispatch: plan.dispatch,
    dates: plan.dates,
    budget: plan.budget,
    skippedDates: plan.skippedDates,
    total: row.jobs.length,
    completed: row.jobs.filter((j) => j.checkedAt).length,
    failed: row.jobs.filter((j) => j.error).length,
    mine: row.userId === user,
    deferred: (row.deferred as SyncTask[]).length,
    error: invalid ? "" : (next?.error ?? ""),
    recovery: invalid
      ? recover
        ? "Invalid order number. Using " + lookupNames[recover.kind] + " " + recover.query + "."
        : "Invalid order number. Flagging for review."
      : "",
    next: recover
      ? lookupNames[recover.kind] + " · " + recover.query
      : next
        ? lookupNames[next.kind as Lookup["kind"]] + " · " + next.query
        : "",
  };
}
export async function status(user: string) {
  const rows = await prisma.dmpSync.findMany({ select: metadata, orderBy: { startedAt: "desc" }, take: 12 });
  return rows.map((row) => progress(row, user));
}
function tasks(list: SyncTask[], start = 0) {
  return list.map(({ kind, query, reason }, i) => ({ kind, query, reason, ordinal: start + i }));
}
export async function start(userId: string, plan: SyncPlan, digest: unknown) {
  if (preview(plan).digest !== digest)
    throw new RelayError("The plan changed. Preview again before starting.", 409);
  try {
    const row = await prisma.dmpSync.create({
      data: {
        userId,
        plan,
        phase: "dates",
        active: "warehouse",
        deferred: [],
        jobs: {
          create: tasks(plan.dates.map((query) => ({ kind: "date", query, reason: "Dispatch coverage" }))),
        },
      },
      select: metadata,
    });
    return progress(row, userId);
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")
      throw new RelayError("A sync is already open. Refresh to see it.", 409);
    throw e;
  }
}
function results(jobs: DmpSyncJob[]): JobResult[] {
  return jobs
    .filter((j) => j.checkedAt)
    .map((j) => ({
      kind: j.kind as Lookup["kind"],
      query: j.query,
      reason: j.reason,
      deliveries: j.result as Delivery[],
    }));
}
export async function readReport(id: string): Promise<SyncReport> {
  const run = await prisma.dmpSync.findUnique({
    where: { id },
    include: { jobs: { orderBy: { ordinal: "asc" } } },
  });
  if (!run || (!run.finishedAt && run.phase !== "review")) throw new RelayError("Report unavailable.", 404);
  const plan = run.plan as SyncPlan;
  const deferred = run.deferred as SyncTask[];
  const mars = await reviewMars(prisma, new Date(0), run.finishedAt ?? new Date());
  return {
    ...report(plan, results(run.jobs), deferred, mars?.rows),
    marsAt: mars?.at,
    inventoryAt: plan.inventoryAt,
    deferred,
    jobs: run.jobs.map((j) => ({
      kind: j.kind as Lookup["kind"],
      query: j.query,
      reason: j.reason,
      checked: j.checkedAt?.toISOString() ?? "",
      count: (j.result as Delivery[] | null)?.length ?? 0,
      attempts: j.attempts,
      error: j.error ?? "",
    })),
  };
}

// The lock protects only short database transitions. No relay calls inside a transaction.
async function locked<T>(fn: (tx: Tx) => Promise<T>) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(8110123)`;
      return fn(tx);
    },
    { timeout: 30000 },
  );
}
async function publish(tx: Tx, syncId: string, jobs: DmpSyncJob[], partial: boolean) {
  const times = new Map<string, Date>();
  for (const j of jobs) for (const d of j.result as Delivery[]) times.set(d.id, j.checkedAt!);
  const all = collapse(results(jobs));
  for (let i = 0; i < all.length; i += 200) {
    const chunk = all.slice(i, i + 200);
    const prior = await tx.dmpDelivery.findMany({
      where: { referenceId: { in: chunk.map((d) => d.id) } },
      select: { observation: true },
    });
    const cache = new Map(
      prior.map((p) => {
        const d = p.observation as Delivery;
        return [d.id, d];
      }),
    );
    const values = chunk.map((fresh) => {
      const d = combine(cache.get(fresh.id), fresh);
      return Prisma.sql`(${d.id},${d.order},${d.day},${d.outcome},${times.get(d.id)},${syncId},${JSON.stringify(d)}::jsonb)`;
    });
    await tx.$executeRaw`INSERT INTO "DmpDelivery" ("referenceId","orderNumber","day","outcome","checkedAt","syncId","observation")
      VALUES ${Prisma.join(values)} ON CONFLICT ("referenceId") DO UPDATE SET
      "orderNumber"=EXCLUDED."orderNumber","day"=EXCLUDED."day","outcome"=EXCLUDED."outcome",
      "checkedAt"=EXCLUDED."checkedAt","syncId"=EXCLUDED."syncId","observation"=EXCLUDED."observation"`;
  }
  await tx.dmpSync.update({
    where: { id: syncId },
    data: { active: null, finishedAt: new Date(), phase: partial ? "limited" : "complete" },
  });
}

async function advance(tx: Tx, id: string, phase: string, plan: SyncPlan, deferred: SyncTask[], action: string) {
  const jobs = await tx.dmpSyncJob.findMany({ where: { syncId: id }, orderBy: { ordinal: "asc" } });
  const done = results(jobs);
  if (done.length !== jobs.length) throw new RelayError("A lookup is still pending.", 409);
  let remaining = plan.budget - (jobs.length - plan.dates.length);
  if (action === "extend") remaining = plan.budget;
  if (phase === "dates") {
    deferred = followUps(plan, done);
    delete plan.pacing;
  }
  if (phase === "dates" || phase === "orders" || phase === "fallback") {
    const seen = new Set([...done, ...deferred].map((t) => t.kind + ":" + t.query));
    for (const t of fallbackTasks(plan, done)) if (!seen.has(t.kind + ":" + t.query)) deferred.push(t);
  }
  const batch =
    action === "finish" ? [] : deferred.splice(0, plan.budget === 0 ? deferred.length : Math.max(0, remaining));
  if (batch.length) {
    await tx.dmpSyncJob.createMany({ data: tasks(batch, jobs.length).map((j) => ({ ...j, syncId: id })) });
    await tx.dmpSync.update({
      where: { id },
      data: { plan, phase: batch.some((t) => t.kind === "order") ? "orders" : "fallback", deferred },
    });
  } else if (deferred.length && action !== "finish") {
    await tx.dmpSync.update({ where: { id }, data: { phase: "review", deferred } });
  } else {
    await publish(tx, id, jobs, deferred.length > 0 || plan.skippedDates > 0);
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
type Check = { timing: Timing; data?: Delivery[]; error: string | null };
async function check(job: DmpSyncJob, read: Reader): Promise<Check> {
  const lookup = { kind: job.kind as Lookup["kind"], query: job.query };
  const start = Date.now();
  const timing = (outcome: Timing["outcome"]): Timing => ({ outcome, elapsed: Date.now() - start });
  const busy = (retryAfter?: number): Check => ({
    timing: { ...timing("busy"), retryAfter },
    error: "DMP is busy or timed out. Wait and resume.",
  });
  let error = "DMP lookup failed. Check the connection and resume.";
  try {
    const r = await read(lookup);
    if (r.ok && r.status === 200 && typeof r.body === "string") {
      try {
        const data = parseDeliveries(r.body, lookup, true);
        return { timing: timing("ok"), data, error: null };
      } catch (e) {
        if (e instanceof Error) error = e.message;
      }
    } else if (lookup.kind !== "date" && (r.status === 400 || r.status === 422)) {
      // A bad identifier is complete. Keep it visible and allow normal MSN fallback.
      return { timing: timing("rejected"), data: [], error: "Identifier rejected by DMP (HTTP " + r.status + ")." };
    } else if (
      r.status === 408 ||
      r.status === 429 ||
      (r.status && r.status >= 500) ||
      /timed? ?out/i.test(r.error ?? "")
    ) {
      return busy(r.retryAfter);
    } else if (r.status) error = "DMP returned HTTP " + r.status + ". Check your tab and resume.";
  } catch (e) {
    if (e instanceof Error && "status" in e && e.status === 429) return busy();
    if (e instanceof Error && (e.name === "TimeoutError" || /timed? ?out/i.test(e.message))) return busy();
    if (e instanceof RelayError) error = "Reconnect the DMP tab, then resume.";
  }
  return { timing: timing("error"), error };
}

export async function step(
  id: string,
  user: string,
  admin: boolean,
  action: "step" | "cancel" | "extend" | "finish" | "all",
  read: Reader,
) {
  const claim = await locked(async (tx) => {
    const run = await tx.dmpSync.findUnique({ where: { id } });
    if (!run?.active) throw new RelayError("This sync is closed. Refresh for the results.", 409);
    if (run.userId !== user && !(admin && action === "cancel"))
      throw new RelayError("Only the operator who started this sync can run it.", 403);
    if (action === "cancel") {
      await tx.dmpSync.update({
        where: { id },
        data: { phase: "cancelled", finishedAt: new Date(), active: null },
      });
      return;
    }
    const plan = run.plan as SyncPlan;
    if (action === "all" && plan.budget !== 0) {
      plan.budget = 0;
      await tx.dmpSync.update({ where: { id }, data: { plan } });
    }
    if (action !== "all" && (action === "step") === (run.phase === "review"))
      throw new RelayError("The sync stage changed. Refresh before continuing.", 409);
    const now = Date.now();
    const pace = currentPace(plan.pacing, now);
    if (pace.retryAt > now) return;
    if (
      await tx.dmpSyncJob.findFirst({
        where: { syncId: id, checkedAt: null, claimedAt: { gt: new Date(now - 330000) } },
      })
    )
      throw new RelayError("Checks are already in progress. Wait for them to finish.", 409);
    const dates = run.phase === "dates";
    const pending = await tx.dmpSyncJob.findMany({
      take: dates ? 1 : pace.limit,
      where: { syncId: id, checkedAt: null },
      orderBy: { ordinal: "asc" },
    });
    let job = pending[0];
    if (!job) {
      await advance(tx, id, run.phase, run.plan as SyncPlan, run.deferred as SyncTask[], action);
      return;
    }
    // Runs started by an older build may already have a placeholder queued or paused.
    // Repair only unclaimed work, retaining the original seed and all completed jobs.
    if (job.kind === "order" && !parseLookup("order", job.query)) {
      const alt = replacement(plan, job.query);
      if (!alt || (await tx.dmpSyncJob.findFirst({ where: { syncId: id, ...alt } }))) {
        await tx.dmpSyncJob.update({
          where: { id: job.id },
          data: {
            claimedAt: null,
            checkedAt: new Date(),
            result: [],
            error: alt
              ? "Invalid order. Alternate lookup already queued."
              : "Invalid order with no usable alternate.",
          },
        });
        return;
      }
      const deferred = (run.deferred as SyncTask[]).filter((t) => t.kind !== alt.kind || t.query !== alt.query);
      if (deferred.length !== (run.deferred as SyncTask[]).length)
        await tx.dmpSync.update({ where: { id }, data: { deferred } });
      job = await tx.dmpSyncJob.update({
        where: { id: job.id },
        data: {
          ...alt,
          attempts: 0,
          reason: "Invalid order " + job.query + " (" + job.attempts + " prior attempts)",
        },
      });
    }
    // Leave later placeholders for the repair path at the head of the next group.
    pending[0] = job;
    const jobs: DmpSyncJob[] = [];
    for (const j of pending) {
      if (j.kind === "order" && !parseLookup("order", j.query)) break;
      jobs.push(
        await tx.dmpSyncJob.update({
          where: { id: j.id },
          data: { claimedAt: new Date(now), attempts: { increment: 1 }, error: null },
        }),
      );
    }
    return { jobs, pace, dates, plan };
  });
  if (claim) {
    const { jobs, pace, dates, plan } = claim;
    const started = Date.now();
    const first = Math.max(started, pace.lastAt + pace.delayMs);
    let stop = false;
    const checks = await Promise.all(
      jobs.map(async (job, index) => {
        const wait = first + index * pace.delayMs - Date.now();
        if (wait > 0) {
          await sleep(wait);
          if (
            stop ||
            !(await prisma.dmpSync.findFirst({ where: { id, active: "warehouse" }, select: { id: true } }))
          )
            return null;
        }
        if (stop) return null;
        const result = await check(job, read);
        if (!result.data) stop = true;
        return result;
      }),
    );
    await locked(async (tx) => {
      // A cancel or a newer lease supersedes the entire group, including its timing.
      if (!(await tx.dmpSync.findFirst({ where: { id, active: "warehouse" } }))) return;
      const owned = await tx.dmpSyncJob.count({
        where: {
          syncId: id,
          checkedAt: null,
          OR: jobs.map(({ id, attempts, claimedAt }) => ({ id, attempts, claimedAt })),
        },
      });
      if (owned !== jobs.length) return;
      const now = Date.now();
      const timings = checks.flatMap((r) => (r ? [r.timing] : []));
      const pacing = tune(pace, timings, started, now, dates);
      const retry =
        pacing.failures <= 2 && pacing.retryAt - now <= 60000 && !timings.some((t) => t.outcome === "error");
      for (const [i, job] of jobs.entries()) {
        const r = checks[i];
        await tx.dmpSyncJob.update({
          where: { id: job.id },
          data: !r
            ? { claimedAt: null, attempts: { decrement: 1 } }
            : r.data
              ? { claimedAt: null, checkedAt: new Date(now), result: r.data, error: r.error }
              : { claimedAt: null, error: retry && r.timing.outcome === "busy" ? null : r.error },
        });
      }
      await tx.dmpSync.update({ where: { id }, data: { plan: { ...plan, pacing } } });
    });
  }
  const row = await prisma.dmpSync.findUniqueOrThrow({ where: { id }, select: metadata });
  return progress(row, user);
}
