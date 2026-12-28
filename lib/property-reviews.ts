import { createHash } from "node:crypto";
import type { Prisma, PropertyReviewEvent } from "@prisma/client";
import { prisma } from "./db/warehouse";
import { RelayError } from "./api-relay/model";
import { applianceFinding, type Finding } from "./property-investigation";
import type { Delivery } from "./dmp-deliveries";
import { sthTarget } from "./sth";
import type { SthState } from "./sth-sync";
import { daysSinceReceipt } from "./property-age";
import { warehouseCalendarDay, matchManifestItemsToInventory } from "./pick-waves-manifest-core";
import { isSthUnit } from "./property-sth";
import { labelPlan } from "./property-label-plan";
import { applianceEvidence, criticalMissing, unitKey, type UnitKey } from "./property-evidence";
import { marsEvidence, reviewMars } from "./property-mars";
import { physicalTopic, missingTopic, followUps, type FollowUp } from "./property-topics";
import { competing } from "./property-directives";

type Tx = Prisma.TransactionClient;
type Receipt = UnitKey & { receivedDate: string | null; pending?: boolean };
type Gap = { orderNumber: string; sku: string; route: string; description: string };
type Sources = {
  serialCancellations?: boolean;
  day: string;
  previousAudit?: string;
  manifestId: string;
  sthId: string;
  marsSyncId?: string;
  inventoryAt: string;
  loadedAt: string;
  dmpAt: string;
  sthAt: string;
  unmatchedLines: number;
};
const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
type Owner = "Warehouse" | "Router";
export type Issue = {
  topic: string;
  reason: string;
  owner: Owner;
  state: "Open" | "Snoozed" | "Resolved";
  until: string;
  evidence: string;
};
export type ResultRow = Receipt & {
  manifestReference?: { sth: boolean; trackingNumber: string };
  identity: string;
  version: string;
  kind: string;
  observed: string;
  reads: number;
  age: number | null;
  date: string;
  projected: number | null;
  route: string;
  note: string;
  previous: string;
  detail: string;
  issues: Issue[];
  needsAnswer: boolean;
  finding?: Finding & { at: string };
  autoResolved?: boolean;
  noAction: boolean;
  category: string;
  critical: string;
  marsRequest: string;
  automatic: boolean;
  manual: boolean;
  moved: boolean;
  eligible: boolean;
  history: {
    id: string;
    topic: string;
    action: string;
    owner: string;
    note: string;
    tasks: string[];
    actorName: string;
    at: string;
    until: string;
  }[];
};
const blank = { lpn: "", orderNumber: "", sku: "", serialNumber: "", trackingNumber: "", receivedDate: null };
export const reviewManager = (role?: string) => role === "admin" || role === "manager";

export function makeIssue(
  topic: string,
  reason: string,
  owner: Owner,
  facts: unknown,
  history: PropertyReviewEvent[],
  now: Date,
): Issue {
  const evidence = hash([topic, reason, facts]);
  const decision = history.find(
    (e) => e.topic === topic && ["snooze", "resolve", "reopen", "moved", "refer", "short_ship"].includes(e.action),
  );
  const applies = decision?.evidence === evidence;
  const until =
    applies && decision?.action === "snooze" && decision.until && decision.until > now
      ? decision.until.toISOString()
      : "";
  return {
    topic,
    reason,
    owner,
    evidence,
    until,
    state: until ? "Snoozed" : applies && decision && ["resolve", "refer", "short_ship"].includes(decision.action) ? "Resolved" : "Open",
  };
}

const checklistActions = ["no_action", "undo_no_action"];

// Keep the checkmark separate from operational status (especially missing units and MARS).
// A new finding or an explicit reopening needs a fresh answer. Notes don't change an answer.
function legacyEvidence(row: ResultRow) {
  const decision = row.history.find((h) => h.action !== "note" && !checklistActions.includes(h.action));
  return hash([row.issues.map((i) => i.evidence), decision?.id]);
}

function checklistEvidence(row: ResultRow) {
  const decision = row.history.find(h => physicalTopic(h.topic) && h.action !== "note");
  return hash([row.issues.filter(i => physicalTopic(i.topic)).map(i => i.evidence), decision?.id]);
}

