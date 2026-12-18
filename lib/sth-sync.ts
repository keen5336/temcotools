import { Prisma, type SthSync } from "@prisma/client";
import { prisma } from "./db/warehouse";
import { RelayError } from "./api-relay/model";
import { currentPace, pacingStats, tune, type Timing, type Pace } from "./dmp-pacing";
import { readPage, readDetail, type SthRun, type SthLookup, type SthDelivery, type SthPlan } from "./sth";

type State = {
  dates: string[];
  dayIndex: number;
  page: number;
  expected?: number;
  pages: number;
  rows: SthDelivery[];
  pace?: Pace;
  error: string;
};
type Reader = (
  lookup: SthLookup,
) => Promise<{ ok?: boolean; status?: number; body?: string; error?: string; retryAfter?: number }>;
function summary(run: SthSync, user: string): SthRun {
  const s = run.state as State;
  const now = Date.now();
  return {
    id: run.id,
    mine: run.userId === user,
    dispatch: run.dispatch,
    mode: run.mode === "date" ? "date" : "morning",
    dates: s.dates,
    phase: run.phase,
    started: run.startedAt.toISOString(),
    finished: run.finishedAt?.toISOString() ?? null,
    error: s.error,
    orders: s.rows.length,
    completed: s.pages + s.rows.filter((r) => r.detail).length,
    total: s.pages + s.rows.length + s.dates.length - s.dayIndex,
    pacing: pacingStats(currentPace(s.pace, now), now),
  };
}
export async function recentSth(user: string) {
  return (await prisma.sthSync.findMany({ orderBy: { startedAt: "desc" }, take: 12 })).map((r) => summary(r, user));
}
export async function sthReport(id: string, user: string) {
  const run = await prisma.sthSync.findFirst({ where: { id, phase: "complete" } });
  if (!run) throw new RelayError("A complete STH report is not available.", 404);
  return { run: summary(run, user), rows: (run.state as State).rows };
}
export async function startSth(plan: SthPlan, userId: string) {
  const state: State = { dates: plan.dates, dayIndex: 0, page: 1, pages: 0, rows: [], error: "" };
  try {
    const run = await prisma.sthSync.create({
      data: { userId, dispatch: plan.dispatch, mode: plan.mode, phase: "dates", active: "5288", state },
    });
    return summary(run, userId);
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")
      throw new RelayError("An STH sync is already open. Refresh to resume.", 409);
    throw e;
  }
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function attempt(read: Reader, lookup: SthLookup, accept: (data: unknown) => void) {
  const start = Date.now();
  function result(outcome: Timing["outcome"], error = "", retryAfter = 0) {
    return { timing: { outcome, elapsed: Date.now() - start, retryAfter }, error };
  }
  const busy = "STH is busy or timed out. Wait and resume.";
  try {
    const r = await read(lookup);
    if (r.status === 408 || r.status === 429 || (r.status && r.status >= 500) || /timed? ?out/i.test(r.error ?? ""))
      return result("busy", busy, r.retryAfter);
    if (!r.ok || r.status !== 200 || !r.body)
      return result("error", "Check your STH sign-in and resume." + (r.status ? " HTTP " + r.status : ""));
    try {
      accept(JSON.parse(r.body));
      return result("ok");
    } catch (e) {
      return result(
        "error",
        e instanceof SyntaxError
          ? "Invalid STH response. Check your sign-in."
          : e instanceof Error
            ? e.message
            : "Check the STH response.",
      );
    }
  } catch (e) {
    if (
      e instanceof Error &&
      (e.name === "TimeoutError" || /timed? ?out/i.test(e.message) || ("status" in e && e.status === 429))
    )
      return result("busy", busy);
    return result("error", "Reconnect Ship to Home and resume this sync.");
  }
}
export async function stepSth(id: string, user: string, cancel: boolean, admin: boolean, read: Reader) {
  const run = await prisma.sthSync.findUnique({ where: { id } });
  if (!run?.active) throw new RelayError("This STH sync is closed. Refresh to see results.", 409);
  if (run.userId !== user && !(cancel && admin))
    throw new RelayError("Only the operator who started this sync can run it.", 403);
  if (cancel) {
    const changed = await prisma.sthSync.updateMany({
      where: { id, active: "5288" },
      data: {
        active: null,
        phase: "cancelled",
        claimedAt: null,
        finishedAt: new Date(),
        revision: { increment: 1 },
      },
    });
    if (!changed.count) throw new RelayError("Sync already closed. Refresh.", 409);
    return summary(await prisma.sthSync.findUniqueOrThrow({ where: { id } }), user);
  }
  const s = run.state as State;
  const started = Date.now(),
    pace = currentPace(s.pace, started);
  if (pace.retryAt > started) return summary(run, user);
  // No relay traffic inside a transaction. A late completion cannot replace a newer lease or a cancellation.
  const lease = await prisma.sthSync.updateMany({
    where: {
      id,
      active: "5288",
      revision: run.revision,
      OR: [{ claimedAt: null }, { claimedAt: { lt: new Date(started - 330000) } }],
    },
    data: { revision: { increment: 1 }, claimedAt: new Date() },
  });
  if (!lease.count) throw new RelayError("Another window is checking STH. Wait for it to finish.", 409);
  const dates = s.dayIndex < s.dates.length;
  const tasks: { lookup: SthLookup; accept: (data: unknown) => void }[] = [];
  if (dates) {
    const date = s.dates[s.dayIndex],
      page = s.page;
    tasks.push({
      lookup: { name: "sth_by_date", input: { date, page } },
      accept(data) {
        const batch = readPage(data, date, page, s.expected);
        const seen = new Set(s.rows.map((r) => r.reservationId));
        for (const r of batch.rows) {
          if (seen.has(r.reservationId))
            throw Error("Duplicate STH reservation. Cancel and restart to refresh the schedule.");
          seen.add(r.reservationId);
        }
        s.rows.push(...batch.rows);
        s.pages++;
        if (batch.more) {
          s.page++;
          s.expected = batch.total;
        } else {
          s.dayIndex++;
          s.page = 1;
          delete s.expected;
        }
      },
    });
  } else {
    for (const row of s.rows.filter((r) => !r.detail).slice(0, pace.limit)) {
      tasks.push({
        lookup: {
          name: "sth_delivery_details",
          input: {
            workOrderNumber: row.workOrder,
            customerOrderNumber: row.customerOrderNumber,
            reservationId: row.reservationId,
          },
        },
        accept(data) {
          row.detail = readDetail(data, row);
        },
      });
    }
  }
  const first = Math.max(started, pace.lastAt + pace.delayMs);
  let stop = false;
  const results = await Promise.all(
    tasks.map(async (task, index) => {
      const wait = first + index * pace.delayMs - Date.now();
      if (wait > 0) await pause(wait);
      if (stop) return null;
      const r = await attempt(read, task.lookup, task.accept);
      if (r.error) stop = true;
      return r;
    }),
  );
  const settled = results.filter((r) => r !== null);
  const now = Date.now();
  const paceNext = tune(
    pace,
    settled.map((r) => r.timing),
    started,
    now,
    dates,
  );
  s.pace = dates && s.dayIndex === s.dates.length ? currentPace(undefined, now) : paceNext;
  const hard = settled.find((r) => r.timing.outcome === "error");
  s.error =
    hard?.error ||
    (paceNext.failures > 2 || paceNext.retryAt - now > 60000 ? settled.find((r) => r.error)?.error : "") ||
    "";
  const complete = s.dayIndex === s.dates.length && s.rows.every((r) => r.detail);
  const phase = complete ? "complete" : s.dayIndex < s.dates.length ? "dates" : "details";
  await prisma.sthSync.updateMany({
    where: { id, active: "5288", revision: run.revision + 1 },
    data: {
      phase,
      state: s,
      claimedAt: null,
      revision: { increment: 1 },
      ...(complete ? { finishedAt: new Date(), active: null } : {}),
    },
  });
  return summary(await prisma.sthSync.findUniqueOrThrow({ where: { id } }), user);
}
