import { physical, type Delivery } from "./dmp-deliveries";
import type { AsnUnit } from "./wms-receiving";
import type { PropertyAuditLine } from "@prisma/client";

type Identity = Pick<PropertyAuditLine, "lpn" | "orderNumber" | "sku" | "trackingNumber" | "serialNumber">;
const norm = (s?: string | null) => (s || "").trim().toUpperCase();
export function labelPlan(
  item: Identity,
  deliveries: Delivery[],
  asn: AsnUnit | null,
  today: string,
  pick?: { dispatch: string; route: string; lane: string },
  previous?: string | null,
) {
  const sku = norm(item.sku),
    msn = norm(item.trackingNumber),
    order = norm(item.orderNumber);
  const asnSerial =
    asn && norm(asn.lpn) === norm(item.lpn) && norm(asn.orderNumber) === order && norm(asn.sku) === sku
      ? norm(asn.serialNumber)
      : "";
  const serial = norm(item.serialNumber) || asnSerial;
  const hold = (labelReason: string) => ({ labelReason, labelKind: "hold", labelDate: "", labelSerial: serial });
  if (!sku || !order) return hold("Check order and SKU");
  if (asnSerial && serial !== asnSerial) return hold("Check conflicting serial numbers");
  const attempts = deliveries
    .filter((d) => norm(d.order) === order)
    .flatMap((d) => {
      const matches = d.lines.filter((l) => physical(l) && [norm(l.sku), norm(l.model)].includes(sku));
      return matches.length ? [{ d, matches }] : [];
    });
  // Service revisits and other items on the same order never establish a cancellation.
  // A later confirmed appointment can supersede a missed attempt.
  const current = attempts.filter(
    ({ d }) =>
      d.outcome !== "Missed with attempt" ||
      !attempts.some((a) => a.d.day > d.day && a.d.outcome === "Order processed"),
  );
  if (
    !current.length &&
    deliveries.some(
      (d) => norm(d.order) === order && d.outcome === "Cancelled" && !d.lines.every((l) => l.model === "REVISIT"),
    )
  )
    return hold("Check canceled order against the unit");
  if (current.length > 1) return hold("Review multiple DMP attempts");
  const match = current[0];
  const d = match?.d,
    line = match?.matches[0];
  if (d && (d.conflict || d.proposed || match.matches.length !== 1 || d.day !== d.scheduled))
    return hold("Check DMP assignment or reschedule");
  if (
    line &&
    ((msn && line.msn && msn !== norm(line.msn)) || (serial && line.serial && serial !== norm(line.serial)))
  )
    return hold("Check tracking or serial mismatch");
  const exact =
    line && line.quantity === 1 && ((msn && msn === norm(line.msn)) || (serial && serial === norm(line.serial)));
  const labelSerial = serial || (exact ? norm(line.serial) : "");
  if (d?.outcome === "Cancelled") {
    if (!exact || pick) return hold("Verify cancellation before moving to MARS");
    return { labelKind: "mars", labelDate: "", labelSerial, labelReason: "DMP cancellation · send to MARS" };
  }
  if (d && (!["Order processed", "On the way", "At Location"].includes(d.outcome) || d.day < today))
    return hold("Review DMP · " + d.outcome);
  if (pick) {
    if (!pick.route || !pick.lane || pick.dispatch < today) return hold("Check dispatch and staging lane");
    if (d && d.scheduled !== pick.dispatch) return hold("DMP and manifest dates differ");
    return {
      labelKind: "pick",
      labelDate: pick.dispatch,
      labelSerial,
      labelReason: pick.route + " · " + pick.lane,
    };
  }
  const labelDate = d?.scheduled || "";
  const changed = !!(previous && labelDate && previous !== labelDate);
  return {
    labelKind: changed ? "standard" : "",
    labelDate,
    labelSerial,
    labelReason: changed ? "Delivery changed from " + previous + " to " + labelDate : "",
  };
}
