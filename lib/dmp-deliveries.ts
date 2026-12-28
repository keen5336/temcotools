import { linkReturns, mergeNotes, readNotes, type NoteMetadata, type ReturnCheck, type UnitLink } from "./dmp-returns";
import type { MarsReturn } from "./mars/sync";
import { exceptionEvidence, reviewSignals, type ExceptionEvidence } from "./dmp-exceptions";
import type { Pace, PacingStats } from "./dmp-pacing";
import { z } from "zod";
import { parseLookup, type Lookup } from "./dmp-core";

import { coversUnit, merchandise, relationships, type Relationship } from "./dmp-merchandise";

// Project only known fields. Full notes are opt-in for authenticated sync reports.
const field = z
  .string()
  .trim()
  .max(160)
  .refine((v) => !v.includes("\0"));
const optional = field.nullish().transform((v) => v?.toUpperCase() || "");
const date = field.refine((v) => !!parseLookup("date", v));
const event = z.object({
  orderEventCode: field,
  orderEventDescription: field,
  orderEventCrtTimeStamp: field,
});
const po = z.object({
  msNbr: optional,
  lineLevelDetailList: z
    .array(
      z.object({
        lineReferenceId: optional,
        lineNbr: optional,
        skuNbr: optional,
        modelNbr: optional,
        serialNbr: optional,
        quantity: z
          .union([z.string().regex(/^\d+$/), z.number()])
          .transform(Number)
          .pipe(z.number().int().nonnegative()),
      }).passthrough(),
    )
    .min(1),
}).passthrough();
const record = z.object({
  referenceId: field.refine((v) => !!parseLookup("id", v)),
  deliveryDate: date,
  customerDetail: z.object({ custOrdId: field, scheduledDeliveryDate: date.nullish() }).passthrough(),
  deliveryWindowDetail: z.object({ orderEvents: z.array(event).nullish() }).nullish(),
  deliveryDetail: z.object({
    poDetailList: z.array(po).nullish(),
    woDetail: z.object({ lineLevelDetailList: z.unknown() }).nullish().catch(null),
  }).passthrough(),
  deliveryNoteList: z.unknown().optional(),
  actionTask: z.object({ reschedule: z.object({ newDeliveryDate: date.nullish() }).nullish() }).passthrough().nullish(),
}).passthrough();
const batch = z.array(
  z
    .object({
      deliveryDate: date.nullish(),
      currentOrder: z.union([record, z.array(record)]).nullish(),
      upcomingOrders: z.array(record).nullish(),
      completedOrders: z.array(record).nullish(),
      unassignedOrders: z.array(record).nullish(),
    })
    .passthrough(),
);

export type DmpLine = {
  relatedUnit?: UnitLink;
  returnChecks?: ReturnCheck[];
  status?: string;
  cancelled?: boolean;
  links?: Relationship[];
  id: string;
  number: string;
  sku: string;
  model: string;
  serial: string;
  msn: string;
  quantity: number;
};
export type Delivery = {
  notes?: string[];
  noteMetadata?: NoteMetadata[];
  originalMsn?: string;
  returnChecks?: ReturnCheck[];
  links?: Relationship[];
  id: string;
  order: string;
  day: string;
  scheduled: string;
  proposed: string;
  outcome: string;
  events: { code: string; description: string; at: string }[];
  lines: DmpLine[];
  conflict: boolean;
  exceptions?: ExceptionEvidence;
  reviewSignals?: string[];
};
export type SyncTask = Lookup & { reason: string };
export type JobResult = SyncTask & { deliveries: Delivery[] };
export type Seed = { sku?: string; serial?: string; lpn?: string; order: string; id?: string; msn?: string; day?: string; reason: string };
export type SyncPlan = {
  pacing?: Pace;
  today: string;
  dispatch: string;
  dates: string[];
  budget: number; // Zero runs the whole queue without manual review stops.
  mode: "morning" | "date";
  seeds: Seed[];
  inventoryAt: string | null;
  previous: string | null;
  skippedDates: number;
};
export type SyncProgress = {
  pacing?: PacingStats;
  id: string;
  phase: string;
  started: string;
  finished: string | null;
  dispatch: string;
  dates: string[];
  completed: number;
  total: number;
  failed: number;
  deferred: number;
  budget: number;
  mine: boolean;
  next: string;
  recovery?: string;
  error: string;
  skippedDates: number;
};
export type Decision = { delivery: Delivery; flag: string; nextDay: string; reason: string };
export type SyncReport = {
  marsAt?: string;
  decisions: Decision[];
  issues: (Seed & { dmpDays?: string[] })[];
  recovered: { source: string; msn: string; order: string }[];
  jobs: (SyncTask & { checked: string; count: number; attempts: number; error: string })[];
  inventoryAt: string | null;
  deferred: SyncTask[];
};