export async function report(tx: Tx, id: string, view: "results" | "reconciliation" | "work" = "results") {
  const run = await tx.propertyAudit.findUnique({
    where: { id },
    include: { lines: { orderBy: { lpn: "asc" } }, observations: { orderBy: { observedAt: "asc" } } },
  });
  if (!run || run.mode !== "walk") throw new RelayError("Choose a physical audit.", 404);
  const zeroScanClose = run.finishedAt && !run.observations.length && run.finishedBy
    ? {
        at: run.finishedAt.toISOString(),
        by: (await tx.user.findUnique({ where: { id: run.finishedBy }, select: { displayName: true } }))?.displayName ?? run.finishedBy,
      }
    : null;
  const sources = run.sources as Sources;
  const [latest, snap, prior, shipping] = await Promise.all([
    tx.propertyAudit.findFirst({
      where: { mode: "walk" },
      orderBy: { startedAt: "desc" },
      select: { id: true },
    }),
    tx.propertyReviewSnapshot.findUnique({ where: { auditId: id } }),
    sources.previousAudit
      ? tx.propertyAudit.findUnique({ where: { id: sources.previousAudit }, select: { startedAt: true } })
      : null,
    sources.sthId ? tx.sthSync.findUnique({ where: { id: sources.sthId }, select: { state: true } }) : null,
  ]);
  const editable = latest?.id === id && !!snap;
  const next = editable
    ? null
    : await tx.propertyAudit.findFirst({
        where: { mode: "walk", startedAt: { gt: run.startedAt } },
        orderBy: { startedAt: "asc" },
        select: { startedAt: true },
      });
  // A completed count keeps the evidence available at close. Work can use later MARS syncs.
  const physical = view === "reconciliation";
  const now = view === "work" ? new Date() : next?.startedAt ?? new Date();
  const cutoff = physical && run.finishedAt ? run.finishedAt : now;
  const day = sources.day;
  const since = prior ? warehouseCalendarDay(prior.startedAt) : day;
  const deliveries = (snap?.deliveries ?? {}) as Record<string, Delivery[]>;
  const combined = shipping?.state as SthState | undefined;
  const sth = combined?.rows ?? [];
  const baseline = sources.marsSyncId && sources.marsSyncId !== sources.sthId
    ? (await tx.sthSync.findUniqueOrThrow({ where: { id: sources.marsSyncId }, select: { state: true } })).state as SthState
    : combined;
  const mars = await reviewMars(tx, run.startedAt, cutoff, baseline?.mars);
  const priorScans = (snap?.priorScans ?? {}) as Record<string, string>;
  const staged = (snap?.staged ?? []) as {
    lpn: string;
    order: string;
    at: string;
    day: string;
    lane: string;
  }[];
  const receipts = (snap?.receipts ?? []) as Receipt[];
  let unmatched = snap?.unmatched as Gap[] | null;
  if (!unmatched && sources.unmatchedLines) {
    const manifest = await tx.routeManifestSnapshot.findUnique({
      where: { id: sources.manifestId },
      select: { items: { orderBy: { rowIndex: "asc" } } },
    });
    const matches = matchManifestItemsToInventory(
      manifest?.items ?? [],
      run.lines
        .filter((l) => l.route)
        .map((l) => ({ ...l, status: "", vendor: "", description: "", receivedDate: l.receivedDate ?? "" })),
    );
    unmatched = matches.items
      .filter((i) => !i.lpn)
      .map((i) => ({
        orderNumber: i.orderNumber ?? "",
        route: i.routeNumber ?? "",
        sku: i.partNumber ?? "",
        description: i.description ?? "",
      }));
  }
  const known = new Map<string, Receipt>(receipts.map((r) => [r.lpn, r]));
  const lines = new Map(run.lines.map((l) => [l.lpn, l]));
  for (const l of run.lines) known.set(l.lpn, l);
  function previous(u: Receipt) {
    const at = priorScans[u.lpn];
    const prior = lines.get(u.lpn)?.previousSeenAt?.toISOString() ?? "";
    return (
      [prior, typeof at === "string" ? at : ""]
        .filter((t) => t && (!u.receivedDate || warehouseCalendarDay(new Date(t)) >= u.receivedDate))
        .sort()
        .pop() ?? ""
    );
  }
  const seen = new Map<string, { at: string; reads: number }>();
  const unknown = new Map<string, number>();
  for (const o of run.observations) {
    if (o.lpn) seen.set(o.lpn, { at: o.observedAt.toISOString(), reads: (seen.get(o.lpn)?.reads ?? 0) + 1 });
    else unknown.set(o.value, (unknown.get(o.value) ?? 0) + 1);
  }
  const events = await tx.propertyReviewEvent.findMany({
    where: {
      OR: [
        // Count decisions stay with the original audit even after another walk starts.
        { auditId: id, OR: [{ topic: "investigation" }, { action: { in: checklistActions } }, { topic: { in: ["unit", "critical", "locate", "identity", "history", "return", "cancelledDispatch", "unknown", "manifest"] } }] },
        {
          action: { notIn: checklistActions },
          createdAt: { lte: cutoff },
          OR: [{ auditId: id }, { lpn: { in: [...known.keys()] } }],
        },
      ],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  const checks = new Map<string, PropertyReviewEvent>();
  const histories = new Map<string, PropertyReviewEvent[]>();
  for (const e of events) {
    // Checks inform the reviewer but cannot change checklist evidence or
    // invalidate a concurrent manual decision.
    if (e.topic === "investigation") {
      if (physical && e.auditId === id && !checks.has(e.identity)) checks.set(e.identity, e);
      continue;
    }
    if (e.topic.startsWith("work:") || (physicalTopic(e.topic) && e.auditId !== id)) continue;
    histories.set(e.identity, [...(histories.get(e.identity) ?? []), e]);
  }
  const rows: ResultRow[] = [];
  function add(u: Receipt, identity: string, kind: string) {
    const history = histories.get(identity) ?? [];
    const last = history.find((e) => e.topic === "mars" && ["mars", "moved", "undo"].includes(e.action));
    const scan = seen.get(u.lpn);
    const line = lines.get(u.lpn);
    const row: ResultRow = {
      identity,
      kind,
      lpn: u.lpn,
      orderNumber: u.orderNumber,
      sku: u.sku,
      trackingNumber: u.trackingNumber,
      serialNumber: u.serialNumber,
      receivedDate: u.receivedDate,
      age: daysSinceReceipt(u.receivedDate, day),
      observed: scan?.at ?? "",
      reads: scan?.reads ?? 0,
      previous: previous(u),
      date: "",
      projected: null,
      route: [line?.route, line?.lane].filter(Boolean).join(" · "),
      note: line?.note ?? "",
      detail: "",
      issues: [],
      needsAnswer: false,
      noAction: false,
      category: "",
      critical: "",
      marsRequest: "",
      automatic: false,
      manual: last?.action === "mars",
      moved: last?.action === "moved",
      eligible: !!(line && u.orderNumber && u.sku && line.wmsStatus !== "Identity conflict"),
      version: "",
      history: history.map((e) => ({
        id: e.id,
        action: e.action,
        owner: e.owner,
        topic: e.topic,
        tasks: (e.handoff as {tasks:FollowUp[]}|null)?.tasks.map(k=>followUps[k]) ?? [],
        actorName: e.actorName,
        at: e.createdAt.toISOString(),
        note: e.note,
        until: e.until?.toISOString() ?? "",
      })),
    };
    const issue = (topic: string, reason: string, owner: Owner, facts: unknown = []) =>
      row.issues.push(makeIssue(topic, reason, owner, facts, history, physicalTopic(topic) ? new Date() : now));
    rows.push(row);
    return { row, issue };
  }
  const byOrder = new Map<string, Receipt[]>();
  for (const u of known.values()) byOrder.set(u.orderNumber, [...(byOrder.get(u.orderNumber) ?? []), u]);
  for (const u of known.values()) {
    const line = lines.get(u.lpn);
    const isSth = isSthUnit(u);
    const dmp = applianceEvidence(
      u,
      !isSth && Array.isArray(deliveries[u.orderNumber]) ? deliveries[u.orderNumber] : [],
      day,
    );
    const reservations = isSth
      ? sth.filter((s) => s.workOrder === u.trackingNumber && s.customerOrderNumber === u.orderNumber)
      : [];
    const shippingRow = reservations.length === 1 ? reservations[0] : null;
    const scheduled =
      shippingRow &&
      shippingRow.scheduledDeliveryDate > day &&
      ![shippingRow.deliveryStatus, shippingRow.detail?.status].some((s) =>
        /cancel|compl|msd|deliver(ed)?$/i.test(s ?? ""),
      ) &&
      shippingRow.detail?.items.some(
        (i) =>
          i.quantity > 0 &&
          [i.skuNumber, i.internetSkuNumber, i.modelNumber].some(
            (s) => s?.toUpperCase() === u.sku.toUpperCase(),
          ),
      )
        ? shippingRow.scheduledDeliveryDate
        : "";
    const future = isSth ? scheduled : dmp.date;
    const critical = criticalMissing(
      day,
      future,
      seen.has(u.lpn),
      !!previous(u),
      daysSinceReceipt(u.receivedDate, day) !== null,
    );
    const late = !!(shippingRow && u.receivedDate && shippingRow.scheduledDeliveryDate < u.receivedDate);
    const newReceipt = !!(u.receivedDate && u.receivedDate >= since);
    const specific = !!(dmp.latest?.exact && (dmp.canceled || dmp.date > day));
    if (!line && !u.pending && !critical && !newReceipt && !specific && !late && !histories.has(unitKey(u)))
      continue;
    const { row, issue } = add(u, unitKey(u), isSth ? "STH" : "Appliance");
    const conflict =
      line?.wmsStatus === "Identity conflict" || line?.labelReason === "Check conflicting serial numbers";
    const ambiguous =
      dmp.canceled &&
      byOrder
        .get(u.orderNumber)
        ?.some((other) =>
          competing({ ...u, serialNumber: u.serialNumber || dmp.latest?.line.serial || "" }, other),
        );
    row.automatic = !!(dmp.canceled && !conflict && !ambiguous);
    row.critical = critical;
    row.date = row.observed ? dmp.date : future;
    row.projected = row.date ? daysSinceReceipt(u.receivedDate, row.date) : null;
    row.detail = isSth
      ? "Ship To Home"
      : dmp.date
        ? dmp.uncertain
          ? "Same date · verify unit"
          : "DMP appointment"
        : ambiguous
          ? "Multiple LPNs match cancellation"
          : dmp.issue;
    if (physical && conflict) row.eligible = false;
    if (sources.serialCancellations && line?.route && (dmp.canceled || dmp.cancellationReview || line.labelReason.startsWith("STH canceled"))) {
      issue("cancelledDispatch", (row.automatic ? "DMP canceled · on manifest" : "Verify cancellation · on manifest") +
        " · " + line.route + " · " + line.lane + " · review before Finals", "Router",
        [id, run.dispatchDate, line.route, line.lane, u.serialNumber, dmp.canceled]);
    }
    const match = !isSth && mars && marsEvidence(u, mars.rows, byOrder.get(u.orderNumber) ?? []);
    const outstanding = dmp.returnRequests.filter(request => !match || !match.request.split(", ").includes(request));
    if (outstanding.length) {
      row.automatic = false;
      row.eligible = false;
      row.detail = "Verify DMP return #" + outstanding.join(", #") + " against MARS";
      issue("return", row.detail, "Warehouse", [id, outstanding, u.serialNumber]);
    }
    if (match) {
      row.marsRequest = match.request;
      row.automatic = false;
      row.eligible = false;
      row.detail = match.detail;
      const verify = conflict || !!ambiguous || match.kind === "review" || !!row.date || !!line?.route;
      if (!outstanding.length && (verify || (row.observed && match.kind === "departed"))) {
        issue("return", verify ? "Check MARS match and delivery" : "Scanned here · MARS reports departure",
          "Warehouse", [id, match.detail, row.observed, row.date, row.route, conflict]);
      }
      if (!verify) {
        row.category = match.kind === "departed" ? row.observed ? "Check departure" : "MARS departed" : "MARS pickup";
        if (match.kind === "pending" && !row.observed && !row.moved && (row.previous || line?.expected)) {
          row.category = "Locate";
          issue("locate", "Verify in MARS pickup area", "Warehouse", [id, match.detail]);
        }
        continue;
      }
    }
    if (!row.observed) {
      const cutoff = [
        u.receivedDate ?? "",
        line?.previousSeenAt ? warehouseCalendarDay(line.previousSeenAt) : "",
      ]
        .sort()
        .pop()!;
      const depart = isSth
        ? shippingRow &&
          !late &&
          shippingRow.scheduledDeliveryDate >= cutoff &&
          shippingRow.scheduledDeliveryDate <= day &&
          ["SCHEDULED", "COMPLETED", "DEP_PICKUP"].includes(shippingRow.deliveryStatus.toUpperCase()) &&
          (shippingRow.scheduledDeliveryDate === day ||
            shippingRow.deliveryStatus.toUpperCase() === "COMPLETED")
        : dmp.date === day ||
          (!dmp.date &&
            dmp.latest?.d.outcome === "Delivered" &&
            dmp.latest.d.day >= cutoff &&
            dmp.latest.d.day <= day);
      const replaced = !!(
        dmp.exchange &&
        dmp.prior?.exact &&
        dmp.candidates.some((c) => c.mismatch && c.d.day === day && c.d.outcome === "Order processed")
      );
      const priorCompletion = !!(
        shippingRow &&
        !late &&
        shippingRow.deliveryStatus === "COMPLETED" &&
        shippingRow.scheduledDeliveryDate < cutoff
      );
      const finalized = staged.find(
        (f) =>
          f.lpn === u.lpn &&
          f.order === u.orderNumber &&
          f.day === (row.date || (line?.route ? run.dispatchDate : "")) &&
          f.at >= row.previous &&
          warehouseCalendarDay(new Date(f.at)) >= (u.receivedDate ?? ""),
      );
      if (finalized && !conflict && !row.automatic && !row.manual && !row.moved) {
        row.category = "Staged";
        row.detail = "Finals scan · " + finalized.lane + " · " + finalized.day;
        row.critical = "";
      } else if (
        !row.previous &&
        row.age === null &&
        !line?.expected &&
        !conflict &&
        !row.manual &&
        !row.moved
      ) {
        row.category = "Awaiting receipt";
        row.detail = "No confirmed receipt at audit start";
        row.automatic = false;
      } else if (critical) {
        row.category = "Critical missing";
        row.detail = critical;
        issue("critical", "Find now · delivery " + row.date, "Warehouse", [
          id,
          row.previous,
          row.date,
          u.receivedDate,
        ]);
      } else if ((replaced || priorCompletion) && !conflict && !row.manual && !row.moved && !line?.route) {
        row.category = "Verify history";
        issue(
          "history",
          replaced
            ? "Prior delivery · verify original and replacement"
            : "Previously counted after STH completion",
          "Warehouse",
          id,
        );
      } else if (depart && !conflict && !row.manual && !row.moved && !line?.route) {
        row.category = "Verify departure";
        row.detail = isSth
          ? "STH · " + shippingRow?.scheduledDeliveryDate
          : "DMP · " + (dmp.date || dmp.latest?.d.day);
      } else {
        row.category = "Locate";
        issue(
          "locate",
          late
            ? "Received after STH delivery window"
            : row.automatic || row.manual
              ? "Locate for MARS"
              : line?.route
                ? "Locate for dispatch"
                : "Unaccounted for",
          "Warehouse",
          [id, row.previous, row.date, isSth ? "7-day storage target" : row.detail], // Preserve prior count decisions.
        );
      }
    } else {
      row.category = line?.expected ? "Counted" : "Found";
    }
    if (conflict) issue("identity", "Verify unit identity", "Warehouse", id);
    if (match) {
      row.detail = match.detail;
    } else if (row.moved) {
      row.detail = "MARS move confirmed";
      row.issues.push({
        topic: "mars",
        reason: "Moved to MARS",
        owner: "Warehouse",
        state: "Resolved",
        until: "",
        evidence: "",
      });
    } else if (row.automatic || row.manual) {
      issue("mars", row.automatic ? "DMP canceled · send to MARS" : "Manager requested MARS", "Warehouse", [
        row.automatic,
        row.manual,
        row.observed,
      ]);
    } else if (row.observed && !isSth) {
      const ageFacts = [u.receivedDate, row.date];
      if (row.age === null) issue("age", "Check receipt date", "Router", ageFacts);
      else if (row.age > 30 || (row.projected ?? 0) > 30)
        issue("age", row.age > 30 ? "Over 30 days" : "Will exceed 30 days", "Router", ageFacts);
      if (!row.date)
        issue("date", "No confirmed delivery · " + row.detail, "Router", [
          dmp.latest?.d.id,
          dmp.latest?.d.day,
        ]);
      else if (row.date === day) issue("date", "Due today · still here", "Router", row.date);
      if (line?.route) {
        const plan = labelPlan(u, deliveries[u.orderNumber] ?? [], null, day, {
          dispatch: run.dispatchDate ?? "",
          route: line.route,
          lane: line.lane,
        });
        if (plan.labelKind === "hold" || conflict)
          issue(
            "stage",
            "Check staging · " + (conflict ? line.labelReason : plan.labelReason),
            "Warehouse",
            [row.route, row.date, run.dispatchDate],
          );
      }
    }
  }
  for (const [value, reads] of unknown) {
    const { row, issue } = add(blank, hash([id, "unknown", value]), "Unknown");
    row.detail = value;
    row.reads = reads;
    row.category = "Unknown";
    issue("unknown", "Identify scan", "Warehouse");
  }
  // Gaps lack inventory identifiers. Use the frozen manifest for navigation only.
  const references = physical && unmatched?.length && sources.manifestId
    ? await tx.routeManifestItem.findMany({
        where: { snapshotId: sources.manifestId, customerOrderNumber: { in: [...new Set(unmatched.map(g => g.orderNumber))] }, isServiceOrAccessory: false },
        select: { customerOrderNumber: true, routeCode: true, sku: true, dwoNumber: true, msnNumber: true },
      })
    : [];
  for (const [i, g] of (unmatched ?? []).entries()) {
    const { row, issue } = add(
      { ...blank, orderNumber: g.orderNumber, sku: g.sku },
      hash([id, "manifest", i]),
      "Manifest",
    );
    const matches = references.filter(m => m.customerOrderNumber === g.orderNumber && m.sku === g.sku && m.routeCode === g.route);
    if (matches.length) {
      const work = matches.map(m => sthTarget(g.orderNumber, m.dwoNumber)?.work);
      const sth = work.every(Boolean);
      const codes = new Set(sth ? work : matches.map(m => m.msnNumber?.trim().toUpperCase()));
      const [code] = codes;
      // Never assign one of several shipments to a missing unit by position.
      const unique = codes.size === 1 && code && (sth || /^[A-Z0-9]{10}$/.test(code));
      row.manifestReference = { sth, trackingNumber: unique ? code : "" };
    }
    row.route = g.route;
    row.detail = g.description;
    row.category = "Manifest";
    issue("manifest", "No LPN match", "Warehouse");
  }
  let total = 0;
  let remaining = 0;
  const reviewers = new Set<string>();
  for (const row of rows) {
    const history = histories.get(row.identity) ?? [];
    const check = history.find((e) => checklistActions.includes(e.action));
    const discrepancies = row.issues.filter(i => physicalTopic(i.topic));
    row.noAction = discrepancies.length > 0 && check?.action === "no_action" &&
      (check.evidence === checklistEvidence(row) || check.evidence === legacyEvidence(row));
    if (row.noAction && check) reviewers.add(check.actorName);
    for (const issue of discrepancies) {
      const decision = history.find((e) => e.topic === issue.topic && e.action !== "note");
      const own = decision?.auditId === id;
      // An expired follow-up is still a recorded answer for the count that scheduled it.
      const scheduled = own && decision.action === "snooze" && decision.evidence === issue.evidence;
      if (issue.state !== "Open" || scheduled) {
        if (own) reviewers.add(decision.actorName);
      } else if (!row.noAction) {
        row.needsAnswer = true;
      }
    }
    if (discrepancies.length) total++;
    if (physical) {
      row.issues = discrepancies;
      row.history = row.history.filter(h => physicalTopic(h.topic) || h.topic === "unit");
    }
    if (row.needsAnswer) remaining++;
    row.version = hash([id, row.identity, row.history[0]?.id, row.issues, row.reads, row.eligible, row.marsRequest, row.detail]);
    if (physical) {
      const check = checks.get(row.identity);
      if (row.needsAnswer && check?.evidence === row.version) {
        row.finding = { action: check.action as Finding["action"], note: check.note, at: check.createdAt.toISOString() };
      }
      if (row.needsAnswer && !row.finding && row.kind === "Appliance" && !row.marsRequest &&
          Array.isArray(deliveries[row.orderNumber]) && deliveries[row.orderNumber].some(d => d.exceptions)) {
        const saved = applianceFinding(row, deliveries[row.orderNumber], day);
        row.finding = { action: "hold", note: "Morning sync · " + saved.note + " Run a live check.", at: sources.dmpAt };
      }
      const decision = history.find(h => h.topic === "locate" && h.action !== "note");
      row.autoResolved = decision?.actorId === "system:dmp" && decision.action === "resolve" &&
        discrepancies.some(i => i.topic === "locate" && i.state === "Resolved");
    }
  }
  return {
    id,
    current: physical && editable && day === warehouseCalendarDay() && !!run.finishedAt && !!run.observations.length &&
      !(await tx.dailyClosure.findFirst({ where: { day, reopenedAt: null }, select: { id: true } })),
    automaticChecks: process.env.TEMCO_AUTO_RESOLVE_DELIVERIES === "true",
    reconciliation: {
      total,
      answered: total - remaining,
      remaining,
      complete: !!run.finishedAt && !!snap && remaining === 0,
      reviewers: [...reviewers],
    },
    dispatch: run.dispatchDate,
    day,
    startedAt: run.startedAt.toISOString(),
    open: !!run.active,
    editable: physical ? !!run.finishedAt && !!snap : editable,
    available: !!snap,
    scans: run.observations.length,
    zeroScanClose,
    notes: run.notes,
    sources: {
      inventory: sources.inventoryAt,
      manifest: sources.loadedAt,
      appliances: sources.dmpAt,
      sth: sources.sthAt,
      mars: mars?.at ?? "",
    },
    rows,
    gaps: sources.unmatchedLines ?? 0,
  };
}
export async function reconciliationProgress(tx: Tx, id: string) {
  return (await report(tx, id, "reconciliation")).reconciliation;
}
export async function pendingReceipts(tx: Tx, id: string) {
  const previous = await report(tx, id, "reconciliation");
  return previous.rows.filter(
    (row) =>
      !row.observed &&
      row.receivedDate &&
      row.issues.some((i) => ["locate", "critical"].includes(i.topic) && i.state !== "Resolved"),
  );
}
export type ReviewReport = Awaited<ReturnType<typeof report>>;
export function reviewReport(id: string, view: "results" | "reconciliation" = "results") {
  return prisma.$transaction((tx) => report(tx, id, view), { isolationLevel: "RepeatableRead", timeout: 20000 });
}

export type ReviewInput = {
  view?: "reconciliation";
  findingAt?: string;
  requireCurrent?: boolean;
  tasks?: FollowUp[];
  id: string;
  identity: string;
  version: string;
  topic: string;
  note: string;
  choice: "refer" | "short_ship" | "note" | "resolve" | "reopen" | "snooze" | "mars" | "undo" | "moved" | "no_action" | "undo_no_action";
  hours?: number;
};
export async function recordReview(input: ReviewInput, actor: { id: string; role: string; name: string }) {
  const { id, identity, version, topic, choice, note, hours } = input;
  const manager = reviewManager(actor.role);
  if (choice !== "note" && choice !== "moved" && !manager)
    throw new RelayError("Manager access required.", 403);
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "PropertyAudit" WHERE id=${id} FOR UPDATE`;
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(79019412)`;
      const data = await report(tx, id, input.view);
      if (input.view === "reconciliation" && (data.open || !data.available || (topic !== "unit" && !physicalTopic(topic))))
        throw new RelayError("Choose a discrepancy from a completed audit.", 409);
      const row = data.rows.find((r) => r.identity === identity);
      const checkoff = checklistActions.includes(choice);
      if ((checkoff || ["resolve", "reopen", "snooze", "refer", "short_ship"].includes(choice)) && (data.open || !data.available))
        throw new RelayError("Finish scanning a full audit before checking off items.", 409);
      if ((!checkoff && !data.editable && !physicalTopic(topic)) || !row || row.version !== version)
        throw new RelayError("This review changed. Refresh before saving.", 409);
      if (input.requireCurrent && (!data.current || !row.needsAnswer))
        throw new RelayError("This item is no longer awaiting review.", 409);
      if (input.findingAt !== undefined && input.findingAt !== (row.finding?.at ?? ""))
        throw new RelayError("Delivery evidence changed. Refresh and review it before accepting.", 409);
      if (input.requireCurrent && choice==="resolve") {
        const {validateChecks}=await import("./property-checks");
        const [check]=await validateChecks(tx,data,[{identity,version,lpn:row.lpn,action:"candidate",note:""}],new Date());
        if (check?.action!=="candidate")throw new RelayError("Warehouse evidence changed. Check the unit again.",409);
      }
      if (row.lpn)
        await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${row.lpn}, 7124))`;
      const issue = row.issues.find((i) => i.topic === topic);
      if (choice === "refer" || choice === "short_ship") {
        if (!physicalTopic(topic) || !issue || issue.state !== "Open" || !input.view)
          throw new RelayError("Choose an open discrepancy.", 409);
        if (choice === "short_ship" && !missingTopic(topic)) throw new RelayError("Choose a missing item.");
        if (choice === "refer" && (!input.tasks?.length || input.tasks.some(t => !Object.hasOwn(followUps,t)) ||
          new Set(input.tasks).size !== input.tasks.length))
          throw new RelayError("Choose a follow-up task.");
      } else if (checkoff) {
        if (topic !== "unit" || hours !== undefined || !(choice === "no_action" ? row.needsAnswer : row.noAction))
          throw new RelayError("Check the current reconciliation item.", 409);
      } else if (choice === "mars" || choice === "undo" || choice === "moved") {
        if (
          topic !== "mars" ||
          !row.eligible ||
          (choice === "mars" && (row.manual || row.automatic || row.moved)) ||
          (choice === "undo" && !row.manual && !row.moved) ||
          (choice === "moved" && (!row.observed || row.moved || (!row.manual && !row.automatic)))
        )
          throw new RelayError("Check the unit and scan it before confirming a move.", 409);
      } else if (choice === "note") {
        if (topic !== "unit" && !issue) throw new RelayError("Choose a valid issue.");
      } else {
        if (!issue || topic === "mars" || (choice === "reopen") === (issue.state === "Open"))
          throw new RelayError("Check the current issue.", 409);
        if (choice === "snooze" && topic === "critical")
          throw new RelayError("Critical missing units must be investigated.");
        if (choice === "resolve" && topic === "age")
          throw new RelayError("Choose a follow-up time for storage approval.");
      }
      const resolvingDiscrepancy = input.view === "reconciliation" && choice === "resolve" && physicalTopic(topic);
      if (!checkoff && !note.trim() && choice !== "moved" && !resolvingDiscrepancy) throw new RelayError("Add a note explaining the decision.");
      if (
        choice === "snooze" &&
        (!hours || ![24, 48, 168, 336, 720].includes(hours) || (!["age"].includes(topic) && hours > 48))
      )
        throw new RelayError("Choose a follow-up time.");
      const until = choice === "snooze" ? new Date(Date.now() + hours! * 3600000) : null;
      await tx.propertyReviewEvent.create({
        data: {
          auditId: id,
          identity,
          lpn: row.lpn,
          topic,
          ...(choice === "refer" && { handoff: {
            tasks: input.tasks!, orderNumber: row.orderNumber, sku: row.sku, trackingNumber: row.trackingNumber,
            serialNumber: row.serialNumber, detail: row.detail, day: data.day,
          } }),
          evidence: checkoff ? checklistEvidence(row) : issue?.evidence ?? "",
          actorId: actor.id,
          actorName: actor.name,
          owner: checkoff
            ? row.issues.find((i) => physicalTopic(i.topic) && i.state === "Open")?.owner ?? "Router"
            : issue?.owner ?? (topic === "mars" ? "Warehouse" : "Router"),
          action: choice,
          note: note.trim(),
          until,
        },
      });
    },
    { timeout: 20000 },
  );
}
