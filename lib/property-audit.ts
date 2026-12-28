import { linkReturns } from "./dmp-returns";
import { receipt } from "./property-receipt";
import { Prisma, type PropertyUnit } from "@prisma/client";
import { createHash } from "node:crypto";
import { prisma } from "./db/warehouse";
import { parseLookup } from "./dmp-core";
import { isSthUnit, sthAuditPlan } from "./property-sth";
import { missingTargets, sthPlan } from "./sth";
import type { SthState } from "./sth-sync";
import { marsEvidence, marsHold } from "./property-mars";
import { carryWork } from "./property-work";
import { pendingReceipts } from "./property-reviews";
import { applyDirective, frozenDeliveries } from "./property-directives";
import { labelPlan } from "./property-label-plan";
import type { AsnUnit } from "./wms-receiving";
import type { Delivery, SyncPlan } from "./dmp-deliveries";
import {
  isSameWarehouseDay,
  matchManifestItemsToInventory,
  warehouseCalendarDay,
} from "./pick-waves-manifest-core";
import { dispatchPlan, saveTruckPlan } from "./dispatch-staging";
import { RelayError } from "./api-relay/model";

type Tx = Prisma.TransactionClient;
const normalize = (s: string) => s.trim().toUpperCase();
const stamp = (d?: Date | null) => d?.toISOString() ?? null;
const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const inventoryFields = {
  asn: true,
  lpn: true,
  orderNumber: true,
  trackingNumber: true,
  sku: true,
  serialNumber: true,
  status: true,
  description: true,
  receivedDate: true,
  asnOnly: true,
  reportPending: true,
  vendor: true,
};
type Inventory = Prisma.WmsInventoryItemGetPayload<{ select: typeof inventoryFields }>;
type Identity = Pick<PropertyUnit, "lpn" | "orderNumber" | "sku" | "serialNumber" | "trackingNumber">;
function identity(row: Identity) {
  const { lpn, orderNumber, sku, serialNumber, trackingNumber } = row;
  return { lpn, orderNumber, sku, serialNumber, trackingNumber };
}

export async function auditHome() {
  const [runs, units] = await Promise.all([
    prisma.propertyAudit.findMany({
      orderBy: { startedAt: "desc" },
      include: { _count: { select: { observations: true, lines: true } } },
    }),
    prisma.propertyUnit.findMany({ orderBy: { lpn: "asc" } }),
  ]);
  return { runs, units, today: warehouseCalendarDay() };
}

