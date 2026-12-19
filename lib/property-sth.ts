import { sthTarget, type SthDelivery } from "./sth";
import { labelPlan } from "./property-label-plan";

type Args = Parameters<typeof labelPlan>;
const norm = (v?: string | null) => (v ?? "").trim().toUpperCase();

export function isSthUnit(item: Args[0]) {
  return /^D[A-Z]{2}\d+$/.test(norm(item.lpn)) || !!sthTarget(item.orderNumber, item.trackingNumber);
}

// Match the physical unit to one work order and one product. Another shipment
// for the same customer order must never supply its status or date.
export function sthAuditPlan(
  item: Args[0],
  rows: SthDelivery[],
  asn: Args[2],
  today: string,
  pick?: Args[4],
  previous?: Args[5],
) {
  const base = labelPlan(item, [], asn, today, pick, previous);
  const target = sthTarget(item.orderNumber, item.trackingNumber);
  const matches = target
    ? rows.filter((r) => norm(r.customerOrderNumber) === target.order && norm(r.workOrder) === target.work)
    : [];
  let delivery = "STH · No matching work order";
  const hold = (labelReason: string) => ({
    labelKind: "hold",
    labelReason,
    labelDate: "",
    labelSerial: base.labelSerial,
    delivery,
  });
  if (!matches.length) return hold("Check STH work order and tracking number");
  if (matches.length > 1) {
    delivery = "STH · Multiple reservations";
    return hold("Review STH reservations");
  }
  const [row] = matches;
  const day = row.scheduledDeliveryDate;
  const detail = row.detail;
  const statuses = new Set(
    [norm(row.deliveryStatus), norm(detail?.status)].filter((s) => s && s !== "NA" && s !== "N/A"),
  );
  const status = [...statuses][0] ?? "";
  delivery =
    "STH · " +
    day +
    " · " +
    ([...statuses].join(" / ") || "Scheduled date only") +
    (row.detailFrom ? " · Saved completion" : "");
  const sku = norm(item.sku);
  const items = detail?.items.filter(
    (i) => sku && [i.skuNumber, i.modelNumber, i.internetSkuNumber].some((v) => norm(v) === sku),
  );
  if (!detail || items?.length !== 1 || !items[0].quantity)
    return hold("Verify STH item against the work order");
  if (statuses.size > 1) return hold("Review conflicting STH statuses");
  if (status === "CANCELLED" || status === "CANCELED")
    return hold("STH canceled · set aside for office review");
  if (status === "COMP_W_EXP") return hold("STH completed with exception · verify return");
  if (status === "MSD_W_ATT") return hold("STH missed attempt · check for reschedule");
  if ([row.deliveryStartDateTime, detail.deliveryStartDateTime].some((t) => t && t.slice(0, 10) !== day))
    return hold("Check conflicting STH delivery dates");
  if (base.labelKind === "hold") return { ...base, delivery };
  if (status === "COMPLETED") {
    const review = hold("STH delivered · verify why the unit is here");
    // Only an unambiguous completion can take a unit off the expected list.
    if (
      !pick &&
      items[0].quantity === 1 &&
      norm(row.deliveryStatus) === status &&
      norm(detail.status) === status
    )
      return { ...review, expected: false };
    return review;
  }
  if (status && status !== "SCHEDULED") return hold("Review STH status · " + status);
  if (day < today) return hold("STH date has passed · check for reschedule");
  if (pick && day !== pick.dispatch) return hold("STH and manifest dates differ");
  if (pick) return { ...base, delivery };
  const changed = previous && previous !== day;
  return {
    ...base,
    delivery,
    labelDate: day,
    labelKind: changed ? "standard" : "",
    labelReason: changed ? "STH delivery changed from " + previous + " to " + day : "",
  };
}