export function physical(l: DmpLine) {
  return l.quantity > 0 && !!l.model && l.model !== "REVISIT";
}
export function revisit(d: Delivery) {
  return d.lines.length > 0 && d.lines.every((l) => l.model === "REVISIT");
}

function eventTime(value: string) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4}) (\d{1,2}):(\d\d) (AM|PM)$/i.exec(value);
  if (!m) return NaN;
  return Date.UTC(
    Number(m[3]) + (m[3].length === 2 ? 2000 : 0),
    +m[1] - 1,
    +m[2],
    (+m[4] % 12) + (m[6].toUpperCase() === "PM" ? 12 : 0),
    +m[5],
  );
}
function normalize(r: z.infer<typeof record>, includeNotes: boolean): Delivery {
  const events = (r.deliveryWindowDetail?.orderEvents ?? []).map((e) => ({
    code: e.orderEventCode,
    description: e.orderEventDescription,
    at: e.orderEventCrtTimeStamp,
  }));
  const ordered = events.every((e) => Number.isFinite(eventTime(e.at)));
  if (ordered) events.sort((a, b) => eventTime(a.at) - eventTime(b.at));
  const last = events.at(-1);
  // Repeated events describe one attempt. Keep their timestamps for inspection.
  const outcome = last?.description || "Unknown";
  const lines = (r.deliveryDetail.poDetailList ?? []).flatMap((p) =>
    p.lineLevelDetailList.map((l) => ({
      ...merchandise(l),
      links: relationships(p, l),
      id: l.lineReferenceId,
      number: l.lineNbr,
      model: l.modelNbr,
      sku: l.skuNbr,
      msn: p.msNbr,
      quantity: l.quantity,
      serial: /^(NO[ _-]?SERIAL|N\/?A|UNKNOWN|NONE|0+|X+)$/.test(l.serialNbr) ? "" : l.serialNbr,
    })),
  );
  const signals = reviewSignals(r.deliveryNoteList);
  const scheduled = r.customerDetail.scheduledDeliveryDate || r.deliveryDate;
  return {
    id: r.referenceId,
    links: relationships(r, r.customerDetail, r.deliveryDetail, r.actionTask),
    ...(includeNotes && Array.isArray(r.deliveryNoteList) && readNotes(r.deliveryNoteList)),
    ...(typeof r.originalMSN === "string" && parseLookup("msn", r.originalMSN) && {
      originalMsn: r.originalMSN.trim().toUpperCase(),
    }),
    order: r.customerDetail.custOrdId.toUpperCase(),
    day: r.deliveryDate,
    scheduled,
    proposed: r.actionTask?.reschedule?.newDeliveryDate || "",
    events,
    lines,
    outcome,
    ...(signals.length && { reviewSignals: signals }),
    ...((outcome === "Delivered with exception" || outcome === "Delivered") && {
      exceptions: exceptionEvidence(r.deliveryNoteList, r.deliveryDetail.woDetail?.lineLevelDetailList),
    }),
    conflict:
      !r.customerDetail.custOrdId ||
      !ordered ||
      scheduled !== r.deliveryDate ||
      !lines.length ||
      events.some((e) => e.at === last?.at && e.description !== outcome) ||
      ![
        "Order processed",
        "On the way",
        "At Location",
        "Delivered",
        "Delivered with exception",
        "Cancelled",
        "Missed with attempt",
      ].includes(outcome),
  };
}

export function parseDeliveries(body: string, lookup: Lookup, includeNotes = false): Delivery[] {
  let response: unknown;
  try {
    response = JSON.parse(body);
  } catch {
    throw Error("DMP returned invalid JSON. Check the signed-in tab.");
  }
  const parsed = batch.safeParse(response);
  if (!parsed.success) throw Error("Unrecognized DMP response. Check the delivery format.");
  const records = new Map<string, Delivery>();
  for (const group of parsed.data) {
    if (
      group.success === false ||
      group.ok === false ||
      Object.keys(group).some((k) =>
        /^(hasMore|hasNextPage|nextPage.*|totalPages|pagination|pageSize|totalCount|error|errors)$/i.test(k),
      ) ||
      !["currentOrder", "upcomingOrders", "completedOrders", "unassignedOrders"].some((k) =>
        Object.hasOwn(group, k),
      )
    ) {
      throw Error("Unverified DMP group or pagination. Check coverage.");
    }
    for (const list of [group.currentOrder, group.upcomingOrders, group.completedOrders, group.unassignedOrders]) {
      for (const o of Array.isArray(list) ? list : list ? [list] : []) {
        const d = normalize(o, includeNotes);
        if (
          (lookup.kind === "date" && d.day !== lookup.query) ||
          (lookup.kind === "order" && d.order !== lookup.query) ||
          (lookup.kind === "id" && d.id !== lookup.query) ||
          (lookup.kind === "msn" && !d.lines.some((l) => l.msn === lookup.query))
        )
          throw Error("DMP returned a different date or identifier.");
        const old = records.get(d.id);
        if (old && JSON.stringify(old) !== JSON.stringify(d))
          throw Error("Conflicting records for one delivery ID.");
        records.set(d.id, d);
      }
    }
  }
  return [...records.values()];
}