export async function dispatchSyncChecks(tx: Tx, dispatch: string) {
  if (!parseLookup("date", dispatch)) throw new RelayError("Choose a valid dispatch date.");
  const [wms, manifest, sync, sth] = await Promise.all([
    tx.wmsInventorySync.findFirst({
      orderBy: { createdAt: "desc" },
      select: { id: true, createdAt: true, uniqueLpns: true, asnSummary: true, syncedByUserId: true },
    }),
    tx.routeManifestSnapshot.findFirst({
      where: { manifestDate: dispatch },
      orderBy: { revision: "desc" },
      select: { id: true, revision: true, createdAt: true, lastLoadedAt: true, physicalCount: true, routesJson: true, createdByUserId: true },
    }),
    tx.dmpSync.findFirst({
      where: {
        AND: [
          { plan: { path: ["mode"], equals: "morning" } },
          { plan: { path: ["dispatch"], equals: dispatch } },
        ],
      },
      orderBy: { startedAt: "desc" },
      select: { id: true, userId: true, plan: true, phase: true, startedAt: true, finishedAt: true },
    }),
    tx.sthSync.findFirst({
      where: { dispatch, mode: "morning" },
      orderBy: { startedAt: "desc" },
      select: { id: true, userId: true, phase: true, state: true, startedAt: true, finishedAt: true, revision: true },
    }),
  ]);
  const loaded = manifest?.lastLoadedAt ?? manifest?.createdAt;
  const plan = sync?.plan as SyncPlan | undefined;
  const inventoryReady = !!wms && isSameWarehouseDay(wms.createdAt) && wms.uniqueLpns > 0 && !!wms.asnSummary;
  const manifestReady = !!loaded && isSameWarehouseDay(loaded) && !!manifest?.physicalCount;
  const dmpReady =
    !!sync?.finishedAt &&
    sync.phase === "complete" &&
    isSameWarehouseDay(sync.startedAt) &&
    !!wms &&
    plan?.inventoryAt === stamp(wms.createdAt) &&
    !!manifest &&
    sync.startedAt >= manifest.createdAt;
  // A full-day report for this date inside another dispatch's run doesn't
  // include the selected manifest as a source. Never substitute that run.
  let dmpMessage = "";
  const current = sync && isSameWarehouseDay(sync.startedAt);
  if (!current) {
    const recent = await tx.dmpSync.findFirst({
      where: { plan: { path: ["mode"], equals: "morning" } },
      orderBy: { startedAt: "desc" },
      select: { startedAt: true, plan: true, phase: true },
    });
    const otherDispatch = (recent?.plan as SyncPlan | undefined)?.dispatch;
    if (recent && isSameWarehouseDay(recent.startedAt) && otherDispatch && otherDispatch !== dispatch) {
      const state = recent.phase === "limited" ? " (partial)" : "";
      dmpMessage = "The latest Morning sync was for " + otherDispatch + state + ". ";
    } else {
      dmpMessage = "No Morning sync for this dispatch today. ";
    }
  } else if (sync.phase === "cancelled") {
    dmpMessage = "The last Morning sync was cancelled. ";
  } else if (!sync.finishedAt) {
    dmpMessage = "Resume the unfinished Morning sync for " + dispatch + " in DMP Manager.";
  } else if (sync.phase === "limited") {
    dmpMessage =
      "Partial sync for " +
      dispatch +
      ". " +
      (plan?.skippedDates
        ? "Future dates omitted (" + plan.skippedDates + "). "
        : "Follow-up checks were left unfinished. ");
  } else if (!wms || plan?.inventoryAt !== stamp(wms.createdAt)) {
    dmpMessage = "The current WMS inventory was not included. ";
  } else if (!manifest || sync.startedAt < manifest.createdAt) {
    dmpMessage = "The current manifest was not included. ";
  }
  if (!dmpReady && (!current || sync.finishedAt || sync.phase === "cancelled")) {
    dmpMessage +=
      "After WMS and the manifest are ready, run Morning sync for " + dispatch + " in DMP Manager.";
  }
  const sthState = sth?.state as SthState | undefined;
  const today = warehouseCalendarDay();
  const required = sthPlan(dispatch, "morning", today).dates;
  const rerun = "Run Sync STH/MARS (Morning) for " + dispatch + " after WMS and the manifest.";
  let sthMessage = "";
  if (!sth || !isSameWarehouseDay(sth.startedAt) || sth.phase === "cancelled") {
    sthMessage = rerun;
  } else if (!wms || !manifest || sth.startedAt < wms.createdAt || sth.startedAt < manifest.createdAt) {
    sthMessage = "The latest inventory or manifest was not included. " + rerun;
  } else if (!sth.finishedAt || sth.phase !== "complete") {
    sthMessage = "Resume Sync STH/MARS (Morning) for " + dispatch + ".";
  } else if (!sthState?.mars?.batchId || !sthState.mars.rows?.length || !isSameWarehouseDay(new Date(sthState.mars.at))) {
    sthMessage = "Missing today's MARS export. " + rerun;
  } else if (sthState?.rejected?.length) {
    sthMessage = sthState.rejected.length + " STH lookups were rejected. " + rerun;
  } else if (
    !sthState ||
    sthState.error ||
    !Array.isArray(sthState.rows) ||
    !Array.isArray(sthState.dates) ||
    !required.every((day) => sthState.dates.includes(day)) ||
    sthState.dayIndex !== sthState.dates.length ||
    (sthState.orderIndex ?? 0) !== (sthState.orders?.length ?? 0) ||
    sthState.rows.some((r) => !r.detail)
  ) {
    sthMessage = "Ship to Home checks are incomplete. " + rerun;
  }
  // A successful search with no Shakopee match is a unit to review, never proof of delivery.
  const sthReady = !sthMessage;
  return { wms, manifest, sync, sth, loaded, sthState, today,
    inventoryReady, manifestReady, dmpReady, dmpMessage, sthReady, sthMessage };
}

