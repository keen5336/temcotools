import { physicalTopic } from "@/lib/property-topics";
import { prisma } from "@/lib/db";
import { relayConnections, requestViaRelay } from "@/lib/api-relay/service";
import type { RelayOwner } from "@/lib/api-relay/control";
import { connectedReader, validateChecks } from "@/lib/property-checks";
import { applianceFinding, type Reader } from "@/lib/property-investigation";
import { parseLookup } from "@/lib/dmp-core";
import { parseDeliveries, revisit, type Delivery } from "@/lib/dmp-deliveries";
import { linkReturns } from "@/lib/dmp-returns";
import { reviewSignals } from "@/lib/dmp-exceptions";
import { isCancelled } from "@/lib/dmp-merchandise";
import { readDetail, readOrderPage, type SthDelivery } from "@/lib/sth";
import { lookupOrderInventory, type InquiryCandidate } from "@/lib/wms-order-inquiry";
import { reviewMars, marsEvidence } from "@/lib/property-mars";
import { classifyMarsUnit } from "@/lib/mars/classification";
import { warehouseCalendarDay } from "@/lib/pick-waves-manifest-core";
import type { ReviewReport, ResultRow } from "@/lib/property-reviews";
import { date, facts, outcomes, signals } from "./investigator";
import { AiError } from "./policy";

const same = (a?: string | null, b?: string | null) =>
  !!a && !!b && a.trim().toUpperCase() === b.trim().toUpperCase();
const day = (d?: Date | null) => (d && Number.isFinite(d.getTime()) ? warehouseCalendarDay(d) : null);
const localDay = (s?: string) => (s ? day(new Date(s)) : null);
type Live = { wms?: InquiryCandidate[]; appliance?: Delivery[]; sth?: SthDelivery[]; noteSignals?: string[] };

async function shipping(reader: Reader, row: ResultRow): Promise<Live> {
  const order = row.orderNumber;
  const page = readOrderPage(
    await reader.sth({ name: "sth_by_order", input: { orderNumber: order, page: 1 } }),
    order,
    1,
  );
  if (page.more) throw new Error("Incomplete order");
  const rows: SthDelivery[] = page.rows;
  const match = rows.filter((s) => s.workOrder === row.trackingNumber);
  if (match.length !== 1) return { sth: rows };
  const s = match[0];
  const raw = await reader.sth({
    name: "sth_delivery_details",
    input: { customerOrderNumber: order, workOrderNumber: s.workOrder, reservationId: s.reservationId },
  });
  s.detail = readDetail(raw, s);
  const notes = (raw as { notes?: { text?: string }[] }).notes;
  return {
    sth: rows,
    noteSignals: Array.isArray(notes) ? reviewSignals(notes.map((n) => ({ deliveryNoteText: n?.text }))) : [],
  };
}

export async function readLive(row: ResultRow, owner?: RelayOwner): Promise<Live> {
  const lookup = parseLookup("order", row.orderNumber);
  if (!owner || !lookup) return {};
  const tabs = await relayConnections(owner).catch(() => []);
  const wms =
    process.env.TEMCO_DEV_MODE === "copy"
      ? undefined
      : tabs.find((t) => t.relayId === "wms" && t.ready && !t.sleeping);
  const reader = await connectedReader(owner, tabs);
  const [labels, delivery] = await Promise.all([
    wms
      ? lookupOrderInventory((op, params) => requestViaRelay(owner, wms.id, op, params), lookup.query).catch(
          () => undefined,
        )
      : undefined,
    (async (): Promise<Live> => {
      if (row.kind === "STH") return shipping(reader, row);
      const result = parseDeliveries(await reader.appliance(lookup.query), lookup, true);
      return { appliance: result.filter((d) => same(d.order, lookup.query)) };
    })().catch(() => ({})),
  ]);
  return { ...delivery, wms: labels };
}

