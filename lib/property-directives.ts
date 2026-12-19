import type { Prisma, PropertyAuditLine } from "@prisma/client";
import { unitKey, type UnitKey } from "./property-evidence";
import { isSthUnit } from "./property-sth";
import type { Delivery } from "./dmp-deliveries";
import { labelPlan } from "./property-label-plan";

type Tx = Prisma.TransactionClient;
export async function frozenDeliveries(tx: Tx, auditId: string, order: string) {
  const [snap] = await tx.$queryRaw<
    { rows: Delivery[] | null }[]
  >`SELECT deliveries -> ${order}::text AS rows FROM "PropertyReviewSnapshot" WHERE "auditId"=${auditId}`;
  return snap ? (snap.rows ?? []) : null;
}

export function competing(a: UnitKey, b: UnitKey) {
  return (
    a.lpn !== b.lpn &&
    a.orderNumber === b.orderNumber &&
    a.sku === b.sku &&
    !!(
      (a.trackingNumber && a.trackingNumber === b.trackingNumber) ||
      (a.serialNumber && a.serialNumber === b.serialNumber)
    )
  );
}

// Re-evaluate the operational overlay without rewriting the evidence of a walk.
export async function applyDirective(tx: Tx, item: UnitKey, active: PropertyAuditLine | null, day: string) {
  const decision = await tx.propertyReviewEvent.findFirst({
    where: { identity: unitKey(item), topic: "mars", action: { in: ["mars", "moved", "undo"] } },
    orderBy: { createdAt: "desc" },
  });
  const hold = (labelReason: string) => ({ labelKind: "hold", labelReason, labelDate: "" });
  if (active?.wmsStatus === "Identity conflict") return hold("Check unit identity");
  if (active?.labelKind === "hold" && (active.labelReason.startsWith("Return on file · ") || active.labelReason === "Check conflicting serial numbers"))
    return hold(active.labelReason);
  if (decision?.action === "moved") return hold("In MARS · keep separate");
  if (decision?.action === "mars")
    return { labelKind: "mars", labelDate: "", labelReason: "Manager request · send to MARS" };
  if (!active || isSthUnit(item)) return null;
  const evidence = await frozenDeliveries(tx, active.auditId, item.orderNumber);
  if (!evidence) return null;
  const facts = labelPlan(item, evidence, null, day);
  if (facts.labelKind !== "mars") return null;
  const where = { lpn: { not: item.lpn }, orderNumber: item.orderNumber, sku: item.sku };
  const select = { lpn: true, orderNumber: true, sku: true, serialNumber: true, trackingNumber: true };
  const others = [
    ...(await tx.propertyAuditLine.findMany({ where: { ...where, auditId: active.auditId }, select })),
    ...(await tx.wmsInventoryItem.findMany({ where, select })),
  ];
  if (others.some((other) => competing({ ...item, serialNumber: facts.labelSerial }, other)))
    return hold("Multiple LPNs match. Verify before moving to MARS.");
  return facts;
}
