import { createHash } from "node:crypto";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "./db/warehouse";
import { RelayError } from "./api-relay/model";
import { warehouseCalendarDay } from "./pick-waves-manifest-core";
import { report, reviewManager } from "./property-reviews";
import { receipt } from "./property-receipt";
import { isSthUnit } from "./property-sth";
import { classify, type Review } from "./ship-to-home-core";
import type { SthDelivery } from "./sth";
import type { AsnUnit } from "./wms-receiving";
type Tx = Prisma.TransactionClient;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const iso = (d?: Date | null) => d?.toISOString() ?? "";
const unit = {
  lpn: true,
  orderNumber: true,
  sku: true,
  trackingNumber: true,
  serialNumber: true,
  receivedDate: true,
} as const;

// Choose all reservations from the most recent successful check per work order.
// An explicit customer lookup that found nothing supersedes an older result.
async function reservations(tx: Tx, orders: string[]) {
  const index = new Map<string, SthDelivery[]>();
  if (!orders.length) return index;
  const matches = await tx.$queryRaw<{ entry: SthDelivery }[]>`
 WITH checks AS (
   SELECT customer, max(s."finishedAt") checked FROM "SthSync" s,
    LATERAL jsonb_array_elements_text(s.state->'orders') AS o(customer)
    WHERE s.phase='complete' AND s.mode <> 'mars' AND customer=ANY(${orders}::text[]) GROUP BY customer
 ), ranked AS (
   SELECT r AS entry, dense_rank() OVER(PARTITION BY r->>'customerOrderNumber',r->>'workOrder' ORDER BY s."finishedAt" DESC,s.id DESC) AS ranking
   FROM "SthSync" s CROSS JOIN LATERAL jsonb_array_elements(s.state->'rows') r
   LEFT JOIN checks ON customer=r->>'customerOrderNumber'
   WHERE s.phase='complete' AND s.mode <> 'mars' AND s."finishedAt" IS NOT NULL
    AND r->>'customerOrderNumber'=ANY(${orders}::text[]) AND (checked IS NULL OR s."finishedAt">=checked)
 ) SELECT entry FROM ranked WHERE ranking=1`;
  for (const { entry } of matches) index.set(entry.workOrder, [...(index.get(entry.workOrder) ?? []), entry]);
  return index;
}

