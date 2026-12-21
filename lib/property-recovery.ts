import { createHash, randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "./db/warehouse";
import { RelayError } from "./api-relay/model";
import { warehouseCalendarDay } from "./pick-waves-manifest-core";

type Tx = Prisma.TransactionClient;
const key = (value: string) => value.trim().toUpperCase();
const recent = () => new Date(Date.now() - 14 * 86400000);

export async function recoveryChoices() {
  const used = await prisma.propertyAudit.findMany({
    where: { sourceWaveId: { not: null } },
    select: { sourceWaveId: true },
  });
  return prisma.pickWave.findMany({
    where: {
      id: { notIn: used.flatMap((r) => (r.sourceWaveId ? [r.sourceWaveId] : [])) },
      scans: { some: { createdAt: { gte: recent() } } },
    },
    select: {
      id: true,
      dispatchDate: true,
      archivedAt: true,
      name: true,
      scans: { orderBy: { createdAt: "desc" }, take: 1, select: { createdAt: true } },
      _count: { select: { scans: true } },
    },
    orderBy: { createdAt: "desc" },
  });
}

// Recovery records only positive sightings. Never infer absence, delivery, a label,
// or an appointment from a historical Pick Wave pass.
async function inspect(tx: Tx, waveId: string) {
  const wave = await tx.pickWave.findUnique({
    where: { id: waveId },
    select: {
      id: true,
      dispatchDate: true,
      manifestSnapshotId: true,
      inventorySyncId: true,
      routeMappings: {
        select: { routeNumber: true, stagingLocation: true },
        orderBy: { routeNumber: "asc" },
      },
      scans: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          scannedValue: true,
          createdAt: true,
          scannedByUserId: true,
          item: { select: { lpn: true, routeNumber: true } },
        },
      },
    },
  });
  if (!wave?.scans.length) throw new RelayError("Choose a Pick Wave with scans.");
  if (await tx.propertyAudit.findUnique({ where: { sourceWaveId: waveId } }))
    throw new RelayError("This Pick Wave has already been imported.", 409);
  const first = wave.scans[0].createdAt;
  const last = wave.scans.at(-1)!.createdAt;
  if (last < recent() || warehouseCalendarDay(first) !== warehouseCalendarDay(last))
    throw new RelayError("Choose a recent Pick Wave scanned on one warehouse day.");
  const latest = await tx.propertyAudit.findFirst({
    where: { mode: { not: "cancelled" } },
    orderBy: { startedAt: "desc" },
    select: {
      id: true,
      startedAt: true,
      active: true,
      observations: {
        orderBy: { observedAt: "desc" },
        take: 1,
        select: { observedAt: true },
      },
    },
  });
  if (latest?.active) throw new RelayError("Finish the open count before recovering scans.", 409);
  if (latest && (latest.startedAt >= first || latest.observations[0]?.observedAt >= first))
    throw new RelayError("This pass overlaps or predates the latest count. Review it separately.", 409);
  const values = [...new Set(wave.scans.map((s) => key(s.scannedValue)))];
  const fields = {
    lpn: true,
    sku: true,
    orderNumber: true,
    serialNumber: true,
    trackingNumber: true,
  } as const;
  const [wms, units] = await Promise.all([
    tx.wmsInventoryItem.findMany({
      where: { lpn: { in: values } },
      orderBy: { lpn: "asc" },
      select: { ...fields, receivedDate: true, asnOnly: true, reportPending: true },
    }),
    tx.propertyUnit.findMany({ where: { lpn: { in: values } }, orderBy: { lpn: "asc" } }),
  ]);
  const inventory = new Map(wms.map((i) => [i.lpn, i]));
  const previous = new Map(units.map((u) => [u.lpn, u]));
  const identified = new Map<
    string,
    Prisma.PropertyAuditLineCreateManyInput & { unitId: string; first: Date; last: Date }
  >();
  const lanes = new Map(wave.routeMappings.map((m) => [m.routeNumber, m.stagingLocation]));
  const unknown = new Set<string>();
  let unresolved = 0;
  for (const s of wave.scans) {
    const lpn = key(s.scannedValue);
    const old = previous.get(lpn);
    const w = inventory.get(lpn);
    const item = old ?? w;
    if (!item || (old && w && (old.orderNumber !== w.orderNumber || old.sku !== w.sku))) {
      unresolved++;
      unknown.add(s.scannedValue);
      continue;
    }
    if (old && old.lastSeenAt >= first)
      throw new RelayError("A newer observation exists. Review this pass separately.", 409);
    const repeated = identified.get(lpn);
    if (repeated) {
      repeated.last = s.createdAt;
      continue;
    }
    const route = s.item?.lpn === lpn ? (s.item.routeNumber ?? "") : "";
    identified.set(lpn, {
      auditId: "",
      unitId: old?.id ?? randomUUID(),
      lpn,
      orderNumber: item.orderNumber,
      sku: item.sku,
      serialNumber: item.serialNumber,
      trackingNumber: item.trackingNumber,
      receivedDate: old?.receivedDate ?? ((w && !w.asnOnly && !w.reportPending && w.receivedDate) || null),
      previousSeenAt: old?.lastSeenAt,
      expected: !!old,
      route,
      lane: lanes.get(route) ?? "",
      wmsStatus: "",
      delivery: "Unknown · partial count",
      first: s.createdAt,
      last: s.createdAt,
    });
  }
  if (!identified.size) throw new RelayError("No exact LPNs could be confirmed. Check the scan values.");
  const digest = createHash("sha256")
    .update(JSON.stringify([wave, latest, wms, units]))
    .digest("hex");
  const summary = {
    digest,
    first: first.toISOString(),
    last: last.toISOString(),
    dispatch: wave.dispatchDate,
    scans: wave.scans.length,
    distinct: values.length,
    identified: identified.size,
    added: [...identified.values()].filter((i) => !i.expected).length,
    unresolved,
    unknown: [...unknown],
    matched: [...identified.values()].filter((i) => i.route).length,
  };
  return { summary, wave, identified };
}