// Prefer the later lookup but do not erase a known serial when DMP omits it
// on the date list. Never transfer a serial between delivery IDs.
export function combine(old: Delivery | undefined, fresh: Delivery, sameSync = false): Delivery {
  if (!old) return fresh;
  if (old.id !== fresh.id) throw Error("Delivery identity changed.");
  if (old.order && fresh.order && old.order !== fresh.order) {
    const priorValid = !!parseLookup("order", old.order);
    const freshValid = !!parseLookup("order", fresh.order);
    const sameMsn = old.lines.some((a) => parseLookup("msn", a.msn) && fresh.lines.some((b) => b.msn === a.msn));
    if (priorValid === freshValid || !sameMsn) throw Error("Delivery identity changed.");
    if (priorValid) fresh = { ...fresh, order: old.order };
  }
  let conflict = fresh.conflict;
  const lines = fresh.lines.map((l) => {
    const matches = old.lines.filter(
      (p) =>
        p.model === l.model &&
        p.sku === l.sku &&
        p.msn === l.msn &&
        ((l.id && p.id === l.id) || (!l.id && l.number && l.number === p.number)),
    );
    if (matches.length !== 1) return l;
    const prior = matches[0];
    if (fresh.lines.filter(other => other.model === l.model && other.sku === l.sku &&
      other.msn === l.msn && (l.id ? other.id === l.id : other.number === l.number)).length !== 1) return l;
    if (l.serial && prior.serial && prior.serial !== l.serial) conflict = true;
    // Date, order and detail projections can omit fields. Carry explicit
    // line evidence within this sync only. Competing statuses need review.
    if (sameSync && (prior.cancelled || l.cancelled) && prior.status && l.status &&
        !!prior.cancelled !== !!l.cancelled) conflict = true;
    return { ...l, serial: l.serial || prior.serial,
      ...(sameSync && prior.cancelled && { cancelled: true }),
      ...(sameSync && prior.status && !l.status && { status: prior.status }),
      ...(!l.links?.length && prior.links?.length && { links: prior.links }) };
  });
  return { ...fresh, lines, conflict,
    ...(!fresh.links?.length && old.links?.length && { links: old.links }),
    ...(sameSync && old.originalMsn && !fresh.originalMsn && { originalMsn: old.originalMsn }),
    ...(sameSync && old.notes?.length && mergeNotes(old, fresh)) };
}

export function collapse(results: JobResult[]) {
  const map = new Map<string, Delivery>();
  for (const job of results) for (const d of job.deliveries) map.set(d.id, combine(map.get(d.id), d, true));
  return [...map.values()];
}

export function alternateLookup(seed: Seed) {
  return parseLookup("msn", seed.msn) ?? parseLookup("id", seed.id);
}

export function followUps(plan: SyncPlan, results: JobResult[]): SyncTask[] {
  const deliveries = collapse(results);
  const ids = new Set(deliveries.map((d) => d.id));
  const byOrder = new Map<string, Delivery[]>();
  for (const d of deliveries) {
    if (!byOrder.has(d.order)) byOrder.set(d.order, []);
    byOrder.get(d.order)!.push(d);
  }
  const queue = new Map<string, SyncTask>();
  const add = (order: string, reason: string) => {
    const q = parseLookup("order", order);
    if (q && !queue.has("order:" + q.query)) queue.set("order:" + q.query, { ...q, reason });
  };
  for (const d of deliveries)
    if (d.outcome === "Missed with attempt" && !revisit(d)) add(d.order, "Missed attempt");
  for (const seed of plan.seeds) if (seed.id && !ids.has(seed.id)) add(seed.order, "Missing from prior date");
  for (const d of deliveries)
    if (!revisit(d) && (d.conflict || d.proposed || d.lines.some(l => l.cancelled) || ["Cancelled", "Delivered with exception"].includes(d.outcome)))
      add(d.order, d.conflict ? "Verify conflicting data" : d.lines.some(l => l.cancelled) ? "Line cancellation" : d.outcome);
  for (const seed of plan.seeds) {
    if (!parseLookup("order", seed.order)) {
      const alternate = alternateLookup(seed);
      if (alternate)
        queue.set(alternate.kind + ":" + alternate.query, { ...alternate, reason: "Invalid order number" });
      continue;
    }
    // The day projection can match every serial but still omit the order notes.
    if (plan.mode === "morning" && seed.reason === "Physical inventory") {
      add(seed.order, "Physical inventory");
      continue;
    }
    const found = byOrder
      .get(seed.order)
      ?.some((d) => (!seed.day || d.day === seed.day) && (!(seed.msn || seed.sku || seed.serial) || d.lines.some((l) => coversUnit(seed, l))));
    if (!found || seed.reason === "Unresolved attempt") add(seed.order, seed.reason);
  }
  return [...queue.values()];
}

