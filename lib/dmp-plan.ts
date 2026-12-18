import { createHash } from "node:crypto";
import { prisma } from "./db/warehouse";
import { shippingIdentifier } from "./scan-match";
import { parseLookup } from "./dmp-core";
import { physical, report, type Delivery, type Seed, type SyncPlan, type SyncTask } from "./dmp-deliveries";
import { warehouseCalendarDay } from "./pick-waves-manifest-core";
import { RelayError } from "./api-relay/model";

function offset(day: string, days: number) {
  return new Date(Date.parse(day) + days * 86400000).toISOString().slice(0, 10);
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
  const days = new Set([plan.previous, offset(today, -1), today, plan.dispatch]);
  const seeds = new Map<string, Seed>();
  const add = (s: Seed) => {
    // Keep the original key for the report even when only the MSN can be queried.
    const order = s.order.trim().toUpperCase();
    if (!order && !s.msn && !s.id) return;
    const key = JSON.stringify([order, s.id, s.msn, s.day]);
    if (!seeds.has(key)) seeds.set(key, { ...s, order });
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
            select: { customerOrderNumber: true, msnNumber: true },
          },
        },
      }),
    ),
  );
  for (const snapshot of snapshots)
    if (snapshot)
      for (const item of snapshot.items) {
        const msn = parseLookup("msn", item.msnNumber);
        add({
          order: item.customerOrderNumber,
          ...(msn ? { msn: msn.query } : {}),
          day: snapshot.manifestDate,
          reason: "Manifest",
        });
      }
  // A physical sighting remains relevant even if WMS reports delivery or drops the LPN.
  const units = await prisma.propertyUnit.findMany({
    select: { orderNumber: true, trackingNumber: true }, orderBy: { lpn: "asc" },
  });
  for (const unit of units) {
    const tracking = unit.trackingNumber.trim().toUpperCase();
    add({
      order: unit.orderNumber,
      ...(shippingIdentifier(tracking) === "MSN" ? { msn: tracking } : {}),
      reason: "Physical inventory",
    });
  }
  const [inventory, history, lastPartial] = await Promise.all([
    prisma.wmsInventoryItem.findMany({
      where: {
        OR: [{ asnOpen: true }, { reportPending: true }, { asnOnly: false, status: { not: "Delivered" } }],
      },
      select: { orderNumber: true, firstSeenAt: true, asnOpen: true, reportPending: true },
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
  const included = new Set([...seeds.values()].map((s) => s.order));
  for (const item of inventory) {
    const order = item.orderNumber.trim().toUpperCase();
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
    orders: new Set(seeds.map((s) => s.order)).size,
    targetedDates: new Set(
      seeds.filter((s) => s.day && s.day >= plan.today && !plan.dates.includes(s.day) &&
        (parseLookup("order", s.order) || parseLookup("id", s.id))).map((s) => s.day),
    ).size,
    digest: createHash("sha256").update(JSON.stringify(plan)).digest("hex"),
  };
}
