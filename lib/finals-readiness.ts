import type { Prisma } from "@prisma/client";
import { warehouseCalendarDay } from "./pick-waves-manifest-core";
import { dispatchSyncChecks } from "./property-audit";

type Tx = Prisma.TransactionClient;

// Keep the same dispatch, coverage and completion rules as the morning audit.
// Reconciliation, Pick Wave recoveries and counts from other days don't move the cutoff.
export async function finalsReadiness(tx: Tx, dispatch: string) {
  const [checks, latest] = await Promise.all([
    dispatchSyncChecks(tx, dispatch),
    tx.propertyAudit.findFirst({
      where: { mode: "walk" },
      orderBy: { startedAt: "desc" },
      select: { id: true, startedAt: true, finishedAt: true },
    }),
  ]);
  const { wms, manifest, loaded, sync, sth, today } = checks;
  const audit = latest && warehouseCalendarDay(latest.startedAt) === today ? latest : null;
  const open = !!audit && !audit.finishedAt;
  const cutoff = audit?.finishedAt ?? null;
  const after = (at?: Date | null) => !!at && !open && (!cutoff || at > cutoff);
  const inventoryReady = checks.inventoryReady && after(wms?.createdAt);
  const manifestReady = checks.manifestReady && after(loaded);
  const inputsReady = manifestReady && inventoryReady;
  const dmpReady = inputsReady && checks.dmpReady && after(sync?.startedAt);
  const sthReady = inputsReady && checks.sthReady && after(sth?.startedAt);
  const refresh = cutoff ? "after scanning finished" : "today";
  const missing = [!manifestReady && "the manifest", !inventoryReady && "WMS inventory"].filter(Boolean);
  const prerequisite = "Refresh " + missing.join(" and ") + " first, then run both Morning syncs for " + dispatch + ".";
  const message = open ? "Finish scanning the open audit before refreshing all four Finals sources."
    : !inputsReady ? prerequisite : "";
  const dmpMessage = dmpReady ? "" : message || checks.dmpMessage ||
    "Run the Appliance DMP Morning sync again for " + dispatch + ".";
  const sthMessage = sthReady ? "" : message || checks.sthMessage ||
    "Run Sync STH/MARS (Morning) again for " + dispatch + ".";
  const source = (id?: string, at?: Date | null, userId?: string | null) => ({
    id: id ?? null, at: at?.toISOString() ?? null, userId: userId ?? null,
  });
  const snapshot = {
    day: today, dispatch, auditId: audit?.id ?? null, cutoff: cutoff?.toISOString() ?? null,
    manifest: source(manifest?.id, loaded,
      loaded?.getTime() === manifest?.createdAt.getTime() ? manifest?.createdByUserId : null),
    inventory: source(wms?.id, wms?.createdAt, wms?.syncedByUserId),
    dmp: source(sync?.id, sync?.finishedAt, sync?.userId),
    sth: source(sth?.id, sth?.finishedAt, sth?.userId),
    sthRevision: sth?.revision ?? null,
  };
  return {
    snapshot,
    status: {
      ready: dmpReady && sthReady, open, cutoff: snapshot.cutoff,
      manifestReady, inventoryReady, dmpReady, sthReady,
      manifestMessage: manifestReady ? "" : "Load the " + dispatch + " manifest with physical items " + refresh + ".",
      inventoryMessage: inventoryReady ? "" : "Update WMS inventory including open ASNs " + refresh + ".",
      dmpMessage, sthMessage, dmpAt: snapshot.dmp.at, sthAt: snapshot.sth.at,
      message: message || dmpMessage || sthMessage,
    },
  };
}
export type FinalsSources = Awaited<ReturnType<typeof finalsReadiness>>["snapshot"];
