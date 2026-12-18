import { Prisma, type PropertyUnit } from "@prisma/client";
import { createHash } from "node:crypto";
import { prisma } from "./db/warehouse";
import { parseLookup } from "./dmp-core";
import { labelPlan } from "./property-label-plan";
import type { AsnUnit } from "./wms-receiving";
import type { Delivery, SyncPlan } from "./dmp-deliveries";
import {
  isSameWarehouseDay,
  matchManifestItemsToInventory,
  warehouseCalendarDay,
} from "./pick-waves-manifest-core";
import type { ManifestRouteSummary } from "./manifests-core";
import { computeStagingPlan } from "./staging-lanes-core";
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
function receipt(row: Inventory) {
  return row.asnOnly || row.reportPending ? null : (parseLookup("date", row.receivedDate)?.query ?? null);
}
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

async function preparation(tx: Tx, dispatch: string) {
  if (!parseLookup("date", dispatch)) throw new RelayError("Choose a valid dispatch date.");
  const [wms, manifest, sync, prior, expected] = await Promise.all([
    tx.wmsInventorySync.findFirst({
      orderBy: { createdAt: "desc" },
      select: { id: true, createdAt: true, uniqueLpns: true },
    }),
    tx.routeManifestSnapshot.findFirst({
      where: { manifestDate: dispatch },
      orderBy: { revision: "desc" },
      select: { id: true, revision: true, createdAt: true, lastLoadedAt: true, physicalCount: true },
    }),
    tx.dmpSync.findFirst({
      where: {
        AND: [{ plan: { path: ["mode"], equals: "morning" } }, { plan: { path: ["dispatch"], equals: dispatch } }],
      },
      orderBy: { startedAt: "desc" },
      select: { id: true, plan: true, phase: true, startedAt: true, finishedAt: true },
    }),
    tx.propertyAudit.findFirst({ orderBy: { startedAt: "desc" }, select: { id: true, active: true } }),
    tx.propertyUnit.count(),
  ]);
  const loaded = manifest?.lastLoadedAt ?? manifest?.createdAt;
  const plan = sync?.plan as SyncPlan | undefined;
  const inventoryReady = !!wms && isSameWarehouseDay(wms.createdAt) && wms.uniqueLpns > 0;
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
    dmpMessage = "Partial sync for " + dispatch + ". " +
      (plan?.skippedDates ? "Future dates omitted (" + plan.skippedDates + "). " : "Follow-up checks were left unfinished. ");
  } else if (!wms || plan?.inventoryAt !== stamp(wms.createdAt)) {
    dmpMessage = "The current WMS inventory was not included. ";
  } else if (!manifest || sync.startedAt < manifest.createdAt) {
    dmpMessage = "The current manifest was not included. ";
  }
  if (!dmpReady && (!current || sync.finishedAt || sync.phase === "cancelled")) {
    dmpMessage += "After WMS and the manifest are ready, run Morning sync for " + dispatch + " in DMP Manager.";
  }
  const sources = {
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
    previousAudit: prior?.id ?? null,
    expected,
    dispatch,
    day: warehouseCalendarDay(),
  };
  return {
    sources,
    inventoryReady,
    manifestReady,
    dmpReady,
    dmpMessage,
    ready: inventoryReady && manifestReady && dmpReady && !prior?.active,
    digest: fingerprint(sources),
  };
}
export function previewAudit(dispatch: string) {
  return preparation(prisma, dispatch);
}

