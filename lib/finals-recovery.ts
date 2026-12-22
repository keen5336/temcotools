import { lanePools, routeGroup, sortOpenLanes, stagingConfig } from "./staging-lanes-core";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db/warehouse";
import { FinalsError } from "./finals";
import { matchFinalsLines, UNASSIGNED_LANE } from "./finals-core";
import { labelSchema, type InquiryCandidate } from "./wms-order-inquiry";

const id = z.string().trim().min(1).max(120);
const selection = z.object({ reviewId: id, lane: id, lpns: z.array(labelSchema).min(1).max(500) }).strict();
type Selection = z.infer<typeof selection>;
export const recoveryRequest = z.discriminatedUnion("action", [
  z.object({ action: z.literal("lookup"), manifestItemId: id, connectionId: id }).strict(),
  z.object({ action: z.literal("lookupOrder"), manifestItemId: id, connectionId: id, amendments: z.number().int().nonnegative() }).strict(),
  selection.extend({ action: z.literal("approve") }),
  z.object({ action: z.literal("approveBatch"), selections: z.array(selection).min(1).max(2000) }).strict(),
]);

const key = (s: string) => s.trim().toUpperCase();
const stale = () => new FinalsError("This review is no longer current. Refresh the board and look up the line again.", 409);

async function recoveryContext(db: Prisma.TransactionClient, reportId: string) {
  const report = await db.finalsReport.findUnique({
    where: { id: reportId },
    select: {
      archivedAt: true, amendmentCount: true, manifestRevision: true,
      manifestSnapshot: { select: { items: {
        where: { isServiceOrAccessory: false }, orderBy: { rowIndex: "asc" },
        select: { id: true, routeCode: true, stopNumber: true, driverName: true, customerOrderNumber: true,
          sku: true, description: true, qty: true, clientName: true, dwoNumber: true, isServiceOrAccessory: true },
      } } },
      items: { where: { removedInAmendment: null }, orderBy: { lpn: "asc" },
        select: { lane: true, routeCode: true, stopNumber: true, lpn: true, customerOrderNumber: true, sku: true } },
    },
  });
  if (!report || report.archivedAt) throw new FinalsError("Open an active Final to recover labels.", 409);
  const manifest = report.manifestSnapshot.items;
  const links = matchFinalsLines(manifest, report.items.map(i => ({ ...i, orderNumber: i.customerOrderNumber })),
    (m, i) => key(i.routeCode) === key(m.routeCode) && i.stopNumber === m.stopNumber);
  const missing = manifest.flatMap((line, i) => {
    const remaining = line.qty - links[i].length;
    return remaining > 0 ? [{ line, remaining }] : [];
  });
  const occupied = new Set(report.items.map(i => i.lane));
  const routes = new Map<string, string[]>();
  for (const item of report.items) {
    const route = key(item.routeCode);
    const lanes = routes.get(route) ?? [];
    if (item.lane !== UNASSIGNED_LANE && !lanes.includes(item.lane)) lanes.push(item.lane);
    if (lanes.length) routes.set(route, lanes);
  }
  const [rules, saved] = missing.some(m => !routes.has(key(m.line.routeCode)))
    ? await Promise.all([db.stagingLaneRule.findMany(), db.stagingLaneConfig.findUnique({ where: { id: "default" } })])
    : [[], null] as const;
  const config = stagingConfig(saved);
  const pools = lanePools(sortOpenLanes(rules, config), config.doorZones);
  const gaps = new Map(missing.map(({ line, remaining }) => {
    const route = key(line.routeCode);
    const lanes = routes.get(route) ?? [];
    if (!lanes.length) {
      const locked = rules.find(r => r.lockedRoute && key(r.lockedRoute) === route);
      const group = routeGroup(route);
      const choices = locked ? [locked] : group ? [...pools[group], ...pools.shared] : pools.shared;
      lanes.push(...choices.filter(r => !occupied.has(r.lane)).map(r => r.lane));
      if (!lanes.length) lanes.push(UNASSIGNED_LANE);
    }
    return [line.id, { line, remaining, lanes, route }];
  }));
  return { report, gaps, occupied, used: new Set(report.items.map(i => key(i.lpn))) };
}

