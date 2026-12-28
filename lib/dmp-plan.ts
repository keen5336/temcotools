import { createHash } from "node:crypto";
import { prisma } from "./db/warehouse";
import { sthTarget } from "./sth";
import { shippingIdentifier } from "./scan-match";
import { parseLookup } from "./dmp-core";
import { physical, report, type Delivery, type Seed, type SyncPlan, type SyncTask } from "./dmp-deliveries";
import { warehouseCalendarDay, nextDispatchDay } from "./pick-waves-manifest-core";
import { RelayError } from "./api-relay/model";

function offset(day: string, days: number) {
  return new Date(Date.parse(day) + days * 86400000).toISOString().slice(0, 10);
}

// Route Planner sometimes puts several appliance MSNs in one field. Only
// split when the entire value consists of complete, recognizable identifiers.
function applianceMsns(raw: string) {
  if (!raw || raw.length % 10 !== 0) return [];
  const parts = raw.match(/[A-Z0-9]{10}/g) ?? [];
  return parts.length * 10 === raw.length && parts.every((p) => shippingIdentifier(p) === "MSN")
    ? [...new Set(parts)]
    : [];
}

// A snapshot of candidates, never an assertion of physical presence.
export async function makePlan(dispatch: unknown, mode: unknown, budget: unknown): Promise<SyncPlan> {
  const query = parseLookup("date", dispatch);
  if (
    !query ||
    !(mode === "morning" || mode === "date") ||
    typeof budget !== "number" ||
    ![0, 10, 25, 50].includes(budget)
  )
    throw new RelayError("Check the date, sync type and lookup limit.");
  const today = warehouseCalendarDay();
  const plan: SyncPlan = {
    today,
    mode,
    dispatch: query.query,
    dates: [query.query],
    seeds: [],
    budget,
    previous: null,
    inventoryAt: null,
    skippedDates: 0,
  };
  if (mode === "date") return plan;
  const [previous, sync] = await Promise.all([
    prisma.routeManifestSnapshot.findFirst({
      where: { manifestDate: { lt: today }, physicalCount: { gt: 0 } },
      orderBy: { manifestDate: "desc" },
      select: { manifestDate: true },
    }),
    prisma.wmsInventorySync.findFirst({ orderBy: { createdAt: "desc" }, select: { createdAt: true } }),
  ]);
  plan.inventoryAt = sync?.createdAt.toISOString() ?? null;
  plan.previous = previous?.manifestDate ?? offset(today, -1);
  const next = nextDispatchDay(today);
  const days = new Set([plan.previous, offset(today, -1), today, plan.dispatch, next, nextDispatchDay(next)]);
  const seeds = new Map<string, Seed>();
  const add = (
    { msn, ...seed }: Seed,
    { dwo, tracking }: { dwo?: string | null; tracking?: string } = {},
  ) => {
    // Classify the line, never the whole order. STH can sync independently.
    const order = seed.order.trim().toUpperCase();
    const raw = (tracking ?? msn)?.trim().toUpperCase() ?? "";
    if (sthTarget(order, raw)) return;
    const identifiers = applianceMsns(raw);
    if (!identifiers.length && sthTarget(order, dwo ?? null)) return;
    // Preserve other valid manifest identifiers and the original order key
    // for UUID recovery. Physical tracking fields may also contain non-MSNs.
    const fallback = parseLookup("msn", msn)?.query;
    for (const value of identifiers.length ? identifiers : [fallback]) {
      if (!order && !value && !seed.id) continue;
      const key = JSON.stringify([order, seed.id, value, seed.day, seed.lpn]);
      if (!seeds.has(key)) seeds.set(key, { ...seed, order, ...(value ? { msn: value } : {}) });
    }
  };
  const snapshots = await Promise.all(
    [...days].map((manifestDate) =>
      prisma.routeManifestSnapshot.findFirst({
        where: { manifestDate },
        orderBy: { revision: "desc" },
        select: {
          manifestDate: true,
          items: {
            where: { isServiceOrAccessory: false },
            orderBy: { rowIndex: "asc" },
            select: { customerOrderNumber: true, msnNumber: true, dwoNumber: true },
          },
        },
      }),
    ),
  );
  for (const snapshot of snapshots)
    if (snapshot)
      for (const item of snapshot.items) {
        add(
          {
            order: item.customerOrderNumber,
            msn: item.msnNumber ?? undefined,
            day: snapshot.manifestDate,
            reason: "Manifest",
          },
          { dwo: item.dwoNumber },
        );
      }
  // A physical sighting remains relevant even if WMS reports delivery or drops the LPN.
  const units = await prisma.propertyUnit.findMany({
    select: { lpn: true, sku: true, serialNumber: true, orderNumber: true, trackingNumber: true }, orderBy: { lpn: "asc" },
  });
  const unitRows = await prisma.wmsInventoryItem.findMany({
    where: { lpn: { in: units.map(u => u.lpn) } },
    select: { lpn: true, sku: true, orderNumber: true, serialNumber: true, trackingNumber: true },
  });
  const latest = new Map(unitRows.map(i => [i.lpn, i]));
  for (const unit of units) {
    const row = latest.get(unit.lpn);
    const current = row?.orderNumber === unit.orderNumber && row.sku === unit.sku ? row : null;
    add({ order: unit.orderNumber, reason: "Physical inventory", lpn: unit.lpn,
      sku: unit.sku.trim().toUpperCase(), serial: (current?.serialNumber || unit.serialNumber).trim().toUpperCase() },
      { tracking: current?.trackingNumber || unit.trackingNumber });
  }
  const [rows, history, lastPartial] = await Promise.all([
    prisma.wmsInventoryItem.findMany({
      where: {
        OR: [{ asnOpen: true }, { reportPending: true }, { asnOnly: false, status: { not: "Delivered" } }],
      },
      select: { orderNumber: true, trackingNumber: true, firstSeenAt: true, asnOpen: true, reportPending: true, lpn: true, sku: true, serialNumber: true },
      orderBy: [{ firstSeenAt: "desc" }, { lpn: "asc" }],
    }),
    prisma.dmpDelivery.findMany({
      where: { day: { gte: offset(today, -7) } },
      select: { orderNumber: true, day: true, outcome: true, observation: true },
      orderBy: [{ day: "asc" }, { referenceId: "asc" }],
    }),
    prisma.dmpSync.findFirst({
      where: { phase: { in: ["limited", "complete"] }, plan: { path: ["mode"], equals: "morning" } },
      orderBy: { startedAt: "desc" },
      select: { deferred: true, plan: true },
    }),
  ]);
  const inventory = rows.filter((i) => !sthTarget(i.orderNumber, i.trackingNumber));
  const relevant = new Set([
    ...inventory.map((i) => i.orderNumber.trim().toUpperCase()),
    ...[...seeds.values()].map((s) => s.order),
  ]);
  const known = new Set(history.map((h) => h.orderNumber));
  // Resolved attempts can reappear in every order history. Only chase open ones.
  const decisions = report(
    plan,
    [
      {
        kind: "date",
        query: today,
        reason: "Saved evidence",
        deliveries: history.map((h) => h.observation as Delivery),
      },
    ],
    [],
  ).decisions;
  const resolved = new Set(
    decisions.filter((d) => ["Rescheduled", "Later delivery"].includes(d.flag)).map((d) => d.delivery.id),
  );
  const uncovered = new Set<string>();
  for (const row of history) {
    const d = row.observation as Delivery;
    if (!d.order || !d.lines.some(physical)) continue;
    if (row.outcome === "Missed with attempt") {
      if (!resolved.has(d.id)) add({ order: d.order, id: d.id, reason: "Unresolved attempt" });
    } else if (!["Delivered", "Cancelled"].includes(row.outcome) && relevant.has(d.order)) {
      // Limit full-day reports, never discard the appointments beyond them.
      // followUps deduplicates missing orders and fallbackTasks verifies missing IDs.
      if (row.day >= today && !days.has(row.day)) {
        if (days.size < 12) days.add(row.day);
        else if (!parseLookup("order", d.order) && !parseLookup("id", d.id)) uncovered.add(row.day);
      }
      add({ order: d.order, id: d.id, day: d.day, reason: "Previous appointment" });
    }
  }
  plan.skippedDates = uncovered.size;
  // Carry over an approved incomplete morning's remaining candidates, including
  // new inventory that may now be older than the initial discovery window.
  if (lastPartial) {
    const prior = lastPartial.plan as SyncPlan;
    const outstanding = new Set((lastPartial.deferred as SyncTask[]).map((t) => t.kind + ":" + t.query));
    for (const s of prior.seeds)
      if (
        relevant.has(s.order) &&
        (outstanding.has("order:" + s.order) ||
          outstanding.has("id:" + s.id) ||
          outstanding.has("msn:" + s.msn))
      )
        add(s);
  }
  const cutoff = (sync?.createdAt.getTime() ?? Date.now()) - 72 * 3600000;
  const physicalLpns = new Set(units.map(u => u.lpn));
  const included = new Set([...seeds.values()].map((s) => s.order));
  for (const item of inventory) {
    const order = item.orderNumber.trim().toUpperCase();
    if (item.serialNumber && !physicalLpns.has(item.lpn) &&
        (item.asnOpen || item.reportPending || item.firstSeenAt.getTime() >= cutoff)) {
      add({ order, lpn: item.lpn, sku: item.sku.trim().toUpperCase(), serial: item.serialNumber.trim().toUpperCase(),
        reason: "New inventory" }, { tracking: item.trackingNumber });
      included.add(order);
      continue;
    }
    if (
      !known.has(order) &&
      !included.has(order) &&
      (item.asnOpen || item.reportPending || item.firstSeenAt.getTime() >= cutoff)
    ) {
      add({ order, reason: item.asnOpen ? "Open ASN" : "New inventory" });
      included.add(order);
    }
  }
  plan.dates = [...days];
  plan.seeds = [...seeds.values()];
  return plan;
}

export function preview(plan: SyncPlan) {
  const { seeds, ...summary } = plan;
  return {
    ...summary,
    physicalOrders: new Set(seeds.filter(s => s.reason === "Physical inventory" &&
      parseLookup("order", s.order)).map(s => s.order)).size,
    orders: new Set(seeds.map((s) => s.order)).size,
    targetedDates: new Set(
      seeds.filter((s) => s.day && s.day >= plan.today && !plan.dates.includes(s.day) &&
        (parseLookup("order", s.order) || parseLookup("id", s.id))).map((s) => s.day),
    ).size,
    digest: createHash("sha256").update(JSON.stringify(plan)).digest("hex"),
  };
}
