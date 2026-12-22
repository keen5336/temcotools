import { warehouseCalendarDay } from "./pick-waves-manifest-core";
import { daysSinceReceipt } from "./property-age";
import type { SthDelivery } from "./sth";

export const reasons = {
  partial: "Partial order",
  customer: "Customer requested a date",
  other: "Other exception",
  clear: "Cleared",
};
export const ageBands = ["0–4 days", "5–6 days", "Day 7", "8+ days", "Unknown"] as const;
export const states = [
  "In warehouse",
  "Staged",
  "Missing",
  "Awaiting receipt",
  "Verify",
  "Delivered",
] as const;
export type Location = (typeof states)[number];
export type Review = {
  reason: keyof typeof reasons;
  note: string;
  reviewDay: string | null;
  by: string;
  at: string;
};
export type Evidence = {
  today: string;
  orderNumber: string;
  sku: string;
  trackingNumber: string;
  receipt: string | null;
  received: boolean;
  incoming: boolean;
  seen: string;
  countedAt: string;
  missing: boolean;
  unverified?: boolean;
  conflict: boolean;
  lane: string;
  route: string;
  dispatch: string;
  finalized: string;
  deliveries: SthDelivery[];
  review?: Review;
};
function calendar(stamp: string) {
  return stamp ? warehouseCalendarDay(new Date(stamp)) : "";
}
const norm = (s?: string | null) => s?.trim().toUpperCase() || "";

function reservation(e: Evidence) {
  const rows = e.deliveries.filter(
    (d) => d.workOrder === e.trackingNumber && d.customerOrderNumber === e.orderNumber,
  );
  const blank = { date: "", status: "", issue: "" };
  if (!rows.length) return blank;
  if (rows.length !== 1) return { ...blank, issue: "Multiple STH reservations" };
  const [d] = rows,
    detail = d.detail;
  const matches = detail?.items.filter(
    (i) =>
      i.quantity > 0 &&
      !!e.sku &&
      [i.skuNumber, i.modelNumber, i.internetSkuNumber].some((v) => norm(v) === norm(e.sku)),
  );
  if (matches?.length !== 1) return { ...blank, issue: "Verify work order and SKU" };
  const status = norm(d.deliveryStatus),
    secondary = norm(detail?.status),
    date = d.scheduledDeliveryDate;
  if ([d.deliveryStartDateTime, detail?.deliveryStartDateTime].some((t) => t && t.slice(0, 10) !== date))
    return { ...blank, issue: "Verify STH delivery date" };
  if (secondary && !["NA", "N/A", status].includes(secondary))
    return { ...blank, issue: "Verify STH status" };
  if (status === "COMPLETED" && (secondary !== status || matches[0].quantity !== 1))
    return { ...blank, issue: "Verify completed quantity or status" };
  if (status && !["SCHEDULED", "COMPLETED", "DEP_PICKUP"].includes(status))
    return { ...blank, status, issue: "Review STH status" };
  return { date, status, issue: "" };
}

// Physical sightings outrank old delivery records. An ETA, scheduled date or
// lane assignment alone never confirms a receipt, a departure or a staged unit.
export function classify(e: Evidence) {
  const age = daysSinceReceipt(e.receipt, e.today);
  const band = ageBands[age === null ? 4 : age < 5 ? 0 : age < 7 ? 1 : age === 7 ? 2 : 3];
  const { status, date, issue } = reservation(e);
  const seenDay = calendar(e.seen);
  const stagedDay = calendar(e.finalized);
  const receipt = age === null ? "" : e.receipt!;
  const lastDay = [seenDay, stagedDay, receipt].sort().at(-1)!;
  const staged = !!e.finalized && e.finalized >= e.seen && stagedDay >= receipt && e.dispatch >= e.today;
  const missed = e.missing && !!e.countedAt && e.seen <= e.countedAt && receipt <= calendar(e.countedAt);
  const assigned = !!(e.dispatch >= e.today && (e.route || e.lane));
  const arrived = !!(receipt || e.received || e.seen || e.finalized);
  let location: Location;
  let warning = issue;
  if (e.conflict) {
    location = "Verify";
    warning = "Check identity against the LPN";
  } else if (staged) location = "Staged";
  else if (!arrived && !missed) location = "Awaiting receipt";
  else if (status === "COMPLETED" && date <= e.today && date > lastDay && lastDay && !assigned)
    location = "Delivered";
  else if (missed && e.finalized <= e.countedAt) location = "Missing";
  else if (e.finalized && e.finalized >= e.seen && stagedDay >= receipt && e.dispatch < e.today) {
    location = "Verify";
    warning = "Check departure from staging";
  } else if (e.unverified || (status === "DEP_PICKUP" && date <= e.today && date >= lastDay)) {
    location = "Verify";
    warning = "Confirm location after possible departure";
  } else if (arrived) location = "In warehouse";
  else location = "Verify";
  if (location !== "Delivered" && status === "COMPLETED")
    warning = "Check completion against physical evidence";
  const pastDue = !warning && !!date && date < e.today && status !== "COMPLETED";
  if (pastDue) warning = "Delivery date has passed";
  if (!warning && assigned && date && date !== e.dispatch) warning = "Dispatch and STH dates differ";
  const review = e.review?.reviewDay;
  const followUp = review ? (review <= e.today ? "Due" : "On hold") : "";
  const ready = location === "In warehouse" && !assigned && (!warning || pastDue) && followUp !== "On hold";
  return {
    location,
    age,
    band: location === "Awaiting receipt" ? "" : band,
    status,
    date,
    warning,
    followUp,
    ready,
    assigned,
  };
}