async function readBoard(tx: Tx) {
  const today = warehouseCalendarDay();
  const last = await tx.propertyAudit.findFirst({
    where: { mode: "walk", finishedAt: { not: null } },
    orderBy: { startedAt: "desc" },
    select: { id: true, finishedAt: true },
  });
  const audit = last ? await report(tx, last.id, "reconciliation") : null;
  const count = new Map(audit?.rows.filter((r) => r.kind === "STH" && r.lpn).map((r) => [r.lpn, r]));
  const first = await tx.propertyAudit.findFirst({
    where: { mode: { in: ["walk", "baseline", "recovery"] } },
    orderBy: { startedAt: "asc" },
    select: { startedAt: true },
  });
  const firstSync = await tx.wmsInventorySync.findFirst({
    orderBy: { createdAt: "asc" },
    select: { createdAt: true },
  });
  const since = warehouseCalendarDay(first?.startedAt ?? firstSync?.createdAt);
  const wms = await tx.wmsInventorySync.findFirst({
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  const sth = await tx.sthSync.findFirst({
    where: { phase: "complete", mode: { in: ["date", "morning"] } },
    orderBy: { finishedAt: "desc" },
    select: { finishedAt: true },
  });
  const revisions = await tx.routeManifestSnapshot.findMany({
    where: { manifestDate: { gte: today } },
    orderBy: [{ manifestDate: "asc" }, { revision: "desc" }],
    distinct: ["manifestDate"],
    select: { id: true, manifestDate: true },
  });
  const plans = await tx.routeManifestItem.findMany({
    where: { snapshotId: { in: revisions.map((r) => r.id) }, isServiceOrAccessory: false },
    select: {
      lpn: true,
      customerOrderNumber: true,
      sku: true,
      dwoNumber: true,
      msnNumber: true,
      routeCode: true,
      snapshot: { select: { manifestDate: true } },
    },
  });
  const physical = new Map(
    (await tx.propertyUnit.findMany({ select: { ...unit, lastSeenAt: true } }))
      .filter(isSthUnit)
      .map((u) => [u.lpn, u]),
  );
  const finals = await tx.finalsItem.findMany({
    where: { removedInAmendment: null, report: { archivedAt: null, dispatchDate: { gte: since } } },
    orderBy: [{ report: { createdAt: "desc" } }, { finalizedAt: "desc" }],
    select: {
      lpn: true,
      customerOrderNumber: true,
      sku: true,
      trackingNumber: true,
      description: true,
      routeCode: true,
      lane: true,
      finalizedAt: true,
      finalizedMethod: true,
      report: { select: { dispatchDate: true } },
    },
  });
  const lanes = new Map<string, (typeof finals)[number]>();
  for (const f of finals) {
    if (
      !f.lpn ||
      !isSthUnit({
        ...f,
        orderNumber: f.customerOrderNumber,
        trackingNumber: f.trackingNumber ?? "",
        serialNumber: "",
      })
    )
      continue;
    if (!lanes.has(f.lpn)) lanes.set(f.lpn, f);
  }
  // WMS contains years of historical deliveries. Anchor the ongoing list in
  // physical counts, current ASNs, Finals and receipts since tracking began.
  const lpns = new Set([...physical.keys(), ...count.keys(), ...lanes.keys()]);
  const inventory = await tx.wmsInventoryItem.findMany({
    where: {
      OR: [
        { lpn: { in: [...lpns] } },
        { asnOpen: true },
        { receivedDate: { gte: since } },
        {
          asnLastSeenAt: { gte: first?.startedAt ?? firstSync?.createdAt ?? new Date() },
          asn: { path: ["received"], equals: true },
        },
      ],
    },
    select: { ...unit, description: true, asn: true, asnOnly: true, asnOpen: true, reportPending: true },
  });
  const stock = new Map(inventory.map((r) => [r.lpn, r]));
  for (const w of inventory) if (isSthUnit(w)) lpns.add(w.lpn);
  const candidates = [];
  for (const lpn of lpns) {
    const p = physical.get(lpn),
      w = stock.get(lpn),
      c = count.get(lpn),
      f = lanes.get(lpn);
    const orderNumber = p?.orderNumber || c?.orderNumber || w?.orderNumber || f?.customerOrderNumber || "";
    const sku = p?.sku || c?.sku || w?.sku || f?.sku || "";
    const trackingNumber =
      p?.trackingNumber || c?.trackingNumber || w?.trackingNumber || f?.trackingNumber || "";
    const mismatch = (o?: string, s?: string, t?: string | null) =>
      !!((o && o !== orderNumber) || (s && s !== sku) || (t && t !== trackingNumber));
    const conflict =
      mismatch(w?.orderNumber, w?.sku, w?.trackingNumber) ||
      mismatch(c?.orderNumber, c?.sku, c?.trackingNumber) ||
      mismatch(f?.customerOrderNumber, f?.sku, f?.trackingNumber) ||
      !!c?.issues.some((i) => i.topic === "identity");
    const raw = w?.asn as AsnUnit | null;
    const asn = raw?.lpn === lpn && raw.orderNumber === orderNumber && raw.sku === sku ? raw : null;
    const date = w && !conflict ? receipt(w) : null;
    const receivedDate =
      [date, p?.receivedDate, c?.receivedDate]
        .filter((d): d is string => !!d && d <= today)
        .sort()
        .at(-1) ?? null;
    const received = !!(receivedDate || asn?.received);
    const incoming = !!w?.asnOpen && !received;
    const seen = iso(p?.lastSeenAt) || c?.observed || "";
    const missing =
      !!c &&
      !c.observed &&
      c.issues.some((i) => ["locate", "critical", "history"].includes(i.topic) && i.state !== "Resolved");
    if (!received && !incoming && !seen && !f?.finalizedAt && !missing) continue;
    const [route = "", lane = ""] = c?.route.split(" · ") ?? [];
    const identity = digest([lpn, orderNumber, sku, trackingNumber]);
    candidates.push({
      lpn,
      identity,
      orderNumber,
      sku,
      trackingNumber,
      description: w?.description || f?.description || "",
      receipt: receivedDate,
      received,
      incoming,
      eta: incoming ? (asn?.eta ?? "") : "",
      seen,
      missing,
      unverified:
        !!last &&
        !c?.observed &&
        seen <= iso(last.finishedAt) &&
        !!receivedDate &&
        receivedDate < (audit?.day ?? "") &&
        !incoming,
      conflict,
      route: f?.routeCode || route,
      lane: f?.lane || lane,
      dispatch: f?.report.dispatchDate || (route ? audit?.dispatch : "") || "",
      finalized: iso(f?.finalizedAt),
      method: f?.finalizedMethod || "",
      auditId: c?.issues.length ? (last?.id ?? "") : "",
      match: JSON.stringify([orderNumber, trackingNumber, sku]),
    });
  }
  const deliveries = await reservations(tx, [...new Set(candidates.map((c) => c.orderNumber))]);
  const history = new Map<string, Review[]>();
  for (const e of await tx.shipToHomeReview.findMany({
    where: { identity: { in: candidates.map((c) => c.identity) } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  })) {
    const entries = history.get(e.identity) ?? [];
    entries.push({
      reason: e.reason as Review["reason"],
      note: e.note,
      reviewDay: e.reviewDay,
      by: e.actorName,
      at: iso(e.createdAt),
    });
    history.set(e.identity, entries);
  }
  const copies = new Map<string, number>();
  for (const c of candidates) copies.set(c.match, (copies.get(c.match) ?? 0) + 1);
  const rows = candidates.map(({ match, ...c }) => {
    // A planned route suppresses routing suggestions, but never counts as a Finals scan.
    if (!c.finalized && (!c.dispatch || c.dispatch < today)) {
      const planned = plans.filter(
        (p) =>
          p.customerOrderNumber === c.orderNumber &&
          p.sku === c.sku &&
          (p.lpn
            ? p.lpn === c.lpn
            : !!c.trackingNumber && [p.dwoNumber, p.msnNumber].includes(c.trackingNumber)),
      );
      if (planned.length === 1 && (planned[0].lpn || copies.get(match) === 1)) {
        c.route = planned[0].routeCode;
        c.dispatch = planned[0].snapshot.manifestDate;
        c.lane = "";
      } else if (planned.length) c.conflict = true;
    }
    const events = history.get(c.identity) ?? [];
    const values = deliveries.get(c.trackingNumber) ?? [];
    const result = classify({
      ...c,
      today,
      countedAt: iso(last?.finishedAt),
      deliveries: values,
      review: events[0],
      conflict:
        c.conflict || ((copies.get(match) ?? 0) > 1 && values.some((d) => d.deliveryStatus === "COMPLETED")),
    });
    return { ...c, ...result, events, version: digest([today, c, result, events[0]]) };
  });
  rows.sort(
    (a, b) =>
      Number(b.followUp === "Due") - Number(a.followUp === "Due") ||
      (b.age ?? -1) - (a.age ?? -1) ||
      a.lpn.localeCompare(b.lpn),
  );
  return { today, rows, wms: iso(wms?.createdAt), sth: iso(sth?.finishedAt), audit: iso(last?.finishedAt) };
}
export type ShipBoard = Awaited<ReturnType<typeof readBoard>>;
export const shipBoard = () =>
  prisma.$transaction(readBoard, { isolationLevel: "RepeatableRead", timeout: 20000 });
export const reviewInput = z.object({
  identity: z.string().length(64),
  version: z.string().length(64),
  reason: z.enum(["partial", "customer", "other", "clear"]),
  note: z
    .string()
    .trim()
    .min(1)
    .max(600)
    .refine((v) => !v.includes("\0")),
  reviewDay: z.iso.date().nullable(),
});
export type ReviewInput = z.infer<typeof reviewInput>;
export async function saveReview(input: ReviewInput, actor: { id: string; role: string; name: string }) {
  if (!reviewManager(actor.role)) throw new RelayError("Manager access required.", 403);
  const { identity, version, reason, note, reviewDay } = reviewInput.parse(input);
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${identity},9827))`;
      const board = await readBoard(tx);
      const row = board.rows.find((r) => r.identity === identity);
      if (!row || row.version !== version || row.location === "Delivered")
        throw new RelayError("Refresh to check this unit before saving.", 409);
      if (reason === "clear" ? !row.followUp || reviewDay !== null : !reviewDay || reviewDay <= board.today)
        throw new RelayError("Choose a future review date or clear the current exception.");
      await tx.shipToHomeReview.create({
        data: { identity, reason, note, reviewDay, actorName: actor.name, actorId: actor.id },
      });
    },
    { timeout: 20000 },
  );
}
