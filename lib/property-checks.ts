import type { Prisma } from "@prisma/client";
import { prisma } from "./db/warehouse";
import { relayConnections, requestDmpLookup, requestSthLookup } from "./api-relay/service";
import { RelayError } from "./api-relay/model";
import type { RelayOwner } from "./api-relay/control";
import { investigate, SourceUnavailable, type Check, type Reader } from "./property-investigation";
import { report, reviewReport, type ReviewReport } from "./property-reviews";
import { marsEvidence, reviewMars } from "./property-mars";

type Tx = Prisma.TransactionClient;
const sleep = () => new Promise<void>((resolve) => setTimeout(resolve, 350));

export async function connectedReader(owner: RelayOwner, available?: Awaited<ReturnType<typeof relayConnections>>): Promise<Reader> {
  const connections = available ?? await relayConnections(owner);
  function connection(source: string) {
    const c = connections.find((c) => c.relayId === source && c.ready && !c.sleeping);
    if (!c) throw new SourceUnavailable();
    return c.id;
  }
  async function body(fetch: () => Promise<{ ok: boolean; status: number; body?: string }>) {
    const response = await fetch().catch(() => {
      throw new SourceUnavailable();
    });
    if (!response.ok || response.status !== 200 || !response.body) {
      if ([400, 404, 422].includes(response.status)) throw Error("Order rejected");
      throw new SourceUnavailable();
    }
    return response.body;
  }
  return {
    appliance: (order) =>
      body(() => requestDmpLookup(owner, connection("dmp"), { kind: "order", query: order })),
    sth: async (lookup) => {
      if (lookup.name === "sth_delivery_details") await sleep();
      return JSON.parse(await body(() => requestSthLookup(owner, connection("dmp-sth"), lookup)));
    },
  };
}

// Revalidate after the relay reads. The walk snapshot remains immutable.
// Check raw, unmatched LPN scans too, including those on subsequent waves.
export async function validateChecks(tx: Tx, data: ReviewReport, checks: Check[], started: Date) {
  const latestMars = await reviewMars(tx, new Date(data.startedAt), new Date());
  const output: Check[] = [];
  for (const check of checks) {
    const row = data.rows.find((r) => r.identity === check.identity);
    if (
      !row?.needsAnswer ||
      row.version !== check.version ||
      (row.finding && new Date(row.finding.at) >= started)
    )
      continue;
    if (check.action !== "candidate" && check.action !== "suggest") {
      output.push(check);
      continue;
    }
    const { lpn, orderNumber, sku } = row;
    const newer = { gt: new Date(row.previous || 0) };
    const other = { orderNumber, sku, lpn: { not: lpn } };
    const ambiguous =
      (await tx.propertyAuditLine.findFirst({ where: { ...other, auditId: data.id } })) ||
      (await tx.wmsInventoryItem.findFirst({ where: other })) ||
      (await tx.propertyUnit.findFirst({ where: other }));
    const scan =
      (await tx.propertyObservation.findFirst({
        where: { OR: [{ lpn }, { value: lpn }], observedAt: newer },
      })) ||
      (await tx.pickWaveScan.findFirst({
        where: { OR: [{ scannedValue: lpn }, { item: { lpn } }], createdAt: newer },
      })) ||
      (await tx.finalsItem.findFirst({ where: { lpn, finalizedAt: newer } })) ||
      (await tx.finalsScanLog.findFirst({ where: { scannedValue: lpn, createdAt: newer } }));
    const mars = latestMars && marsEvidence(row, latestMars.rows, []);
    const reason = scan
      ? "A later warehouse scan exists. Check the dock and staging history."
      : ambiguous
        ? "Multiple LPNs share this model and order. Verify the serial."
        : mars
          ? "New MARS evidence. Verify return " + mars.request + "."
          : "";
    output.push(reason ? { ...check, action: "hold", note: reason } : check);
  }
  return output;
}

export async function saveChecks(id: string, checks: Check[], owner: RelayOwner, started: Date) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "PropertyAudit" WHERE id=${id} FOR UPDATE`;
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(79019412)`;
      const data = await report(tx, id, "reconciliation");
      if (!data.current) return;
      const valid = await validateChecks(tx, data, checks, started);
      for (const check of valid) {
        const row = data.rows.find((r) => r.identity === check.identity)!;
        const common = { auditId: id, identity: row.identity, lpn: row.lpn, owner: "Warehouse" };
        if (row.finding?.action !== check.action || row.finding.note !== check.note) {
          await tx.propertyReviewEvent.create({
            data: {
              ...common,
              topic: "investigation",
              evidence: row.version,
              action: check.action,
              actorId: owner.userId,
              actorName: "Delivery check",
              note: check.note,
            },
          });
        }
        // Off until the warehouse approves the replay. Reopening or any
        // prior decision always takes precedence, even on repeated checks.
        const issue = row.issues[0];
        if (
          process.env.TEMCO_AUTO_RESOLVE_DELIVERIES === "true" &&
          check.action === "candidate" &&
          issue?.topic === "locate" &&
          issue.state === "Open" &&
          row.issues.length === 1 &&
          !row.history.length &&
          !row.note &&
          Date.now() - started.getTime() < 300000
        ) {
          await tx.propertyReviewEvent.create({
            data: {
              ...common,
              topic: issue.topic,
              evidence: issue.evidence,
              action: "resolve",
              actorId: "system:dmp",
              actorName: "Automatic DMP review",
              note: check.note,
            },
          });
        }
      }
    },
    { timeout: 30000 },
  );
}

const running = new Map<string, Promise<void>>();
export const checkingDeliveries = (id: string) => running.has(id);
export async function checkDeliveries(id: string, owner: RelayOwner) {
  const run = async () => {
    const started = new Date();
    const data = await reviewReport(id, "reconciliation");
    if (!data.current) throw new RelayError("Choose today's latest finished count on an open day.", 409);
    if (!data.reconciliation.remaining) return;
    const reader = await connectedReader(owner).catch(() => {
      throw new RelayError("Delivery checks unavailable. Reconnect DMP and Ship to Home and retry.", 409);
    });
    const checks = await investigate(data.rows, data.day, reader, sleep);
    await saveChecks(id, checks, owner, started);
  };
  if (running.has(id)) throw new RelayError("Delivery checks are running. Refresh shortly.", 409);
  const job = run();
  running.set(id, job);
  try {
    await job;
  } finally {
    running.delete(id);
  }
}