async function preparation(tx: Tx, dispatch: string) {
  const [checks, prior, expected, recovery] = await Promise.all([
    dispatchSyncChecks(tx, dispatch),
    tx.propertyAudit.findFirst({
      where: { mode: { in: ["walk", "baseline"] } },
      orderBy: { startedAt: "desc" },
      select: { id: true, active: true },
    }),
    tx.propertyUnit.count(),
    tx.propertyAudit.findFirst({ where: { mode: "recovery" }, orderBy: { startedAt: "desc" }, select: { id: true } }),
  ]);
  const { wms, manifest, sync, sth, loaded, sthState, today,
    inventoryReady, manifestReady, dmpReady, dmpMessage, sthReady, sthMessage } = checks;
  const staging = manifest ? await dispatchPlan(tx, dispatch, manifest) : null;
  const assignments = (staging?.plan.assignments ?? []).filter(a => a.onManifest)
    .map(a => ({ routeCode: a.routeCode, targetLane: a.targetLane }));
  const stagingReady = !!assignments.length && !staging?.plan.warnings.length && assignments.every(a => !!a.targetLane);
  // Return requests span all dispatch dates. A later refresh can replace only
  // the MARS portion of a valid morning run, never satisfy the STH gate.
  const newer = sthReady && sth?.finishedAt ? await tx.sthSync.findFirst({
    where: { phase: "complete", mode: { in: ["mars", "date", "morning"] }, finishedAt: { gt: sth.finishedAt },
      state: { path: ["mars", "batchId"], not: Prisma.AnyNull } },
    orderBy: { finishedAt: "desc" },
    select: { id: true, state: true },
  }) : null;
  const mars = (newer?.state as SthState | undefined)?.mars ?? sthState?.mars;
  const sources = {
    serialCancellations: true,
    inventoryId: wms?.id ?? null,
    inventoryAt: stamp(wms?.createdAt),
    lpns: wms?.uniqueLpns ?? 0,
    manifestId: manifest?.id ?? null,
    revision: manifest?.revision ?? null,
    loadedAt: stamp(loaded),
    physical: manifest?.physicalCount ?? 0,
    dmpId: sync?.id ?? null,
    dmpAt: stamp(sync?.finishedAt),
    phase: sync?.phase ?? null,
    sthId: sth?.id ?? null,
    sthAt: stamp(sth?.finishedAt),
    marsSyncId: newer?.id ?? sth?.id ?? null,
    marsAt: mars?.at ?? null,
    marsCount: mars?.rows.length ?? 0,
    marsBatchId: mars?.batchId ?? null,
    sthRevision: sth?.revision ?? null,
    sthUnmatched: sthReady && sthState ? missingTargets(sthState.targets ?? [], sthState.rows).length : 0,
    // Partial counts update physical sightings but never replace a full reconciliation snapshot.
    previousAudit: prior?.id ?? null,
    recoveryId: recovery?.id ?? null,
    assignments,
    routeAliases: staging?.aliases ?? {},
    pendingTrucks: staging?.plan.pending ?? 0,
    truckReview: staging?.plan.pending ? staging.reviewId : null,
    stagingWarning: staging?.plan.warnings[0] ?? null,
    laneMoves: staging?.plan.links.filter(l => l.previousLane && l.previousLane !== l.lane).length ?? 0,
    expected,
    dispatch,
    day: today,
  };
  return {
    sources,
    inventoryReady,
    manifestReady,
    dmpReady,
    dmpMessage,
    sthReady,
    sthMessage,
    stagingReady,
    openId: prior?.active ? prior.id : null,
    ready: stagingReady && inventoryReady && manifestReady && dmpReady && sthReady && !prior?.active,
    digest: fingerprint(sources),
  };
}
export function previewAudit(dispatch: string, tx: Tx = prisma) {
  return preparation(tx, dispatch);
}

async function sthData(tx: Tx, id: string) {
  const sync = await tx.sthSync.findUniqueOrThrow({ where: { id }, select: { state: true } });
  return sync.state as SthState;
}