function compatible(row: { orderNumber: string; sku: string }, candidate: InquiryCandidate) {
  return key(row.orderNumber) === candidate.orderNumber && key(row.sku) === candidate.sku;
}

type Lookup = (order: string, skus: string[]) => Promise<InquiryCandidate[]>;
export type RecoveryReview = Awaited<ReturnType<typeof reviewMissingOrder>>[number];

// With an amendment number the client is walking the board one order at a time.
// The server derives every requested SKU from the locked manifest.
export async function reviewMissingOrder(reportId: string, manifestItemId: string, userId: string, lookup: Lookup, amendments?: number) {
  const { report, gaps, used } = await recoveryContext(prisma, reportId);
  const anchor = gaps.get(manifestItemId);
  if (!anchor || (amendments !== undefined && amendments !== report.amendmentCount)) throw stale();
  const order = key(anchor.line.customerOrderNumber);
  if (!order || !key(anchor.line.sku)) throw new FinalsError("Select a physical line with an order and SKU in this Final.");
  const targets = amendments === undefined ? [anchor] : [...gaps.values()].filter(g =>
    key(g.line.customerOrderNumber) === order && key(g.line.sku));
  const labels = await lookup(order, [...new Set(targets.map(g => key(g.line.sku)))]);
  const stored = await prisma.wmsInventoryItem.findMany({
    where: { lpn: { in: labels.map(c => c.lpn) } }, select: { lpn: true, orderNumber: true, sku: true },
  });
  const inventory = new Map(stored.map(row => [row.lpn, row]));
  const results = targets.map(({ line, remaining, lanes, route }) => {
    const matching = labels.filter(c => c.orderNumber === order && c.sku === key(line.sku));
    const candidates = matching.filter(c => {
      const row = inventory.get(c.lpn);
      return !used.has(c.lpn) && (!row || compatible(row, c));
    });
    return { manifestItemId: line.id, order, route, stop: line.stopNumber, sku: line.sku, description: line.description,
      remaining, lanes, excluded: matching.length - candidates.length, candidates };
  });
  const expiresAt = new Date(Date.now() + (amendments === undefined ? 10 : 30) * 60_000);
  await prisma.finalsLpnReview.deleteMany({ where: { expiresAt: { lte: new Date() } } });
  const reviews = await prisma.finalsLpnReview.createManyAndReturn({
    data: results.filter(r => r.candidates.length).map(({ manifestItemId, candidates }) => ({
      reportId, userId, manifestItemId, amendmentCount: report.amendmentCount, candidates, expiresAt,
    })),
    select: { id: true, manifestItemId: true },
  });
  const ids = new Map(reviews.map(row => [row.manifestItemId, row.id]));
  return results.map(r => ({ ...r, reviewId: ids.get(r.manifestItemId) ?? null }));
}

export async function reviewMissingLabels(reportId: string, manifestItemId: string, userId: string,
  lookup: (order: string, sku: string) => Promise<InquiryCandidate[]>) {
  const [review] = await reviewMissingOrder(reportId, manifestItemId, userId, (order, [sku]) => lookup(order, sku));
  return review;
}

