import { linkReturns } from "./dmp-returns";
import type { ResultRow } from "./property-reviews";
import { applianceEvidence } from "./property-evidence";
import { parseDeliveries, revisit, type Delivery } from "./dmp-deliveries";
import { warehouseCalendarDay } from "./pick-waves-manifest-core";
import { readDetail, readOrderPage, type SthLookup } from "./sth";
import { parseLookup } from "./dmp-core";

export type Finding = {
  action: "candidate" | "suggest" | "hold" | "unavailable";
  note: string;
};
export type Reader = {
  appliance: (order: string) => Promise<string>;
  sth: (lookup: SthLookup) => Promise<unknown>;
};
export type Check = Finding & { identity: string; version: string; lpn: string };
const hold = (note: string): Finding => ({ action: "hold", note });
const unavailable = (source: string): Finding => ({
  action: "unavailable",
  note: source + " could not be verified. Check the connection and retry.",
});

function scanDay(at?: string) {
  return at ? warehouseCalendarDay(new Date(at)) : "";
}

// Verdicts concern a single physical unit. A revisit can be a hookup,
// replacement or delivery, so a completed revisit alone cannot clear a unit.
export function applianceFinding(row: ResultRow, deliveries: Delivery[], today: string): Finding {
  const evidence = applianceEvidence(row, deliveries, today);
  if (evidence.returnRequests.length)
    return hold("Verify DMP return #" + evidence.returnRequests.join(", #") + " against MARS before resolving.");
  if (evidence.canceled || evidence.cancellationReview)
    return hold("Verify cancellation, serial and MARS disposition before resolving.");
  const { latest, history, matches } = evidence;
  const visits = history
    .filter(revisit)
    .map((d) => d.day)
    .sort();
  const signals = [...new Set(history.flatMap((d) => d.reviewSignals ?? []))];
  const context = signals.length ? "Order notes mention " + signals.join(", ") + ". " : "";
  const visit = visits.length ? " Check revisit notes for " + [...new Set(visits)].join(", ") + "." : "";
  if (!latest)
    return hold(context + "No matching DMP merchandise line. Verify the model and identifiers." + visit);
  const { d, line } = latest;
  const stamp = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4}) /.exec(d.events.at(-1)?.at ?? "");
  const eventDay = stamp
    ? [stamp[3].padStart(4, "20"), stamp[1].padStart(2, "0"), stamp[2].padStart(2, "0")].join("-")
    : "";
  const ref = context + "DMP " + d.id + " · " + d.day + " · " + d.outcome + ". ";
  if (!d.outcome.startsWith("Delivered"))
    return hold(
      ref +
        (d.outcome === "Missed with attempt"
          ? "Check the truck return and dock."
          : d.outcome === "Cancelled"
            ? "Verify the unit and MARS disposition."
            : "Verify the appointment and unit.") +
        visit,
    );
  const ex = d.exceptions;
  if (ex?.skus.includes(line.sku))
    return hold(
      ref + "The exception includes this SKU (" + line.sku + "). Verify return or replacement." + visit,
    );
  const other = ex?.skus.filter((s) => d.lines.some((l) => l.sku === s)) ?? [];
  const haul =
    ex?.skus.length === 1 &&
    ex.skus[0] === "174602" &&
    ex.services.includes("174602") &&
    ex.haulAwayDetail &&
    !other.length;
  const description = haul
    ? "Only haul-away (174602) has a recorded exception. "
    : other.length
      ? "Exception on another product (" + other.join(", ") + "). "
      : "";
  const reason = ref + description;
  const seen = [row.previous, row.observed].sort().at(-1);
  if (scanDay(seen) >= d.day || (row.receivedDate && row.receivedDate >= d.day))
    return hold(reason + "Receipt or scan on or after the delivery day. Verify location." + visit);
  if (eventDay && eventDay !== d.day)
    return hold(reason + "Completion recorded " + eventDay + ". Verify the route date before clearing.");
  if (
    signals.length ||
    (d.outcome === "Delivered" && (ex?.incomplete || ex?.skus.length)) ||
    visits.length ||
    evidence.exchange ||
    evidence.uncertain ||
    d.conflict ||
    d.proposed ||
    d.day > today ||
    d.scheduled !== d.day ||
    matches.some((c) => c !== latest && c.d.day >= d.day) ||
    !latest.exact ||
    line.quantity !== 1 ||
    !line.sku ||
    d.lines.filter((l) => l.sku === line.sku).length !== 1
  )
    return hold(reason + "Verify unit identity and appointment history." + visit);
  if (
    row.kind !== "Appliance" ||
    !row.lpn ||
    !row.eligible ||
    row.critical ||
    row.manual ||
    row.automatic ||
    row.moved ||
    row.marsRequest ||
    row.route ||
    row.observed ||
    row.date > today ||
    !row.needsAnswer ||
    row.issues.length !== 1 ||
    row.issues[0].reason !== "Unaccounted for" ||
    row.issues[0].state !== "Open"
  )
    return hold(reason + "Verify the original warehouse discrepancy.");
  if (
    d.outcome === "Delivered with exception" &&
    (!ex ||
      ex.incomplete ||
      ex.skus.some((s) => !other.includes(s) && !ex.services.includes(s)) ||
      (!haul && !other.length))
  )
    return hold(reason + "Incomplete exception details. Verify the delivery paperwork.");
  if (row.history.length || row.note)
    return hold(reason + "Review existing notes or decisions before clearing.");
  if (d.outcome !== "Delivered" && !haul)
    return { action: "suggest", note: reason + "Check proof of delivery for this unit before accepting." };
  if (
    !eventDay ||
    !seen ||
    !line.serial ||
    line.serial !== row.serialNumber ||
    !line.msn ||
    line.msn !== row.trackingNumber ||
    history.length !== 1 ||
    d.events.at(-1)?.code !== "COMPLETE" ||
    !d.events.some((e) => e.code === "ARRIVAL")
  )
    return { action: "suggest", note: reason + "Verify the serial and delivery history before accepting." };
  return {
    action: "candidate",
    note: reason + "Serial and MSN match. Last physical scan " + scanDay(seen) + ".",
  };
}