export async function beginAudit(dispatch: string, digest: string, actor: string) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`LOCK TABLE "PropertyAudit" IN SHARE ROW EXCLUSIVE MODE`;
      const check = await preparation(tx, dispatch);
      if (!check.ready || check.digest !== digest)
        throw new RelayError("Refresh preparation. Sources changed or an audit is already open.", 409);
      const { sources } = check;
      if (sources.truckReview) await saveTruckPlan(tx, dispatch, sources.truckReview, actor);
      const manifest = await tx.routeManifestSnapshot.findUniqueOrThrow({
        where: { id: sources.manifestId! },
        select: {
          items: { where: { isServiceOrAccessory: false }, orderBy: { rowIndex: "asc" } },
        },
      });
      const units = await tx.propertyUnit.findMany();
      const orders = [
        ...new Set(
          [
            ...manifest.items.map((m) => normalize(m.customerOrderNumber)),
            ...units.map((u) => u.orderNumber),
          ].filter(Boolean),
        ),
      ];
      const [combined, wms, deliveries] = await Promise.all([
        sthData(tx, sources.sthId!),
        tx.wmsInventoryItem.findMany({
          where: { OR: [{ orderNumber: { in: orders } }, { lpn: { in: units.map((u) => u.lpn) } }] },
          select: inventoryFields,
        }),
        tx.dmpDelivery.findMany({
          where: { syncId: sources.dmpId! },
          select: { orderNumber: true, day: true, outcome: true, observation: true },
          orderBy: { day: "asc" },
        }),
      ]);
      const shipping = combined.rows;
      const returns = sources.marsSyncId === sources.sthId ? combined : await sthData(tx, sources.marsSyncId!);
      const byLpn = new Map(wms.map((i) => [i.lpn, i]));
      const candidates = [...wms];
      for (const u of units)
        if (!byLpn.has(u.lpn))
          candidates.push({
            ...identity(u),
            asn: null,
            description: "",
            asnOnly: false,
            reportPending: false,
            receivedDate: "",
            vendor: "",
            status: "",
          });
      const picks = matchManifestItemsToInventory(manifest.items, candidates);
      const lanes = new Map(sources.assignments.map(a => [normalize(a.routeCode), a.targetLane ?? ""]));
      const orderHistory = new Map<string, string[]>();
      const evidence = new Map<string, Delivery[]>();
      const enriched = linkReturns(deliveries.map(d => d.observation as Delivery), returns.mars!.rows);
      for (const d of enriched) {
        const key = normalize(d.order);
        evidence.set(key, [...(evidence.get(key) ?? []), d]);
        orderHistory.set(key, [...(orderHistory.get(key) ?? []), d.day + " · " + (d.outcome || "Check DMP")]);
      }
      const run = await tx.propertyAudit.create({
        data: {
          mode: "walk",
          active: "warehouse",
          dispatchDate: dispatch,
          startedBy: actor,
          sources: { ...sources, unmatchedLines: picks.unmatchedLines, pickCount: picks.matchedLpnCount },
        },
      });
      const previous = sources.previousAudit
        ? await tx.propertyAudit.findUnique({
            where: { id: sources.previousAudit },
            select: { startedAt: true },
          })
        : null;
      const since = previous ? warehouseCalendarDay(previous.startedAt) : sources.day;
      const priorReceipts =
        previous &&
        sources.previousAudit &&
        (await tx.propertyReviewSnapshot.findUnique({
          where: { auditId: sources.previousAudit },
          select: { auditId: true },
        }));
      const carried =
        priorReceipts && sources.previousAudit ? await pendingReceipts(tx, sources.previousAudit) : [];
      const pending = new Map(carried.map((r) => [r.lpn, r]));
      const receiptRows = await tx.wmsInventoryItem.findMany({
        where: {
          AND: [
            {
              OR: [
                {
                  asnOnly: false,
                  reportPending: false,
                  receivedDate: { gte: "2000-01-01", lte: sources.day },
                },
                { asn: { path: ["received"], equals: true } },
              ],
            },
          ],
          OR: [
            { receivedDate: { gte: since } },
            {
              orderNumber: {
                in: [...new Set([...evidence.keys(), ...shipping.map((x) => x.customerOrderNumber)])],
              },
            },
            { lpn: { in: [...pending.keys()] } },
          ],
        },
        select: inventoryFields,
      });
      const receipts = receiptRows.flatMap((r) => {
        const receivedDate = receipt(r);
        const earlier = pending.get(r.lpn);
        return receivedDate && receivedDate <= sources.day
          ? [
              {
                ...identity(r),
                receivedDate,
                pending: !!earlier && earlier.orderNumber === r.orderNumber && earlier.sku === r.sku,
              },
            ]
          : [];
      });
      const priorScans = await tx.$queryRaw<
        { lpn: string; at: Date }[]
      >`SELECT upper(trim("scannedValue")) AS lpn, max("createdAt") AS at FROM "PickWaveScan"
        WHERE "createdAt"<${run.startedAt} AND upper(trim("scannedValue"))=ANY(${receipts.map((r) => r.lpn)}::text[]) GROUP BY 1`;
      const staged = await tx.finalsItem.findMany({
        where: {
          removedInAmendment: null,
          finalizedAt: { lte: run.startedAt },
          finalizedMethod: { in: ["scan", "camera"] },
          report: { archivedAt: null, dispatchDate: { gte: sources.day } },
        },
        select: {
          lpn: true,
          customerOrderNumber: true,
          lane: true,
          finalizedAt: true,
          report: { select: { dispatchDate: true } },
        },
      });
      await tx.propertyReviewSnapshot.create({
        data: {
          workCarry: priorReceipts && sources.previousAudit ? await carryWork(tx, sources.previousAudit) : [],
          staged: staged.map((f) => ({
            lpn: f.lpn,
            order: f.customerOrderNumber,
            day: f.report.dispatchDate,
            at: f.finalizedAt!.toISOString(),
            lane: f.lane,
          })),
          priorScans: Object.fromEntries(priorScans.map((s) => [s.lpn, s.at.toISOString()])),
          auditId: run.id,
          receipts,
          deliveries: Object.fromEntries(
            [...evidence].map(([order, rows]) => [order, rows.map(d => ({ ...d, notes: [], noteMetadata: [], events: [] }))]),
          ),
          unmatched: picks.items
            .filter((i) => !i.lpn)
            .map((i) => ({
              orderNumber: i.orderNumber ?? "",
              sku: i.partNumber ?? "",
              route: i.routeNumber ?? "",
              description: i.description ?? "",
            })),
        },
      });
      const lines = new Map<string, Prisma.PropertyAuditLineCreateManyInput>();
      function line(item: Identity, unit?: PropertyUnit): Prisma.PropertyAuditLineCreateManyInput {
        const current = byLpn.get(item.lpn);
        const consistent = current && current.orderNumber === item.orderNumber && current.sku === item.sku &&
          !(current.serialNumber && item.serialNumber && normalize(current.serialNumber) !== normalize(item.serialNumber));
        return {
          auditId: run.id,
          ...identity(item),
          receivedDate: (consistent ? receipt(current) : null) ?? unit?.receivedDate ?? null,
          serialNumber: (consistent && current.serialNumber) || item.serialNumber,
          trackingNumber: (consistent && current.trackingNumber) || item.trackingNumber,
          expected: !!unit,
          unitId: unit?.id,
          previousSeenAt: unit?.lastSeenAt,
          wmsStatus: current && !consistent ? "Identity conflict" : (current?.status.trim() ?? ""),
          delivery: orderHistory.get(normalize(item.orderNumber))?.join(" / ") ?? "",
        };
      }
      for (const u of units) lines.set(u.lpn, line(u, u));
      for (const p of picks.items) {
        if (!p.lpn) continue;
        const l = lines.get(p.lpn) ?? line(byLpn.get(p.lpn)!);
        if (l.wmsStatus !== "Identity conflict") {
          l.route = sources.routeAliases[p.routeNumber ?? ""] ?? p.routeNumber ?? "";
          l.lane = lanes.get(normalize(l.route)) ?? "";
        }
        lines.set(p.lpn, l);
      }
      const prior = new Map(units.map((u) => [u.lpn, u.lastDeliveryDate]));
      const productKey = (l: Identity) => JSON.stringify([l.orderNumber, l.trackingNumber, l.sku]);
      const counts = new Map<string, number>();
      for (const l of lines.values()) {
        const key = productKey(l);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      for (const l of lines.values()) {
        const pick = l.route ? { dispatch, route: l.route, lane: l.lane ?? "" } : undefined;
        const asn = byLpn.get(l.lpn)?.asn as AsnUnit | null;
        const previous = prior.get(l.lpn);
        if (l.wmsStatus === "Identity conflict") {
          l.labelKind = "hold";
          l.labelReason = "Check unit identity";
        } else if (isSthUnit(l)) {
          const facts = sthAuditPlan(l, shipping, asn, sources.day, pick, previous);
          if ("expected" in facts && counts.get(productKey(l)) !== 1) {
            // A single delivered line cannot resolve two physical units.
            l.delivery = facts.delivery;
            l.labelKind = "hold";
            l.labelReason = "Multiple LPNs match the STH completion";
          } else Object.assign(l, facts);
        } else {
          Object.assign(
            l,
            labelPlan(l, evidence.get(normalize(l.orderNumber)) ?? [], asn, sources.day, pick, previous),
          );
          if (!l.serialNumber && l.labelSerial) l.serialNumber = l.labelSerial;
          const match = marsEvidence(l, returns.mars!.rows, candidates);
          if (match && l.labelReason !== "Check conflicting serial numbers") Object.assign(l, marsHold(match));
        }
      }
      if (lines.size) await tx.propertyAuditLine.createMany({ data: [...lines.values()] });
      return run.id;
    },
    { isolationLevel: "RepeatableRead", timeout: 30000 },
  );
}