// Never choose between two customer orders on the same MSN. Only the
// direct, validated MSN response can supply an alternate order number.
function msnOrders(jobs: JobResult[]) {
  const orders = new Map<string, Set<string | undefined>>();
  for (const job of jobs)
    if (job.kind === "msn") {
      const matches = job.deliveries.filter((d) => d.lines.some((l) => l.msn === job.query));
      orders.set(job.query, new Set(matches.map((d) => parseLookup("order", d.order)?.query)));
    }
  return orders;
}

export function fallbackTasks(plan: SyncPlan, results: JobResult[]): SyncTask[] {
  const tasks = new Map<string, SyncTask>();
  const recovered = msnOrders(results);
  // One hop from a tracked order. Never crawl unrelated orders or follow free text.
  const tracked = new Set(plan.seeds.map(s => s.order));
  const found = collapse(results);
  const known = new Set(found.map(d => d.order));
  for (const d of found) {
    if (!tracked.has(d.order)) continue;
    for (const link of [...(d.links ?? []), ...d.lines.flatMap(l => l.links ?? [])]) {
      const q = parseLookup("order", link.order) ?? parseLookup("id", link.delivery);
      if (!q || (q.kind === "order" ? known.has(q.query) : found.some(other => other.id === q.query))) continue;
      tasks.set(q.kind + ":" + q.query, { ...q, reason: link.kind + " for " + d.order });
    }
  }
  for (const seed of plan.seeds) {
    if (parseLookup("order", seed.order)) continue;
    const alternate = alternateLookup(seed);
    if (!alternate) continue;
    const matches = alternate.kind === "msn" ? recovered.get(alternate.query) : undefined;
    if (matches) {
      const [query] = matches;
      if (matches.size === 1 && query)
        tasks.set("order:" + query, { kind: "order", query, reason: "Verify order recovered by MSN" });
    } else tasks.set(alternate.kind + ":" + alternate.query, { ...alternate, reason: "Invalid order number" });
  }
  for (const job of results)
    if (job.kind === "order") {
      for (const seed of plan.seeds.filter((s) => s.order === job.query)) {
        if (
          job.deliveries.some((d) =>
            seed.id ? d.id === seed.id : !(seed.msn || seed.sku || seed.serial) || d.lines.some((l) => coversUnit(seed, l)),
          )
        )
          continue;
        if (seed.serial) {
          for (const d of job.deliveries) {
            if (!d.lines.some(l => coversUnit({ ...seed, serial: "" }, l) && !l.serial)) continue;
            const id = parseLookup("id", d.id);
            if (id) tasks.set("id:" + id.query, { ...id, reason: "Verify unit serial" });
          }
        }
        const q = alternateLookup(seed);
        if (q) tasks.set(q.kind + ":" + q.query, { ...q, reason: "Verify missing delivery" });
      }
    }
  return [...tasks.values()];
}

