import { readMarsExport, type MarsSnapshot } from "./mars/sync";
import { saveMarsImport } from "./mars/import";
import { Prisma, type SthSync } from "@prisma/client";
import { prisma } from "./db/warehouse";
import { RelayError } from "./api-relay/model";
import { currentPace, pacingStats, tune, type Timing, type Pace } from "./dmp-pacing";
import { warehouseCalendarDay } from "./pick-waves-manifest-core";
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
  if (plan.mode === "order" || plan.mode === "mars") return { plan, targets: [] };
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
              OR: [
                { firstSeenAt: { gte: since } },
                { receivedDate: { gte: since.toISOString().slice(0, 10) } },
              ],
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
export type SthState = {
  mars?: MarsSnapshot;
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
// A saved completion is evidence about one work order only. A newer lookup (including
// a miss) supersedes it. Never search back past changed or ambiguous reservations.
async function savedDeliveries(orders: string[]) {
  const latest = new Map<string, { row: SthDelivery; from: string }>();
  const history = await prisma.$queryRaw<{ entry: SthDelivery; started: Date; copies: bigint }[]>`
    WITH observations AS (
      SELECT s.id, s."startedAt" AS started, s."finishedAt" AS finished, r AS entry,
             r->>'customerOrderNumber' AS customer, r->>'workOrder' AS work
      FROM "SthSync" s, LATERAL jsonb_array_elements(s.state->'rows') r
      WHERE s.phase='complete' AND r->>'customerOrderNumber'=ANY(${orders}::text[])
    ), searches AS (
      SELECT customer, max(s."finishedAt") AS checked
      FROM "SthSync" s, LATERAL jsonb_array_elements_text(s.state->'orders') AS o(customer)
      WHERE s.phase='complete' AND customer=ANY(${orders}::text[]) GROUP BY customer
    )
    SELECT DISTINCT ON (customer,work) entry, started, count(*) OVER (PARTITION BY id,customer,work) AS copies
    FROM observations LEFT JOIN searches USING(customer)
    WHERE checked IS NULL OR finished >= checked
    ORDER BY customer,work,finished DESC,id DESC`;
  for (const { entry, started, copies } of history) {
    if (
      Number(copies) !== 1 ||
      !entry.detail?.items.length ||
      entry.deliveryStatus.toUpperCase() !== "COMPLETED" ||
      entry.detail.status.toUpperCase() !== "COMPLETED"
    )
      continue;
    latest.set(entry.workOrder, { row: entry, from: entry.detailFrom ?? started.toISOString() });
  }
  return latest;
}

function sameReservation(current: SthDelivery, saved: SthDelivery) {
  return (
    current.customerOrderNumber === saved.customerOrderNumber &&
    current.workOrder === saved.workOrder &&
    current.reservationId === saved.reservationId &&
    current.deliveryStatus.toUpperCase() === "COMPLETED" &&
    current.scheduledDeliveryDate === saved.scheduledDeliveryDate &&
    current.promisedDeliveryDate === saved.promisedDeliveryDate &&
    current.deliveryStartDateTime === saved.deliveryStartDateTime &&
    current.deliveryEndDateTime === saved.deliveryEndDateTime &&
    current.fulfillmentLocation === saved.fulfillmentLocation
  );
}

// Run once, after all schedule pages. Do not suppress fresh schedule evidence,
// a warehouse sighting, a new manifest assignment or a late receipt.
async function reuseCompleted(s: SthState) {
  const targets = s.targets ?? [];
  const orders = [
    ...new Set([
      ...targets.map((t) => t.order),
      ...s.rows
        .filter((r) => r.deliveryStatus.toUpperCase() === "COMPLETED")
        .map((r) => r.customerOrderNumber),
    ]),
  ];
  if (!orders.length) return;
  const saved = await savedDeliveries(orders);
  if (!saved.size) return;
  const work = [...saved.keys()];
  const [physical, incoming, manifest] = await Promise.all([
    prisma.propertyUnit.findMany({
      where: { unverifiedSince: null, orderNumber: { in: orders } },
      select: { orderNumber: true, trackingNumber: true, sku: true },
    }),
    prisma.wmsInventoryItem.findMany({
      where: { orderNumber: { in: orders }, trackingNumber: { in: work } },
      select: {
        trackingNumber: true,
        asnOpen: true,
        reportPending: true,
        asnOnly: true,
        firstSeenAt: true,
        receivedDate: true,
      },
    }),
    prisma.routeManifestItem.findMany({
      where: {
        customerOrderNumber: { in: orders },
        isServiceOrAccessory: false,
        OR: [{ dwoNumber: { in: work } }, { msnNumber: { in: work } }],
      },
      select: {
        dwoNumber: true,
        msnNumber: true,
        snapshot: { select: { createdAt: true, manifestDate: true } },
      },
    }),
  ]);
  for (const u of physical) {
    if (saved.has(u.trackingNumber)) saved.delete(u.trackingNumber);
    else if (!sthTarget(u.orderNumber, u.trackingNumber)) {
      for (const [key, { row }] of saved)
        if (row.customerOrderNumber === u.orderNumber && row.detail?.items.some((i) => i.skuNumber === u.sku))
          saved.delete(key);
    }
  }
  for (const w of incoming) {
    const prev = saved.get(w.trackingNumber);
    if (!prev) continue;
    if (
      w.asnOpen ||
      (!w.asnOnly &&
        (w.reportPending ||
          w.firstSeenAt.toISOString() > prev.from ||
          w.receivedDate > warehouseCalendarDay(new Date(prev.from))))
    )
      saved.delete(w.trackingNumber);
  }
  for (const m of manifest)
    for (const key of [m.dwoNumber, m.msnNumber]) {
      if (!key) continue;
      const prev = saved.get(key);
      if (
        prev &&
        (m.snapshot.createdAt.toISOString() > prev.from ||
          m.snapshot.manifestDate > prev.row.scheduledDeliveryDate)
      )
        saved.delete(key);
    }
  const current = new Set(s.rows.map((r) => r.workOrder));
  for (const row of s.rows) {
    const prev = saved.get(row.workOrder);
    if (prev && sameReservation(row, prev.row)) {
      row.detail = prev.row.detail;
      row.detailFrom = prev.from;
    }
  }
  // An absent prior appointment on a freshly queried date can be a reschedule.
  // If a sibling work order needs a lookup, use that live result for both.
  const missing = targets.filter((t) => !current.has(t.work));
  const candidates = new Map<string, SthDelivery>();
  const refresh = new Set<string>();
  for (const t of missing) {
    const prev = saved.get(t.work);
    if (
      !prev ||
      prev.row.customerOrderNumber !== t.order ||
      s.dates.includes(prev.row.scheduledDeliveryDate) ||
      s.rows.some((r) => r.reservationId === prev.row.reservationId)
    )
      refresh.add(t.order);
    else candidates.set(t.work, { ...prev.row, detailFrom: prev.from });
  }
  for (const row of candidates.values()) if (!refresh.has(row.customerOrderNumber)) s.rows.push(row);
}

function summary(run: SthSync, user: string): SthRun {
  const s = run.state as SthState;
  const now = Date.now();
  const reused = s.rows.filter((r) => r.detailFrom).length;
  return {
    id: run.id,
    mine: run.userId === user,
    dispatch: run.dispatch,
    mode: run.mode === "order" || run.mode === "date" || run.mode === "mars" ? run.mode : "morning",
    order: run.mode === "order" ? s.orders?.[0] : undefined,
    followUps: s.orders?.length,
    checkedOrders: s.orderIndex,
    dates: s.dates,
    phase: run.phase,
    started: run.startedAt.toISOString(),
    finished: run.finishedAt?.toISOString() ?? null,
    error: s.error,
    orders: s.rows.length,
    reused,
    marsCount: s.mars?.rows.length,
    marsAt: s.mars?.at,
    completed: Number(!!s.mars) + s.pages + s.rows.filter((r) => r.detail).length - reused,
    total:
      Number(!!s.mars || (run.mode !== "order" && !!run.active)) +
      s.pages +
      s.rows.length -
      reused +
      s.dates.length -
      s.dayIndex +
      (s.orders?.length ?? 0) -
      (s.orderIndex ?? 0),
    pacing: pacingStats(currentPace(s.pace, now), now),
  };
}
export async function recentSth(user: string) {
  return (await prisma.sthSync.findMany({ orderBy: { startedAt: "desc" }, take: 12 })).map((r) =>
    summary(r, user),
  );
}
export async function sthReport(id: string, user: string) {
  const run = await prisma.sthSync.findFirst({ where: { id, phase: "complete" } });
  if (!run) throw new RelayError("A complete STH report is not available.", 404);
  const s = run.state as SthState;
  return {
    run: summary(run, user),
    rows: s.rows,
    rejected: s.rejected,
    unmatched: missingTargets(s.targets ?? [], s.rows),
  };
}
export async function startSth(plan: SthPlan, userId: string, targets: SthTarget[] = []) {
  const state: SthState = {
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
        phase: plan.mode === "mars" ? "mars" : plan.order ? "orders" : "dates",
        active: "5288",
        state,
      },
    });
    return summary(run, userId);
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")
      throw new RelayError("A sync is already open. Refresh to resume.", 409);
    throw e;
  }
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function attempt(
  read: Reader,
  lookup: SthLookup,
  accept: (data: unknown) => void | Promise<void>,
  reject?: (status: number) => void,
) {
  const start = Date.now();
  function result(outcome: Timing["outcome"], error = "", retryAfter = 0) {
    return { timing: { outcome, elapsed: Date.now() - start, retryAfter }, error };
  }
  const busy = "STH is busy or timed out. Wait and resume.";
  try {
    const r = await read(lookup);
    if (
      r.status === 408 ||
      r.status === 429 ||
      (r.status && r.status >= 500) ||
      /timed? ?out/i.test(r.error ?? "")
    )
      return result("busy", busy, r.retryAfter);
    if (reject && r.status && [400, 404, 422].includes(r.status)) {
      reject(r.status);
      return result("rejected");
    }
    if (!r.ok || r.status !== 200 || !r.body)
      return result("error", "Check your STH sign-in and resume." + (r.status ? " HTTP " + r.status : ""));
    try {
      await accept(lookup.name === "mars_returns" ? r.body : JSON.parse(r.body));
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
  const s = run.state as SthState;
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
  // A separate last step keeps all completed STH reads if the download or import fails.
  if (run.phase === "mars") {
    let download: Awaited<ReturnType<typeof readMarsExport>> | undefined;
    const result = await attempt(read, { name: "mars_returns", input: {} }, async (body) => {
      download = await readMarsExport(String(body));
    });
    const where = { id, active: "5288", revision: run.revision + 1 };
    const now = Date.now();
    if (download) {
      const { parsed, rows, filename } = download;
      try {
        await prisma.$transaction(
          async (tx) => {
            // Win the lease before writing any returns. The batch and completed run publish together.
            const claimed = await tx.sthSync.updateMany({
              where,
              data: { revision: { increment: 1 }, claimedAt: null, active: null, phase: "complete" },
            });
            if (!claimed.count) return;
            const batch = await saveMarsImport(tx, parsed, filename, user);
            const mars = { at: new Date(now).toISOString(), batchId: batch.batchId, rows };
            await tx.sthSync.update({
              where: { id },
              data: {
                state: { ...s, mars, error: "" },
                finishedAt: new Date(),
              },
            });
          },
          { timeout: 60000 },
        );
        return summary(await prisma.sthSync.findUniqueOrThrow({ where: { id } }), user);
      } catch {
        s.error = "MARS could not be saved. Resume to retry the download.";
      }
    } else {
      s.pace = tune(pace, [result.timing], started, now, true);
      s.error =
        result.timing.outcome === "busy" && s.pace.failures <= 2 && s.pace.retryAt - now <= 60000
          ? ""
          : "MARS · " + result.error;
    }
    await prisma.sthSync.updateMany({
      where,
      data: { state: s, claimedAt: null, revision: { increment: 1 } },
    });
    return summary(await prisma.sthSync.findUniqueOrThrow({ where: { id } }), user);
  }
  const dates = s.dayIndex < s.dates.length;
  const tasks: { lookup: SthLookup; accept: (data: unknown) => void; reject?: (status: number) => void }[] =
    [];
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
        const batch = order
          ? readOrderPage(data, order, page, s.expected)
          : readPage(data, date, page, s.expected);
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
  if (dates && s.dayIndex === s.dates.length) {
    // If saved history is unavailable, fall back to a normal live sync.
    try {
      await reuseCompleted(s);
    } catch {
      console.warn("STH history unavailable, continuing with live checks.");
    }
    s.orders = [...new Set(missingTargets(s.targets ?? [], s.rows).map((t) => t.order))];
  }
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
  const sthDone = s.dayIndex === s.dates.length && !moreOrders && s.rows.every((r) => r.detail);
  const complete = sthDone && run.mode === "order";
  const phase = complete
    ? "complete"
    : sthDone
      ? "mars"
      : s.dayIndex < s.dates.length
        ? "dates"
        : moreOrders
          ? "orders"
          : "details";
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