export function attempts(row: ResultRow, history: Delivery[]) {
  return history
    .filter((d) => same(d.order, row.orderNumber))
    .map((d) => {
      const lines = d.lines.filter((l) => same(l.sku, row.sku) || same(l.model, row.sku));
      return {
        day: date(d.day),
        scheduled: date(d.scheduled),
        proposed: date(d.proposed),
        outcome: outcomes.has(d.outcome) ? d.outcome : "Unknown",
        revisit: !!revisit(d),
        conflict: !!d.conflict,
        arrived: d.events?.some((e) => e.code === "ARRIVAL"),
        completed: d.events?.some((e) => e.code === "COMPLETE"),
        linkedOrder: !!d.links?.length,
        otherLines: d.lines.length - lines.length,
        noteSignals: (d.reviewSignals ?? []).filter((s) => signals.has(s)),
        matchingModel: lines.map((l) => ({
          quantity: Number.isSafeInteger(l.quantity) ? l.quantity : null,
          serial:
            !row.serialNumber || !l.serial ? "unknown" : same(row.serialNumber, l.serial) ? "same" : "different",
          trackingMatches: same(row.trackingNumber, l.msn),
          cancelled: !!isCancelled(d, l),
          exceptionOnLine: !!d.exceptions?.skus.includes(l.sku),
          related: !!(l.relatedUnit || l.links?.length),
        })),
      };
    });
}