export async function beginAudit(dispatch: string, digest: string, actor: string) {
  return prisma.$transaction(
    async (tx) => {
      const check = await preparation(tx, dispatch);
      if (!check.ready || check.digest !== digest)
        throw new RelayError("Refresh preparation. Sources changed or an audit is already open.", 409);
      const { sources } = check;
      const manifest = await tx.routeManifestSnapshot.findUniqueOrThrow({
        where: { id: sources.manifestId! },
        select: {
          routesJson: true,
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
      const [wms, config, rules, deliveries] = await Promise.all([
        tx.wmsInventoryItem.findMany({
          where: { OR: [{ orderNumber: { in: orders } }, { lpn: { in: units.map((u) => u.lpn) } }] },
          select: inventoryFields,
        }),
        tx.stagingLaneConfig.findUnique({ where: { id: "default" } }),
        tx.stagingLaneRule.findMany({ orderBy: [{ door: "asc" }, { letter: "asc" }] }),
        tx.dmpDelivery.findMany({
          where: { syncId: sources.dmpId!, orderNumber: { in: orders } },
          select: { orderNumber: true, day: true, outcome: true, observation: true },
          orderBy: { day: "asc" },
        }),
      ]);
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
      const assignments = config
        ? computeStagingPlan({
            rules,
            config: {
              ...config,
              fillStrategy: config.fillStrategy === "door_first" ? "door_first" : "letter_first",
              doorDirection: config.doorDirection === "desc" ? "desc" : "asc",
            },
            manifestRoutes: Array.isArray(manifest.routesJson)
              ? (manifest.routesJson as ManifestRouteSummary[])
              : [],
          }).assignments
        : [];
      const lanes = new Map(assignments.map((a) => [normalize(a.routeCode), a.targetLane ?? ""]));
      const orderHistory = new Map<string, string[]>();
      const evidence = new Map<string, Delivery[]>();
      for (const d of deliveries) {
        const key = normalize(d.orderNumber);
        evidence.set(key, [...(evidence.get(key) ?? []), d.observation as Delivery]);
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
      const lines = new Map<string, Prisma.PropertyAuditLineCreateManyInput>();
      function line(item: Identity, unit?: PropertyUnit): Prisma.PropertyAuditLineCreateManyInput {
        const current = byLpn.get(item.lpn);
        const consistent = current && current.orderNumber === item.orderNumber && current.sku === item.sku;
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
          l.route = p.routeNumber ?? "";
          l.lane = lanes.get(normalize(l.route)) ?? "";
        }
        lines.set(p.lpn, l);
      }
      const prior = new Map(units.map((u) => [u.lpn, u.lastDeliveryDate]));
      for (const l of lines.values()) {
        const pick = l.route ? { dispatch, route: l.route, lane: l.lane ?? "" } : undefined;
        const facts = labelPlan(
          l,
          evidence.get(normalize(l.orderNumber)) ?? [],
          byLpn.get(l.lpn)?.asn as AsnUnit | null,
          sources.day,
          pick,
          prior.get(l.lpn),
        );
        if (l.wmsStatus === "Identity conflict") {
          l.labelKind = "hold";
          l.labelReason = "Check unit identity";
        } else Object.assign(l, facts);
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
  const ids = [...new Set(run.observations.map((o) => o.operatorId).concat(run.startedBy, run.finishedBy ?? ""))];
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
      if (extra) {
        const rows = await tx.dmpDelivery.findMany({
          where: { syncId: (run.sources as { dmpId: string }).dmpId, orderNumber: extra.orderNumber },
          select: { observation: true },
        });
        facts = labelPlan(
          extra,
          rows.map((d) => d.observation as Delivery),
          extra.asn as AsnUnit | null,
          warehouseCalendarDay(run.startedAt),
        );
      }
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
  return prisma.$transaction(async (tx) => {
    await lockOpen(tx, id);
    const actual = await tx.propertyObservation.count({ where: { auditId: id } });
    if (!actual || actual !== count)
      throw new RelayError("Refresh and review the latest scans before completing.", 409);
    const now = new Date();
    await tx.propertyUnit.updateMany({
      where: { lastAuditId: { not: id }, unverifiedSince: null },
      data: { unverifiedSince: now },
    });
    await tx.propertyAudit.update({
      where: { id },
      data: { finishedAt: now, finishedBy: actor, notes, active: null },
    });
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