function decision(d: Delivery, related: Delivery[], today: string): Decision {
  const result = (flag: string, reason: string, nextDay = "") => ({ delivery: d, flag, reason, nextDay });
  if (revisit(d)) return result("Revisit", "Service only. No merchandise return inferred.");
  if (d.conflict) return result("Review", "Missing or conflicting evidence. Verify the delivery.");
  if (d.lines.some(l => l.cancelled))
    return result("Line cancellation", "Check the affected unit by serial. Other appliances can still be active.");
  if (d.outcome === "Cancelled")
    return result("Cancellation", "Delivery cancelled. Verify the specific item before any return action.");
  if (d.outcome === "Delivered with exception")
    return result("Exception", "Review the delivery outcome. A revisit can be service only.");
  if (d.outcome === "Delivered") return result("Delivered", "Customer delivery reported by DMP.");
  if (d.outcome === "Missed with attempt") {
    const items = d.lines.filter(physical);
    if (!items.length) return result("Review", "Attempt has no identifiable positive-quantity merchandise.");
    const later = related.filter((o) => o.day > d.day && !revisit(o) && o.outcome !== "Cancelled");
    const linked = later.filter(
      (o) =>
        !o.conflict &&
        items.every(
          (l) =>
            l.quantity === 1 &&
            l.serial &&
            l.msn &&
            o.lines.filter(
              (x) =>
                physical(x) && x.serial === l.serial && x.model === l.model && x.msn === l.msn && x.quantity === 1,
            ).length === 1,
        ),
    );
    const candidate = linked[0];
    if (candidate && linked.length === 1 && new Set(items.map((l) => l.serial)).size === items.length) {
      if (candidate.outcome === "Delivered")
        return result("Later delivery", "Same merchandise reported delivered later.", candidate.day);
      if (candidate.day >= today && candidate.outcome === "Order processed")
        return result("Rescheduled", "Same order, MSN, model and serial under a new delivery ID.", candidate.day);
    }
    if (later.length || d.proposed) return result("Review", "Another appointment needs merchandise verification.");
    return result("No new date", "No later merchandise appointment found. Verify before rescheduling.");
  }
  if (d.day < today) return result("Review", "Past appointment without a final outcome.");
  return result("Scheduled", "No completed delivery recorded.");
}

export function report(plan: SyncPlan, jobs: JobResult[], deferred: SyncTask[], mars?: MarsReturn[]) {
  const deliveries = linkReturns(collapse(jobs), mars);
  const checkedOrders = new Set(jobs.filter(j => j.kind === "order" && j.deliveries.length).map(j => j.query));
  const byOrder = new Map<string, Delivery[]>();
  for (const d of deliveries) {
    if (!byOrder.has(d.order)) byOrder.set(d.order, []);
    byOrder.get(d.order)!.push(d);
  }
  const issues: SyncReport["issues"] = [];
  const recovered: SyncReport["recovered"] = [];
  const msnResults = msnOrders(jobs);
  const pending = new Set(deferred.map((t) => t.query));
  const decisions = deliveries.map((d) => {
    const item = decision(d, byOrder.get(d.order)!, plan.today);
    if (
      item.flag === "No new date" &&
      !jobs.some((j) => j.kind === "order" && j.query === d.order && j.deliveries.some((o) => o.id === d.id))
    ) {
      return { ...item, flag: "Review", reason: "Order history has not confirmed this attempt." };
    }
    return item;
  });
  for (const s of plan.seeds) {
    let order = s.order;
    if (!parseLookup("order", order)) {
      const msn = parseLookup("msn", s.msn)?.query;
      const orders = (msn && msnResults.get(msn)) || new Set<string>();
      const [resolved] = orders;
      if (!msn || !resolved || orders.size !== 1) {
        issues.push({
          ...s,
          reason: !msn
            ? "Invalid order and no usable MSN"
            : pending.has(msn)
              ? "Awaiting MSN lookup"
              : orders.size > 1
                ? "MSN matches multiple orders"
                : "No verified order for MSN",
        });
        continue;
      }
      recovered.push({ source: s.order, msn, order: resolved });
      order = resolved;
    }
    // Another delivery on the same order cannot confirm this item's date.
    const matches = byOrder.get(order) ?? [];
    const attempts = s.id ? matches.filter((d) => d.id === s.id) : matches;
    const items = s.msn ? attempts.filter((d) => d.lines.some((l) => l.msn === s.msn)) : attempts;
    if (s.id && !attempts.length) issues.push({ ...s, reason: "Prior delivery unconfirmed" });
    else if (!matches.length)
      issues.push({ ...s, reason: pending.has(s.order) ? "Awaiting lookup" : "No order match" });
    else if (!items.length) issues.push({ ...s, reason: "MSN unconfirmed" });
    else if ((s.serial || s.sku) && !items.some(d => d.lines.some(l => coversUnit(s, l))))
      issues.push({ ...s, reason: s.serial ? "Serial unconfirmed" : "Model unconfirmed" });
    else if (plan.mode === "morning" && s.reason === "Physical inventory" && !checkedOrders.has(order))
      issues.push({ ...s, reason: pending.has(order) ? "Awaiting order details" : "Order details unavailable" });
    else if (s.day && !items.some((d) => d.day === s.day))
      issues.push({
        ...s,
        reason: "Missing from expected date",
        dmpDays: [...new Set(items.map((d) => d.day))].sort(),
      });
  }
  return { decisions, issues, recovered };
}
