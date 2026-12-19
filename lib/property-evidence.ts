import { nextDispatchDay } from "./pick-waves-manifest-core";
import type { Delivery } from "./dmp-deliveries";
import type { PropertyAuditLine } from "@prisma/client";

export type UnitKey = Pick<
  PropertyAuditLine,
  "lpn" | "orderNumber" | "sku" | "trackingNumber" | "serialNumber"
>;
const norm = (s?: string | null) => s?.trim().toUpperCase() ?? "";
export function unitKey(u: UnitKey) {
  return JSON.stringify([u.lpn, u.orderNumber, u.sku, u.trackingNumber, u.serialNumber].map(norm));
}
export function applianceEvidence(u: UnitKey, deliveries: Delivery[], day: string) {
  const order = norm(u.orderNumber),
    sku = norm(u.sku),
    msn = norm(u.trackingNumber),
    serial = norm(u.serialNumber);
  const history = deliveries.filter((d) => order && norm(d.order) === order);
  const candidates = history.flatMap((d) =>
    d.lines.flatMap((line) => {
      if (
        !sku ||
        !line.model ||
        norm(line.model) === "REVISIT" ||
        ![norm(line.sku), norm(line.model)].includes(sku)
      )
        return [];
      const m = norm(line.msn),
        s = norm(line.serial);
      const mismatch = !!((msn && m && msn !== m) || (serial && s && serial !== s));
      const exact = !mismatch && !!((msn && msn === m) || (serial && serial === s));
      return [{ d, line, exact, mismatch }];
    }),
  );
  const possible = candidates.filter(
    (c) => !c.mismatch && (c.line.quantity > 0 || c.d.outcome === "Cancelled"),
  );
  const matches = possible.some((c) => c.exact) ? possible.filter((c) => c.exact) : possible;
  const pending = (d: Delivery) => ["Order processed", "On the way", "At Location"].includes(d.outcome);
  const clear = (d: Delivery) => !!d.day && d.scheduled === d.day && !d.conflict && !d.proposed;
  const live = matches.filter((c) => pending(c.d) && c.d.day >= day);
  const appointments = live.filter((c) => clear(c.d));
  const dates = new Set(appointments.map((c) => c.d.scheduled));
  const cancels = matches.filter((c) => c.d.outcome === "Cancelled");
  const canceled =
    cancels.length === 1 &&
    cancels[0].exact &&
    clear(cancels[0].d) &&
    [0, 1].includes(cancels[0].line.quantity) &&
    possible.every(
      (c) =>
        c === cancels[0] ||
        (c.d.day < cancels[0].d.day && clear(c.d) && c.d.outcome === "Missed with attempt"),
    );
  const latest = [...matches].sort((a, b) => b.d.day.localeCompare(a.d.day))[0];
  const appointment =
    dates.size === 1 &&
    live.length === appointments.length &&
    !cancels.length &&
    !matches.some((c) => c.d.conflict || c.d.proposed || (!pending(c.d) && c.d.day >= appointments[0].d.day))
      ? appointments[0]
      : undefined;
  const date = appointment?.d.scheduled ?? "";
  const uncertain = !!(
    (live.length && !date) ||
    (cancels.length && !canceled) ||
    (appointment && live.length > 1)
  );
  const prior = matches.find((c) => c.d.outcome.startsWith("Delivered"));
  const exchange =
    !!prior &&
    history.some(
      (d) =>
        d.lines.some((l) => norm(l.model) === "REVISIT") || candidates.some((c) => c.d === d && c.mismatch),
    );
  const issue = canceled
    ? "DMP cancellation"
    : uncertain
      ? "Check competing DMP lines or reschedule"
      : latest?.d.outcome === "Delivered" && exchange
        ? "Delivered · check exchange or revisit"
        : latest?.d.outcome ||
          (candidates.length
            ? "Check DMP unit identity"
            : history.some((d) => d.outcome === "Cancelled")
              ? "Verify canceled order against unit"
              : "No matching DMP delivery");
  return {
    canceled,
    appointment,
    date,
    latest,
    prior,
    exchange,
    issue,
    uncertain,
    candidates,
    matches,
    history,
  };
}

// Only a missing unit can be critical. A later appointment is a reason to
// expect a prior physical unit, never evidence that it already departed.
export function criticalMissing(day: string, date: string, seen: boolean, prior: boolean, received: boolean) {
  if (seen || !date || date <= day) return "";
  const first = nextDispatchDay(day),
    second = nextDispatchDay(first);
  if (received && (date === first || date === second))
    return prior ? "Previously scanned and received · due soon" : "Received · due soon";
  return prior ? "Previously scanned · delivery still ahead" : "";
}
