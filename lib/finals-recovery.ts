import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "./db";
import { FinalsError } from "./finals";
import { matchFinalsLines, UNASSIGNED_LANE } from "./finals-core";
import { labelSchema, type InquiryCandidate } from "./wms-order-inquiry";

const id = z.string().trim().min(1).max(120);
export const recoveryRequest = z.discriminatedUnion("action", [
  z.object({ action: z.literal("lookup"), manifestItemId: id, connectionId: id }).strict(),
  z.object({ action: z.literal("approve"), reviewId: id, lane: id, lpns: z.array(labelSchema).min(1).max(500) }).strict(),
]);

const key = (s: string) => s.trim().toUpperCase();
const stale = () => new FinalsError("This review is no longer current. Refresh the board and look up the line again.", 409);

async function recoveryLine(db: Prisma.TransactionClient, reportId: string, manifestItemId: string) {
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
  const index = manifest.findIndex(m => m.id === manifestItemId);
  const line = manifest[index];
  if (!line || !line.customerOrderNumber.trim() || !line.sku.trim()) throw new FinalsError("Select a physical line with an order and SKU in this Final.");
  const links = matchFinalsLines(manifest, report.items.map(i => ({ ...i, orderNumber: i.customerOrderNumber })),
    (m, i) => key(i.routeCode) === key(m.routeCode) && i.stopNumber === m.stopNumber);
  const remaining = line.qty - links[index].length;
  if (remaining < 1) throw stale();
  const missing = manifest.filter((m, i) => m.qty > links[i].length).length;
  const route = key(line.routeCode);
  const lanes = [...new Set(report.items.filter(i => key(i.routeCode) === route && i.lane !== UNASSIGNED_LANE).map(i => i.lane))];
  if (!lanes.length) {
    const rules = await db.stagingLaneRule.findMany({ orderBy: [{ door: "asc" }, { letter: "asc" }] });
    const locked = rules.find(r => r.lockedRoute && key(r.lockedRoute) === route);
    const occupied = new Set(report.items.map(i => i.lane));
    const choices = locked ? [locked] : rules.filter(r => !r.blocked && !r.lockedRoute);
    lanes.push(...choices.filter(r => !occupied.has(r.lane)).map(r => r.lane));
    if (!lanes.length) lanes.push(UNASSIGNED_LANE);
  }
  return { report, line, remaining, missing, lanes };
}

type Lookup = (order: string, sku: string) => Promise<InquiryCandidate[]>;
export type RecoveryReview = Awaited<ReturnType<typeof reviewMissingLabels>>;

function compatible(row: { orderNumber: string; sku: string }, candidate: InquiryCandidate) {
  return key(row.orderNumber) === candidate.orderNumber && key(row.sku) === candidate.sku;
}

export async function reviewMissingLabels(reportId: string, manifestItemId: string, userId: string, lookup: Lookup) {
  const { report, line, remaining, lanes } = await recoveryLine(prisma, reportId, manifestItemId);
  const labels = await lookup(line.customerOrderNumber, line.sku);
  const used = new Set(report.items.map(item => key(item.lpn)));
  const stored = await prisma.wmsInventoryItem.findMany({ where: { lpn: { in: labels.map(c => c.lpn) } } });
  const candidates = labels.filter(c => {
    const row = stored.find(i => i.lpn === c.lpn);
    return !used.has(c.lpn) && (!row || compatible(row, c));
  });
  const excluded = labels.length - candidates.length;
  await prisma.finalsLpnReview.deleteMany({ where: { expiresAt: { lte: new Date() } } });
  const review = candidates.length ? await prisma.finalsLpnReview.create({
    data: { reportId, userId, manifestItemId, amendmentCount: report.amendmentCount, candidates,
      expiresAt: new Date(Date.now() + 10 * 60_000) },
  }) : null;
  return { reviewId: review?.id ?? null, remaining, lanes, excluded, candidates };
}

export async function approveMissingLabels(reportId: string, userId: string, selection: { reviewId: string; lane: string; lpns: string[] }) {
  return prisma.$transaction(async tx => {
    const review = await tx.finalsLpnReview.findFirst({
      where: { id: selection.reviewId, reportId, userId, expiresAt: { gt: new Date() } },
    });
    if (!review) throw stale();
    const { report, line, remaining, missing, lanes } = await recoveryLine(tx, reportId, review.manifestItemId);
    if (report.amendmentCount !== review.amendmentCount || !lanes.includes(selection.lane)) throw stale();
    const { lane, lpns } = selection;
    if (!lpns.length || lpns.length > remaining || new Set(lpns).size !== lpns.length) {
      throw new FinalsError("Select only the number of labels still missing from this line.");
    }
    const candidates = review.candidates as InquiryCandidate[];
    const amendmentNumber = report.amendmentCount + 1;
    const now = new Date();
    const updated = await tx.finalsReport.updateMany({
      where: { id: reportId, archivedAt: null, amendmentCount: review.amendmentCount },
      data: { amendedAt: now, amendmentCount: amendmentNumber, completedAt: null,
        skippedNoLpnCount: missing - Number(lpns.length === remaining) },
    });
    if (!updated.count) throw stale();
    const added = [];
    for (const lpn of lpns) {
      const candidate = candidates.find(c => c.lpn === lpn);
      if (!candidate || candidate.orderNumber !== key(line.customerOrderNumber) || candidate.sku !== key(line.sku) ||
        report.items.some(i => key(i.lpn) === lpn)) throw stale();
      const existing = await tx.wmsInventoryItem.findUnique({ where: { lpn } });
      if (existing && !compatible(existing, candidate)) throw stale();
      // Never replace an existing inventory record with a less complete inquiry.
      if (!existing) await tx.wmsInventoryItem.create({ data: {
        ...candidate, customerName: line.clientName, description: candidate.description || line.description,
        reportPending: true, supplement: { ...candidate, source: "order_inquiry", reportId, manifestItemId: line.id, userId },
      } });
      const row = existing ?? candidate;
      await tx.finalsItem.create({ data: {
        reportId, lane, routeCode: key(line.routeCode), driverName: line.driverName, stopNumber: line.stopNumber,
        customerOrderNumber: line.customerOrderNumber, dwoNumber: line.dwoNumber, clientName: line.clientName,
        lpn, sku: row.sku, description: row.description || line.description, trackingNumber: row.trackingNumber || line.dwoNumber,
        vendor: row.vendor || null, inventoryStatus: row.status, addedInAmendment: amendmentNumber,
      } });
      added.push({ lpn, lane, routeCode: line.routeCode, inventoryAdded: !existing });
    }
    await tx.finalsAmendment.create({ data: {
      reportId, amendmentNumber, createdByUserId: userId, fromManifestRevision: report.manifestRevision,
      toManifestRevision: report.manifestRevision, addedCount: added.length,
      summaryJson: { source: "order_inquiry", manifestItemId: line.id, addedLpns: added },
    } });
    await tx.finalsLpnReview.delete({ where: { id: review.id } });
    return { amendmentNumber, added: added.length, lane };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 10000 });
}
