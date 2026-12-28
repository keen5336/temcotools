import { returnHoldPrefix } from "./property-mars";
import { applianceEvidence } from "./property-evidence";
import { type Delivery } from "./dmp-deliveries";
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
    order = norm(item.orderNumber);
  const asnSerial =
    asn && norm(asn.lpn) === norm(item.lpn) && norm(asn.orderNumber) === order && norm(asn.sku) === sku
      ? norm(asn.serialNumber)
      : "";
  const serial = norm(item.serialNumber) || asnSerial;
  const hold = (labelReason: string) => ({
    labelReason,
    labelKind: "hold",
    labelDate: "",
    labelSerial: serial,
  });
  if (!sku || !order) return hold("Check order and SKU");
  if (asnSerial && serial !== asnSerial) return hold("Check conflicting serial numbers");
  const evidence = applianceEvidence({ ...item, serialNumber: serial }, deliveries, today);
  const { appointment, canceled, candidates, history, uncertain } = evidence;
  const labelSerial = serial;
  if (evidence.returnRequests.length && canceled)
    return hold(returnHoldPrefix + "Verify DMP request #" + evidence.returnRequests.join(", #") + " against MARS");
  if (canceled)
    return { labelKind: "mars", labelDate: "", labelSerial, labelReason: "DMP cancellation · send to MARS" };
  if (evidence.cancellationReview) return hold("Verify cancellation against the unit serial");
  if (pick) {
    if (!pick.route || !pick.lane || pick.dispatch < today) return hold("Check dispatch and staging lane");
    return {
      labelKind: "pick",
      labelDate: pick.dispatch,
      labelSerial,
      labelReason: pick.route + " · " + pick.lane,
    };
  }
  if (uncertain) return hold(evidence.issue);
  if (
    !appointment &&
    (candidates.length ||
      history.some((d) => d.outcome === "Cancelled" && !d.lines.every((l) => l.model === "REVISIT")))
  )
    return hold("Review DMP · " + evidence.issue);
  const d = appointment?.d;
  const labelDate = d?.scheduled || "";
  const changed = !!labelDate && previous !== labelDate;
  return {
    labelKind: changed ? "standard" : "",
    labelDate,
    labelSerial,
    labelReason: changed ? previous ? "Delivery changed from " + previous + " to " + labelDate : "Delivery date found · " + labelDate : "",
  };
}