export async function previewRecovery(waveId: string) {
  return prisma.$transaction(async (tx) => (await inspect(tx, waveId)).summary, {
    isolationLevel: "RepeatableRead",
  });
}

export async function recoverWave(waveId: string, digest: string, actor: string) {
  return prisma.$transaction(
    async (tx) => {
      // Serialize against Begin audit and guard the reviewed set while saving.
      await tx.$executeRaw`LOCK TABLE "PropertyAudit" IN SHARE ROW EXCLUSIVE MODE`;
      await tx.$queryRaw`SELECT id FROM "PickWave" WHERE id = ${waveId} FOR UPDATE`;
      const { wave, identified, summary } = await inspect(tx, waveId);
      if (summary.digest !== digest)
        throw new RelayError("The scans or inventory changed. Review again.", 409);
      const run = await tx.propertyAudit.create({
        data: {
          mode: "recovery",
          sourceWaveId: waveId,
          dispatchDate: wave.dispatchDate,
          startedAt: new Date(summary.first),
          finishedAt: new Date(summary.last),
          startedBy: actor,
          finishedBy: actor,
          sources: {
            digest,
            recoveredAt: new Date().toISOString(),
            matched: summary.matched,
            inventoryId: wave.inventorySyncId,
            manifestId: wave.manifestSnapshotId,
          },
          notes:
            "Partial count from Pick Wave scans. Appliance DMP and STH/MARS unknown. Unseen units were left unchanged.",
        },
      });
      const lines: Prisma.PropertyAuditLineCreateManyInput[] = [];
      for (const { first, last, ...line } of identified.values()) {
        const sighting = { lastAuditId: run.id, lastSeenAt: last, unverifiedSince: null };
        if (line.previousSeenAt) {
          await tx.propertyUnit.update({
            where: { id: line.unitId, lastSeenAt: line.previousSeenAt },
            data: sighting,
          });
        } else {
          const { lpn, orderNumber, sku, serialNumber, trackingNumber, receivedDate } = line;
          await tx.propertyUnit.create({
            data: {
              id: line.unitId,
              lpn,
              orderNumber,
              sku,
              serialNumber,
              trackingNumber,
              receivedDate,
              firstSeenAt: first,
              ...sighting,
            },
          });
        }
        lines.push({ ...line, auditId: run.id });
      }
      await tx.propertyAuditLine.createMany({ data: lines });
      await tx.propertyObservation.createMany({
        data: wave.scans.map((s) => {
          const line = identified.get(key(s.scannedValue));
          return {
            auditId: run.id,
            source: "pick-wave",
            sourceScanId: s.id,
            observedAt: s.createdAt,
            value: s.scannedValue,
            operatorId: s.scannedByUserId ?? "unknown",
            lpn: line?.lpn,
            unitId: line?.unitId,
          };
        }),
      });
      return run.id;
    },
    { timeout: 30000 },
  );
}