async function shipping(order: string, rows: ResultRow[], read: Reader["sth"]) {
  const page = readOrderPage(
    await read({ name: "sth_by_order", input: { orderNumber: order, page: 1 } }),
    order,
    1,
  );
  const result = new Map<string, Finding>();
  if (page.more) throw Error("Incomplete STH search");
  for (const work of new Set(rows.map((r) => r.trackingNumber))) {
    const options = page.rows.filter((s) => s.workOrder === work);
    if (options.length !== 1) continue;
    const s = options[0];
    const raw = await read({
      name: "sth_delivery_details",
      input: {
        customerOrderNumber: order,
        workOrderNumber: work,
        reservationId: s.reservationId,
      },
    });
    const detail = readDetail(raw, s);
    const notes = (raw as { notes?: { text?: string }[] }).notes;
    const manual =
      Array.isArray(notes) && notes.some((n) => /manually rescheduled|route planner/i.test(n?.text ?? ""));
    for (const r of rows.filter((r) => r.trackingNumber === work)) {
      const exact = detail.items.some(
        (i) => i.quantity > 0 && [i.skuNumber, i.modelNumber, i.internetSkuNumber].includes(r.sku),
      );
      const reason = !exact
        ? "Verify SKU on this work order."
        : manual
          ? "Notes mention manual routing. Verify the manifest and quantities."
          : /cancel/i.test(detail.status)
            ? "Canceled. Check the physical unit and disposition."
            : (r.receivedDate ?? "") > s.scheduledDeliveryDate
              ? "Received after the scheduled date. Verify delivery paperwork."
              : "Verify the unit against the manifest and delivery paperwork.";
      result.set(
        r.identity,
        hold("STH " + work + " · " + s.scheduledDeliveryDate + " · " + detail.status + ". " + reason),
      );
    }
  }
  return result;
}

// One lookup per order, plus one detail per matching Shakopee work order.
// Stop a failed source without starving the other relay.
export async function investigate(
  rows: ResultRow[],
  today: string,
  read: Reader,
  pause: () => Promise<void>,
) {
  const checks: Check[] = [];
  const queue = new Map<string, ResultRow[]>();
  function add(r: ResultRow, finding: Finding) {
    checks.push({ ...finding, identity: r.identity, version: r.version, lpn: r.lpn });
  }
  for (const r of rows) {
    if (!r.needsAnswer) continue;
    if (r.marsRequest)
      add(r, hold("MARS #" + r.marsRequest + " · verify identity and pickup before clearing."));
    else if (!parseLookup("order", r.orderNumber))
      add(r, hold("Identify the physical label before checking delivery."));
    else {
      const key = (r.kind === "STH" ? "sth:" : "dmp:") + r.orderNumber;
      queue.set(key, [...(queue.get(key) ?? []), r]);
    }
  }
  const stopped = new Set<string>();
  for (const group of queue.values()) {
    const { kind, orderNumber: order } = group[0];
    const source = kind === "STH" ? "STH" : "DMP";
    if (!stopped.has(source)) {
      try {
        await pause();
        if (source === "STH") {
          const details = await shipping(order, group, read.sth);
          for (const r of group)
            add(r, details.get(r.identity) ?? hold("No unique Shakopee work order. Verify in STH."));
        } else {
          const deliveries = linkReturns(parseDeliveries(await read.appliance(order), { kind: "order", query: order }, true));
          for (const r of group) add(r, applianceFinding(r, deliveries, today));
        }
        continue;
      } catch (e) {
        if (e instanceof SourceUnavailable) stopped.add(source);
      }
    }
    for (const r of group) add(r, unavailable(source));
  }
  return checks;
}
export class SourceUnavailable extends Error {}
