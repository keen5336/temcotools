import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { matchFinalsLines, UNASSIGNED_LANE, type FinalsItemLike } from "./finals-core";

// No synthetic LPNs. Reconstruct the extra checks from the locked revision
// and its active labels, even for Finals created before manual checks existed.
export const checklistRelations = {
  manifestSnapshot: { select: { items: {
    where: { isServiceOrAccessory: false }, orderBy: { rowIndex: "asc" },
    select: { id: true, routeCode: true, driverName: true, stopNumber: true, customerOrderNumber: true,
      dwoNumber: true, clientName: true, sku: true, description: true, qty: true, isServiceOrAccessory: true },
  } } },
  scans: { where: { method: "manifest" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, scannedValue: true, outcome: true, createdAt: true, message: true, user: { select: { displayName: true } } } },
} satisfies Prisma.FinalsReportSelect;

export const checklistFields = {
  ...checklistRelations, generationSources: true,
  items: { where: { removedInAmendment: null }, select: {
    lane: true, routeCode: true, stopNumber: true, customerOrderNumber: true, sku: true, lpn: true, vendor: true,
  } },
} satisfies Prisma.FinalsReportSelect;

type Source = Prisma.FinalsReportGetPayload<{ select: typeof checklistFields }>;
const key = (s: string) => s.trim().toUpperCase();
const digest = (values: unknown[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");

export function manifestChecks(report: Source): FinalsItemLike[] {
  const lines = report.manifestSnapshot.items;
  const labels = report.items.map(i => ({ ...i, orderNumber: i.customerOrderNumber })).sort((a,b) => a.lpn.localeCompare(b.lpn));
  const links = matchFinalsLines(lines, labels, (m,i) => key(i.routeCode) === key(m.routeCode) && i.stopNumber === m.stopNumber);
  const saved = (report.generationSources as { laneByRoute?: Record<string, string> } | null)?.laneByRoute;
  return lines.flatMap((line,index): FinalsItemLike[] => {
    const matched = links[index];
    if (matched.length >= line.qty) return [];
    const routeCode = key(line.routeCode);
    const lane = matched[0]?.lane || labels.find(i => key(i.routeCode) === routeCode)?.lane || saved?.[routeCode] || UNASSIGNED_LANE;
    // A decision cannot silently transfer to a changed quantity, lane, revision or label set.
    const evidence = digest([line.id, lane, line.qty, matched.map(i => i.lpn)]);
    const event = report.scans.find(e => e.scannedValue === evidence);
    const state = event?.outcome === "found" || event?.outcome === "excluded" || event?.outcome === "missing" ? event.outcome : "open";
    const done = state === "found" || state === "excluded";
    const by = event?.user?.displayName ?? null;
    const at = event?.createdAt.toISOString() ?? null;
    return [{
      id: "manifest:" + line.id, lane, routeCode, driverName: line.driverName, stopNumber: line.stopNumber,
      customerOrderNumber: line.customerOrderNumber, clientName: line.clientName, dwoNumber: line.dwoNumber,
      sku: line.sku, description: line.description, lpn: "", trackingNumber: null, vendor: matched[0]?.vendor ?? null, inventoryStatus: null,
      finalizedAt: done ? at : null, finalizedBy: done ? by : null, finalizedMethod: done ? "manual_ui" : null,
      manualNote: event?.message ?? null, addedInAmendment: 0, removedInAmendment: null,
      manifestCheck: { manifestItemId: line.id, qty: line.qty, matched: matched.length, state, by, at,
        pallet: matched.some(i => key(i.vendor || "") === "STH" || key(i.lpn).startsWith("DTR")),
        evidence, version: digest([evidence, event?.id]) },
    }];
  });
}

export async function readManifestChecks(tx: Prisma.TransactionClient, id: string) {
  return manifestChecks(await tx.finalsReport.findUniqueOrThrow({ where: { id }, select: checklistFields }));
}

export async function lockFinal(tx: Prisma.TransactionClient, id: string) {
  await tx.$queryRaw`SELECT id FROM "FinalsReport" WHERE id = ${id} FOR UPDATE`;
}