export async function approveMissingLabels(reportId: string, userId: string, input: Selection | Selection[]) {
  const selections = Array.isArray(input) ? input : [input];
  if (!selections.length) throw new FinalsError("Select at least one label.");
  return prisma.$transaction(async tx => {
    const { report, gaps, used, occupied } = await recoveryContext(tx, reportId);
    const reviews = await tx.finalsLpnReview.findMany({
      where: { id: { in: selections.map(s => s.reviewId) }, reportId, userId,
        amendmentCount: report.amendmentCount, expiresAt: { gt: new Date() } },
    });
    const byId = new Map(reviews.map(r => [r.id, r]));
    if (reviews.length !== selections.length || new Set(reviews.map(r => r.manifestItemId)).size !== reviews.length) throw stale();
    const stored = await tx.wmsInventoryItem.findMany({ where: { lpn: { in: selections.flatMap(s => s.lpns) } } });
    const inventory = new Map(stored.map(row => [row.lpn, row]));
    const newLanes = new Map<string, string>();
    const newRoutes = new Map<string, string>();
    const amendmentNumber = report.amendmentCount + 1;
    const additions: Prisma.WmsInventoryItemCreateManyInput[] = [];
    const items: Prisma.FinalsItemCreateManyInput[] = [];
    const added = [];
    let missing = gaps.size;

    for (const { reviewId, lane, lpns } of selections) {
      const review = byId.get(reviewId)!;
      const gap = gaps.get(review.manifestItemId);
      if (!gap || !gap.lanes.includes(lane)) throw stale();
      const { line, remaining, route } = gap;
      if (!lpns.length || lpns.length > remaining) throw new FinalsError("Check how many labels this line still needs.");
      if (!occupied.has(lane) && lane !== UNASSIGNED_LANE) {
        if ((newLanes.has(lane) && newLanes.get(lane) !== route) || (newRoutes.has(route) && newRoutes.get(route) !== lane)) {
          throw new FinalsError("Choose a separate staging lane for each new route.");
        }
        newLanes.set(lane, route);
        newRoutes.set(route, lane);
      }
      if (lpns.length === remaining) missing--;
      const candidates = review.candidates as InquiryCandidate[];
      for (const lpn of lpns) {
        const candidate = candidates.find(c => c.lpn === lpn);
        if (!candidate || candidate.orderNumber !== key(line.customerOrderNumber) || candidate.sku !== key(line.sku) || used.has(lpn)) throw stale();
        used.add(lpn);
        const existing = inventory.get(lpn);
        if (existing && !compatible(existing, candidate)) throw stale();
        if (!existing) additions.push({
          ...candidate, customerName: line.clientName, description: candidate.description || line.description,
          reportPending: true, supplement: { ...candidate, source: "order_inquiry", reportId, manifestItemId: line.id, userId },
        });
        const row = existing ?? candidate;
        items.push({
          reportId, lane, routeCode: route, driverName: line.driverName, stopNumber: line.stopNumber,
          customerOrderNumber: line.customerOrderNumber, dwoNumber: line.dwoNumber, clientName: line.clientName,
          lpn, sku: row.sku, description: row.description || line.description, trackingNumber: row.trackingNumber || line.dwoNumber,
          vendor: row.vendor || null, inventoryStatus: row.status, addedInAmendment: amendmentNumber,
        });
        added.push({ lpn, lane, routeCode: route, manifestItemId: line.id, inventoryAdded: !existing });
      }
    }
    const updated = await tx.finalsReport.updateMany({
      where: { id: reportId, archivedAt: null, amendmentCount: report.amendmentCount },
      data: { amendedAt: new Date(), amendmentCount: amendmentNumber, completedAt: null, skippedNoLpnCount: missing },
    });
    if (!updated.count) throw stale();
    if (additions.length) await tx.wmsInventoryItem.createMany({ data: additions });
    await tx.finalsItem.createMany({ data: items });
    await tx.finalsAmendment.create({ data: {
      reportId, amendmentNumber, createdByUserId: userId, fromManifestRevision: report.manifestRevision,
      toManifestRevision: report.manifestRevision, addedCount: added.length,
      summaryJson: { source: "order_inquiry", ...(reviews.length === 1 ? { manifestItemId: reviews[0].manifestItemId } : {}), addedLpns: added },
    } });
    await tx.finalsLpnReview.deleteMany({ where: { id: { in: [...byId.keys()] } } });
    return { amendmentNumber, added: added.length, lane: selections.length === 1 ? selections[0].lane : null };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 10000 });
}