export async function auditDetail(id: string) {
  const run = await prisma.propertyAudit.findUnique({
    where: { id },
    include: {
      lines: { orderBy: { lpn: "asc" } },
      observations: { orderBy: [{ observedAt: "asc" }, { id: "asc" }] },
    },
  });
  if (!run) throw new RelayError("Audit not found.", 404);
  const ids = [
    ...new Set(run.observations.map((o) => o.operatorId).concat(run.startedBy, run.finishedBy ?? "")),
  ];
  const people = await prisma.user.findMany({
    where: { id: { in: ids } },
    select: { id: true, displayName: true },
  });
  return { ...run, people: Object.fromEntries(people.map((u) => [u.id, u.displayName])) };
}
async function lockOpen(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM "PropertyAudit" WHERE id=${id} FOR UPDATE`;
  const run = await tx.propertyAudit.findUnique({ where: { id } });
  if (!run?.active) throw new RelayError("This audit is closed. Refresh to see the report.", 409);
  return run;
}

type Scan = { id: string; value: string; source: string; operationId: string };
export async function observe(input: Scan, actor: string) {
  const { id: auditId, operationId, source } = input;
  const value = input.value.trim();
  const key = normalize(value);
  return prisma.$transaction(async (tx) => {
    const run = await lockOpen(tx, auditId);
    const previous = await tx.propertyObservation.findUnique({ where: { id: operationId } });
    if (
      previous &&
      (previous.auditId !== auditId ||
        previous.value !== value ||
        previous.operatorId !== actor ||
        previous.source !== source)
    )
      throw new RelayError("Scan request changed.", 409);
    const where = { auditId_lpn: { auditId, lpn: key } };
    let line = await tx.propertyAuditLine.findUnique({ where });
    let extra: Inventory | null = null;
    if (!line && !previous)
      extra = await tx.wmsInventoryItem.findUnique({ where: { lpn: key }, select: inventoryFields });
    const item = line ?? extra;
    const now = new Date();
    if (item && !previous) {
      const receivedDate = extra ? receipt(extra) : (line?.receivedDate ?? null);
      let facts;
      const sources = run.sources as { dmpId: string; sthId?: string; marsSyncId?: string };
      if (extra && isSthUnit(extra)) {
        facts = sthAuditPlan(
          extra,
          sources.sthId ? (await sthData(tx, sources.sthId)).rows : [],
          extra.asn as AsnUnit | null,
          warehouseCalendarDay(run.startedAt),
        );
      } else if (extra) {
        const rows = (await frozenDeliveries(tx, auditId, extra.orderNumber)) ?? [];
        facts = labelPlan(extra, rows, extra.asn as AsnUnit | null, warehouseCalendarDay(run.startedAt));
        const returnsId = sources.marsSyncId ?? sources.sthId;
        const mars = returnsId && (await sthData(tx, returnsId)).mars;
        const match = mars && marsEvidence(extra, mars.rows, []);
        if (match && facts.labelReason !== "Check conflicting serial numbers") Object.assign(facts, marsHold(match));
      }
      if (extra && facts?.labelSerial && !extra.serialNumber) extra.serialNumber = facts.labelSerial;
      const lastDeliveryDate = (line?.labelDate ?? facts?.labelDate) || undefined;
      const unit = await tx.propertyUnit.upsert({
        where: { lpn: key },
        create: {
          ...identity(item),
          lastDeliveryDate,
          receivedDate,
          lastSeenAt: now,
          firstSeenAt: now,
          lastAuditId: auditId,
        },
        update: {
          lastDeliveryDate,
          receivedDate: receivedDate ?? undefined,
          lastSeenAt: now,
          lastAuditId: auditId,
          unverifiedSince: null,
          serialNumber: item.serialNumber,
          trackingNumber: item.trackingNumber,
        },
      });
      if (!line)
        line = await tx.propertyAuditLine.create({
          data: {
            auditId,
            ...identity(item),
            ...facts,
            receivedDate,
            unitId: unit.id,
            expected: false,
            wmsStatus: extra!.status.trim(),
          },
        });
      else if (!line.unitId) line = await tx.propertyAuditLine.update({ where, data: { unitId: unit.id } });
    }
    const observation =
      previous ??
      (await tx.propertyObservation.create({
        data: {
          id: operationId,
          auditId,
          lpn: line?.lpn,
          unitId: line?.unitId,
          value,
          operatorId: actor,
          source,
          observedAt: now,
        },
      }));
    const repeats = observation.lpn
      ? await tx.propertyObservation.count({ where: { auditId, lpn: observation.lpn } })
      : 0;
    if (line) {
      const overlay = await applyDirective(tx, line, line, warehouseCalendarDay(run.startedAt));
      if (overlay) line = { ...line, ...overlay };
    }
    return { observation, line, duplicate: repeats > 1 };
  });
}

export async function auditNote(id: string, lpn: string, note: string) {
  return prisma.$transaction(async (tx) => {
    await lockOpen(tx, id);
    await tx.propertyAuditLine.update({ where: { auditId_lpn: { auditId: id, lpn } }, data: { note } });
  });
}
export async function finishAudit(id: string, actor: string, count: number, notes: string) {
  return prisma.$transaction((tx) => finishCount(tx, id, actor, count, notes), { timeout: 20000 });
}

export async function finishCount(tx: Tx, id: string, actor: string, count: number, notes: string) {
  await lockOpen(tx, id);
  const actual = await tx.propertyObservation.count({ where: { auditId: id } });
  if (actual !== count)
    throw new RelayError("Refresh and review the latest scans before completing.", 409);
  if (actual === 0 && !notes.trim())
    throw new RelayError("Explain why you are finishing without scans.");
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(79019412)`;
  const now = new Date();
  await tx.propertyUnit.updateMany({
    where: { lastAuditId: { not: id }, unverifiedSince: null },
    data: { unverifiedSince: now },
  });
  await tx.propertyAudit.update({
    where: { id },
    data: { finishedAt: now, finishedBy: actor, notes: notes.trim(), active: null },
  });
}

export function cancelEmpty(id: string, actor: string) {
  return prisma.$transaction(async (tx) => {
    await lockOpen(tx, id);
    if (await tx.propertyObservation.count({ where: { auditId: id } }))
      throw new RelayError("Only an empty audit can be cancelled.", 409);
    await tx.propertyAudit.update({
      where: { id },
      data: { active: null, mode: "cancelled", finishedAt: new Date(), finishedBy: actor },
    });
  });
}