export async function orderContext(report: ReviewReport, row: ResultRow, owner?: RelayOwner, read = readLive) {
  const started = new Date();
  const { orderNumber: order, lpn } = row;
  const sth = row.kind === "STH";
  const orderRows = order ? report.rows.filter((r) => r.orderNumber === order) : [row];
  const [live, snap, current, inventory, units, mars, localReturns, finals, scan, pick, savedSth] =
    await Promise.all([
      read(row, owner),
      prisma.propertyReviewSnapshot.findUniqueOrThrow({
        where: { auditId: report.id },
        select: { deliveries: true },
      }),
      order && !sth
        ? prisma.dmpDelivery.findMany({
            where: { orderNumber: order },
            orderBy: { day: "desc" },
            select: { observation: true, checkedAt: true },
          })
        : [],
      order || lpn
        ? prisma.wmsInventoryItem.findMany({
            where: { OR: [...(order ? [{ orderNumber: order }] : []), ...(lpn ? [{ lpn }] : [])] },
            select: {
              lpn: true,
              orderNumber: true,
              sku: true,
              serialNumber: true,
              receivedDate: true,
              asn: true,
              asnOnly: true,
              asnOpen: true,
              lastSeenAt: true,
            },
          })
        : [],
      order
        ? prisma.propertyUnit.findMany({
            where: { orderNumber: order },
            select: { lpn: true, sku: true, lastSeenAt: true },
          })
        : [],
      reviewMars(prisma, new Date(0), new Date()),
      order
        ? prisma.marsUnit.findMany({
            where: { orderNumber: order },
            select: {
              modelNumber: true,
              serialNumber: true,
              returnStatus: true,
              requestStatus: true,
              archivedAt: true,
              localStatus: true,
              staged: true,
              lastScannedAt: true,
              lastAuditSeenAt: true,
              presentInLatestImport: true,
            },
          })
        : [],
      lpn
        ? prisma.finalsItem.findMany({
            where: { lpn, removedInAmendment: null },
            select: { finalizedAt: true, finalizedMethod: true },
            orderBy: { finalizedAt: "desc" },
          })
        : [],
      lpn
        ? prisma.propertyObservation.findFirst({
            where: { OR: [{ lpn }, { value: lpn }] },
            orderBy: { observedAt: "desc" },
            select: { observedAt: true },
          })
        : null,
      lpn
        ? prisma.pickWaveScan.findFirst({
            where: { OR: [{ scannedValue: lpn }, { item: { lpn } }] },
            orderBy: { createdAt: "desc" },
            select: { createdAt: true },
          })
        : null,
      sth && order
        ? prisma.$queryRaw<
            { entry: SthDelivery; at: Date }[]
          >`SELECT DISTINCT ON (r->>'workOrder') r AS entry,s."finishedAt" AS at FROM "SthSync" s, LATERAL jsonb_array_elements(s.state->'rows') r WHERE s.phase='complete' AND r->>'customerOrderNumber'=${order} ORDER BY r->>'workOrder',s."finishedAt" DESC`
        : [],
    ]);
  const baseline = (snap.deliveries as Record<string, Delivery[]> | null)?.[order];
  const original = !sth && order && Array.isArray(baseline) ? baseline : [];
  const saved = current.map((c) => c.observation as Delivery);
  const returns = order ? (mars?.rows.filter((r) => same(r.orderNumber, order)) ?? []) : [];
  const match = marsEvidence(row, returns, orderRows);
  const history = live.appliance?.length ? linkReturns(live.appliance, returns) : saved.length ? saved : original;
  const selected = inventory.find((i) => same(i.lpn, lpn));
  const label = live.wms?.find((i) => same(i.lpn, lpn));
  const hasConflict =
    !!selected &&
    (!same(selected.orderNumber, order) ||
      !same(selected.sku, row.sku) ||
      !!(selected.serialNumber && row.serialNumber && !same(selected.serialNumber, row.serialNumber)));
  const candidate = live.appliance?.length ? applianceFinding(row, history, report.day) : null;
  const [verified] = candidate
    ? await prisma.$transaction((tx) =>
        validateChecks(tx, report, [{ ...candidate, identity: row.identity, version: row.version, lpn }], started),
      )
    : [];
  const source = sth ? "Ship to Home" : "DMP";
  const remote = sth ? live.sth : live.appliance;
  const input = facts(
    { ...row, finding: verified ? { ...verified, at: started.toISOString() } : undefined },
    history,
    report.day,
    0,
  );
  input.findingAt = row.finding?.at ?? "";
  const disposition = localReturns.map((r) => ({
    sameModel: same(r.modelNumber, row.sku),
    sameSerial: same(r.serialNumber, row.serialNumber),
    bucket: classifyMarsUnit(r).bucket,
    staged: !!r.staged,
    lastScan: day(r.lastScannedAt),
    lastAudit: day(r.lastAuditSeenAt),
  }));
  const marsDay = localDay(mars?.at);
  const overlapping = live.wms?.some((i) => same(i.sku, row.sku) && !same(i.lpn, lpn));
  const proofMissing =
    !label ||
    !!(label.trackingNumber && row.trackingNumber && !same(label.trackingNumber, row.trackingNumber)) ||
    (!!label.receivedDate && label.receivedDate !== (row.receivedDate || "")) ||
    !same(label.sku, row.sku) ||
    overlapping ||
    hasConflict ||
    !marsDay ||
    marsDay < report.day ||
    match ||
    disposition.some((r) => r.sameSerial);
  if (proofMissing || !verified || verified.action !== "candidate" || sth || row.finding?.action === "hold")
    input.evidence.mayResolve = false;
  const shipments = (live.sth ?? savedSth.map((s) => s.entry)).map((s) => ({
    selectedWorkOrder: same(s.workOrder, row.trackingNumber),
    scheduled: date(s.scheduledDeliveryDate),
    status:
      ["COMPLETED", "CANCELLED", "CANCELED", "SCHEDULED", "IN_TRANSIT", "MISSED"].find(
        (v) => v === (s.detail?.status || s.deliveryStatus)?.toUpperCase(),
      ) ?? "Unknown",
    matchingSku: s.detail
      ? s.detail.items.some((i) => [i.modelNumber, i.skuNumber, i.internetSkuNumber].some((k) => same(k, row.sku)))
      : null,
  }));
  const warehouseSignals = reviewSignals(
    [row.note, ...row.history.map((h) => h.note)].map((deliveryNoteText) => ({ deliveryNoteText })),
  ).filter((s) => signals.has(s));
  const factsForOrder = {
    warehouse: {
      live: live.wms !== undefined,
      labelsFound: live.wms?.length ?? null,
      selectedLabelFound: !!label,
      sameModelOtherLabel: !!overlapping,
      receipt: date(label?.receivedDate) || date(selected?.receivedDate),
      inventoryConflict: hasConflict,
      inventory: inventory.map((i) => ({
        selected: same(i.lpn, lpn),
        sameModel: same(i.sku, row.sku),
        sameSerial: same(i.serialNumber, row.serialNumber),
        received: date(i.receivedDate),
        asnReceived: i.asn ? (i.asn as { received?: boolean }).received === true : null,
        asnOnly: !!i.asnOnly,
        asnOpen: !!i.asnOpen,
        lastReport: day(i.lastSeenAt),
      })),
    },
    scans: {
      audit: day(scan?.observedAt),
      pickWave: day(pick?.createdAt),
      previous: localDay(row.previous),
      finals: finals.map((f) => ({ day: day(f.finalizedAt), manual: f.finalizedMethod === "manual" })),
      units: units.map((u) => ({
        selected: same(lpn, u.lpn),
        sameModel: same(row.sku, u.sku),
        lastSeen: day(u.lastSeenAt),
      })),
    },
    audit: {
      units: orderRows.length,
      scanned: orderRows.filter((r) => r.observed).length,
      staging: orderRows.filter((r) => r.route).length,
      previouslyReviewed: !!row.history.length,
      noteSignals: warehouseSignals,
      decisions: row.history.map((h) => ({
        day: localDay(h.at),
        choice:
          ["note", "resolve", "reopen", "snooze", "refer", "short_ship", "no_action", "undo_no_action"].find(
            (v) => v === h.action,
          ) ?? "other",
      })),
      issues: row.issues
        .filter((i) => i.state === "Open")
        .map((i) => i.topic)
        .filter(physicalTopic),
    },
    delivery: {
      source,
      live: remote !== undefined,
      found: remote?.length ?? null,
      latestCheck: verified?.action ?? "unavailable",
      attempts: attempts(row, history),
      snapshot: attempts(row, original),
      lastSync: attempts(row, saved),
      shipments,
      savedShippingDay: sth ? day(savedSth.map((s) => s.at).sort((a, b) => b.getTime() - a.getTime())[0]) : null,
      noteSignals: live.noteSignals?.filter((s) => signals.has(s)) ?? [],
    },
    returns: { synced: marsDay, unit: match?.kind ?? null, orderCount: returns.length, local: disposition },
  };
  const lastDmp = day(current.map((c) => c.checkedAt).sort((a, b) => b.getTime() - a.getTime())[0]);
  const display = [
    live.wms
      ? "WMS live · " + live.wms.length + " labels · " + (label ? "unit matched" : "unit not matched")
      : process.env.TEMCO_DEV_MODE === "copy"
        ? "WMS · saved inventory in dev Copy mode"
        : "WMS live unavailable · using saved inventory",
    remote
      ? source + " live · " + remote.length + " records" + (!remote.length ? " · no match" : "")
      : source + " live unavailable · using saved evidence",
    marsDay && mars
      ? "MARS · " +
        new Date(mars.at).toLocaleString("en-US", {
          timeZone: "America/Chicago",
          dateStyle: "short",
          timeStyle: "short",
        }) +
        " CT · " +
        (match?.kind ?? "no unit match") +
        (marsDay < report.day ? " · older than audit day" : "")
      : "MARS sync unavailable",
    selected && "Inventory report · " + day(selected.lastSeenAt) + (selected.asnOnly ? " · ASN only" : ""),
    !remote && lastDmp && "Last saved DMP check · " + lastDmp,
    ...disposition
      .filter((r) => r.sameModel)
      .map(
        (r) =>
          "Local MARS · " +
          r.bucket.replaceAll("_", " ") +
          " · " +
          (r.sameSerial ? "matching serial" : "serial unverified"),
      ),
    "Order · " +
      factsForOrder.audit.scanned +
      " of " +
      orderRows.length +
      " audited · " +
      factsForOrder.audit.staging +
      " on manifest",
    hasConflict && "Inventory identity conflict",
    overlapping && "Another LPN shares this model",
    ...shipments.map(
      (s) => "STH · " + s.scheduled + " · " + s.status + (s.selectedWorkOrder ? " · matching work order" : ""),
    ),
    scan && "Last audit scan " + day(scan.observedAt),
    pick && "Last Pick Wave scan " + day(pick.createdAt),
    ...finals.filter((f) => f.finalizedAt).map((f) => "Finalized " + day(f.finalizedAt)),
    ...warehouseSignals.map((s) => "Warehouse note · " + s),
    ...input.display,
  ].filter((s): s is string => !!s);
  const evidence = { ...input.evidence, order: factsForOrder };
  if (JSON.stringify(evidence).length > 64000)
    throw new AiError("This order has too much history for one request. Review it manually.");
  return { ...input, evidence, display };
}
