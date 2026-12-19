import { Prisma, type SthSync } from "@prisma/client";
import { prisma } from "./db/warehouse";
import { RelayError } from "./api-relay/model";
import { currentPace, pacingStats, tune, type Timing, type Pace } from "./dmp-pacing";
import { createHash } from "node:crypto";
import {
  sthTarget,
  missingTargets,
  readOrderPage,
  type SthTarget,
  readPage,
  readDetail,
  type SthRun,
  type SthLookup,
  type SthDelivery,
  type SthPlan,
} from "./sth";

export async function planTargets(plan: SthPlan) {
  if (plan.mode === "order") return { plan, targets: [] };
  const targets = new Map<string, SthTarget>();
  function add(order: string, work: string | null) {
    const target = sthTarget(order, work);
    if (target) targets.set(target.work, target);
  }
  for (const manifestDate of plan.dates) {
    const latest = await prisma.routeManifestSnapshot.findFirst({
      where: { manifestDate },
      orderBy: { revision: "desc" },
      select: {
        items: {
          where: { isServiceOrAccessory: false },
          select: { customerOrderNumber: true, dwoNumber: true, msnNumber: true },
        },
      },
    });
    for (const line of latest?.items ?? []) {
      add(line.customerOrderNumber, line.dwoNumber);
      add(line.customerOrderNumber, line.msnNumber);
    }
  }
  if (plan.mode === "morning") {
    const select = { orderNumber: true, trackingNumber: true };
    const since = new Date(Date.now() - 72 * 3600000);
    const [physical, incoming] = await Promise.all([
      prisma.propertyUnit.findMany({ select }),
      prisma.wmsInventoryItem.findMany({
        select,
        where: {
          OR: [
            { asnOpen: true },
            { reportPending: true, asnOnly: false },
            {
              asnOnly: false,
              status: { not: "Delivered" },
              OR: [{ firstSeenAt: { gte: since } }, { receivedDate: { gte: since.toISOString().slice(0, 10) } }],
            },
          ],
        },
      }),
    ]);
    for (const row of [...physical, ...incoming]) add(row.orderNumber, row.trackingNumber);
  }
  const sorted = [...targets.values()].sort((a, b) => a.work.localeCompare(b.work));
  const digest = createHash("sha256").update(JSON.stringify(sorted)).digest("hex");
  return { plan: { ...plan, targetCount: sorted.length, digest }, targets: sorted };
}
type State = {
  targets?: SthTarget[];
  orders?: string[];
  rejected?: { order: string; status: number }[];
  orderIndex?: number;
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
    mode: run.mode === "order" ? "order" : run.mode === "date" ? "date" : "morning",
    order: run.mode === "order" ? s.orders?.[0] : undefined,
    followUps: s.orders?.length,
    checkedOrders: s.orderIndex,
    dates: s.dates,
    phase: run.phase,
    started: run.startedAt.toISOString(),
    finished: run.finishedAt?.toISOString() ?? null,
    error: s.error,
    orders: s.rows.length,
    completed: s.pages + s.rows.filter((r) => r.detail).length,
    total: s.pages + s.rows.length + s.dates.length - s.dayIndex + (s.orders?.length ?? 0) - (s.orderIndex ?? 0),
    pacing: pacingStats(currentPace(s.pace, now), now),
  };
}
export async function recentSth(user: string) {
  return (await prisma.sthSync.findMany({ orderBy: { startedAt: "desc" }, take: 12 })).map((r) => summary(r, user));
}
export async function sthReport(id: string, user: string) {
  const run = await prisma.sthSync.findFirst({ where: { id, phase: "complete" } });
  if (!run) throw new RelayError("A complete STH report is not available.", 404);
  const s = run.state as State;
  return {
    run: summary(run, user),
    rows: s.rows,
    rejected: s.rejected,
    unmatched: missingTargets(s.targets ?? [], s.rows),
  };
}
export async function startSth(plan: SthPlan, userId: string, targets: SthTarget[] = []) {
  const state: State = {
    targets,
    orders: plan.order ? [plan.order] : [],
    orderIndex: 0,
    dates: plan.dates,
    dayIndex: 0,
    page: 1,
    pages: 0,
    rows: [],
    error: "",
  };
  try {
    const run = await prisma.sthSync.create({
      data: {
        userId,
        dispatch: plan.dispatch,
        mode: plan.mode,
        phase: plan.order ? "orders" : "dates",
        active: "5288",
        state,
      },
    });
    return summary(run, userId);
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")
      throw new RelayError("An STH sync is already open. Refresh to resume.", 409);
    throw e;
  }
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function attempt(
  read: Reader,
  lookup: SthLookup,
  accept: (data: unknown) => void,
  reject?: (status: number) => void,
) {
  const start = Date.now();
  function result(outcome: Timing["outcome"], error = "", retryAfter = 0) {
    return { timing: { outcome, elapsed: Date.now() - start, retryAfter }, error };
  }
  const busy = "STH is busy or timed out. Wait and resume.";
  try {
    const r = await read(lookup);
    if (r.status === 408 || r.status === 429 || (r.status && r.status >= 500) || /timed? ?out/i.test(r.error ?? ""))
      return result("busy", busy, r.retryAfter);
    if (reject && r.status && [400, 404, 422].includes(r.status)) {
      reject(r.status);
      return result("rejected");
    }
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
  const tasks: { lookup: SthLookup; accept: (data: unknown) => void; reject?: (status: number) => void }[] = [];
  const order = s.orders?.[s.orderIndex ?? 0];
  const listing = dates || !!order;
  if (listing) {
    const date = s.dates[s.dayIndex],
      page = s.page;
    tasks.push({
      lookup: order
        ? { name: "sth_by_order", input: { orderNumber: order, page } }
        : { name: "sth_by_date", input: { date, page } },
      // Never discard a partially read order. A rejected first page is reported separately from an empty match.
      reject:
        order && page === 1
          ? (status) => {
              (s.rejected ??= []).push({ order, status });
              s.pages++;
              s.orderIndex = (s.orderIndex ?? 0) + 1;
            }
          : undefined,
      accept(data) {
        const batch = order ? readOrderPage(data, order, page, s.expected) : readPage(data, date, page, s.expected);
        // A customer can have several work orders. Only import expected ones during an automatic follow-up.
        const wanted =
          order && run.mode !== "order"
            ? new Set(s.targets?.filter((t) => t.order === order).map((t) => t.work))
            : null;
        const seen = new Map(s.rows.map((r) => [r.reservationId, r]));
        const additions: SthDelivery[] = [];
        for (const r of batch.rows) {
          if (wanted && !wanted.has(r.workOrder)) continue;
          const prior = seen.get(r.reservationId);
          if (prior) {
            if (
              order &&
              !prior.byOrder &&
              prior.customerOrderNumber === r.customerOrderNumber &&
              prior.workOrder === r.workOrder
            )
              continue;
            throw Error("Duplicate STH reservation. Cancel and restart to refresh the schedule.");
          }
          seen.set(r.reservationId, r);
          additions.push(r);
        }
        s.rows.push(...additions);
        s.pages++;
        if (batch.more) {
          s.page++;
          s.expected = batch.total;
          return;
        }
        s.page = 1;
        delete s.expected;
        if (order) {
          s.orderIndex = (s.orderIndex ?? 0) + 1;
          return;
        }
        s.dayIndex++;
        if (s.dayIndex === s.dates.length)
          s.orders = [...new Set(missingTargets(s.targets ?? [], s.rows).map((t) => t.order))];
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
      const r = await attempt(read, task.lookup, task.accept, task.reject);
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
    listing,
  );
  const moreOrders = (s.orderIndex ?? 0) < (s.orders?.length ?? 0);
  s.pace = listing && s.dayIndex === s.dates.length && !moreOrders ? currentPace(undefined, now) : paceNext;
  const hard = settled.find((r) => r.timing.outcome === "error");
  s.error =
    hard?.error ||
    (paceNext.failures > 2 || paceNext.retryAt - now > 60000 ? settled.find((r) => r.error)?.error : "") ||
    "";
  const complete = s.dayIndex === s.dates.length && !moreOrders && s.rows.every((r) => r.detail);
  const phase = complete ? "complete" : s.dayIndex < s.dates.length ? "dates" : moreOrders ? "orders" : "details";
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
