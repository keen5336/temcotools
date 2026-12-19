import type { Prisma } from "@prisma/client";
import type { MarsReturn, MarsSnapshot } from "./mars/sync";
import type { UnitKey } from "./property-evidence";
import { serialSearchKeys } from "./scan-match";
import { classifyMarsUnit } from "./mars/classification";

const norm = (value: string) => value.trim().toUpperCase();
export type MarsEvidence = {
  kind: "pending" | "departed" | "review";
  detail: string;
  request: string;
};

// Only a unique physical match can account for a missing appliance. An order can
// contain multiple units of the same model, including a replacement.
export function marsEvidence(unit: UnitKey, rows: MarsReturn[], peers: UnitKey[]): MarsEvidence | null {
  const order = norm(unit.orderNumber),
    sku = norm(unit.sku),
    serial = norm(unit.serialNumber);
  if (!order || !sku) return null;
  const candidates = rows.filter((r) => {
    if (norm(r.orderNumber) !== order || norm(r.modelNumber) !== sku) return false;
    const other = norm(r.serialNumber);
    if (serial && other)
      return (
        serial === other ||
        serialSearchKeys(other).includes(serial) ||
        serialSearchKeys(serial).includes(other)
      );
    return !unit.trackingNumber || !r.msNumber || norm(r.msNumber) === norm(unit.trackingNumber);
  });
  if (!candidates.length) return null;
  const r = candidates[0];
  const request = candidates.map((c) => c.requestNumber).join(", ");
  if (
    candidates.length !== 1 ||
    !serial ||
    serial !== norm(r.serialNumber) ||
    (unit.trackingNumber && r.msNumber && norm(r.msNumber) !== norm(unit.trackingNumber)) ||
    peers.some(
      (p) =>
        p.lpn !== unit.lpn &&
        norm(p.orderNumber) === order &&
        norm(p.sku) === sku &&
        norm(p.serialNumber) === serial,
    )
  )
    return { kind: "review", request, detail: "Verify MARS identity · #" + request };
  const { bucket } = classifyMarsUnit(r);
  const detail =
    "MARS #" +
    request +
    " · " +
    (bucket === "denied" ? "RA denied" : r.returnStatus) +
    (r.reasonCode ? " · " + r.reasonCode : "");
  const kind =
    bucket === "received" || bucket === "shipped"
      ? "departed"
      : bucket === "awaiting_pickup" || bucket === "pickup_cycle"
        ? "pending"
        : "review";
  return { kind, request, detail };
}

export const returnHoldPrefix = "Return on file · ";
export function marsHold(match: MarsEvidence) {
  return {
    labelKind: "hold",
    labelDate: "",
    labelReason:
      returnHoldPrefix +
      match.detail +
      " · " +
      (match.kind === "pending"
        ? "Already submitted · check pickup area"
        : match.kind === "departed"
          ? "Found after shipment · verify unit"
          : "Review before moving"),
  };
}

// A later sync can also update the open reconciliation
// until the next walk begins, without rewriting scans or original label plans.
export async function reviewMars(
  tx: Prisma.TransactionClient,
  after: Date,
  before: Date,
  baseline?: MarsSnapshot,
) {
  const [result] = await tx.$queryRaw<{ mars: MarsSnapshot }[]>`
    SELECT state->'mars' AS mars FROM "SthSync"
    WHERE phase='complete' AND mode IN ('morning','date','mars') AND "finishedAt" > ${after} AND "finishedAt" <= ${before}
      AND state ? 'mars' ORDER BY "finishedAt" DESC LIMIT 1`;
  return result?.mars ?? baseline;
}
