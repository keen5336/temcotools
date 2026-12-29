import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "./db/warehouse";
import { RelayError } from "./api-relay/model";
import { parseLookup } from "./dmp-core";
import { warehouseCalendarDay } from "./pick-waves-manifest-core";
import { linkReturns } from "./dmp-returns";
import type { Delivery } from "./dmp-deliveries";
import type { AsnUnit } from "./wms-receiving";
import { applyDirective, competing } from "./property-directives";
import { isSthUnit } from "./property-sth";
import { labelPlan, receivingLabelDate } from "./property-label-plan";
import {
  drawing,
  labelNames,
  renderPropertyLabel,
  selectedData,
  type LabelPreview,
  type LabelRequest,
  type LabelKind,
  type PrintSelection,
} from "./property-label";

const issued = (status: string) => status === "submitted" || status === "sent";
type Tx = Prisma.TransactionClient;
async function plan(tx: Tx, req: LabelRequest, operator: string): Promise<LabelPreview> {
  const { lpn, auditId, observationId } = req;
  const [row, active, last] = await Promise.all([
    tx.wmsInventoryItem.findUnique({ where: { lpn } }),
    tx.propertyAuditLine.findFirst({
      where: { lpn, audit: { active: "warehouse", mode: "walk" } },
      include: { audit: { select: { startedAt: true } } },
    }),
    tx.propertyLabelJob.findFirst({ where: { lpn, test: false }, orderBy: { createdAt: "desc" } }),
  ]);
  if (auditId && active?.auditId !== auditId) throw new RelayError("Audit changed. Refresh the audit.", 409);
  if (observationId) {
    const scan = await tx.propertyObservation.findUnique({ where: { id: observationId } });
    if (!auditId || !scan || scan.auditId !== auditId || scan.lpn !== lpn || scan.operatorId !== operator)
      throw new RelayError("Check the saved scan.", 409);
  }
  const item = active ?? row;
  if (!item || (!auditId && !row)) throw new RelayError("This LPN is no longer available.", 404);
  if (
    active &&
    (active.wmsStatus === "Identity conflict" ||
      (row && (row.orderNumber !== active.orderNumber || row.sku !== active.sku || (row.serialNumber && active.serialNumber && row.serialNumber !== active.serialNumber))))
  )
    throw new RelayError("Unit identity changed. Review the order and SKU before printing.", 409);
  const today = warehouseCalendarDay();
  const directive = await applyDirective(tx, item, active, today);
  const facts = active
    ? { ...active, ...directive }
    : labelPlan(
        item,
        isSthUnit(item)
          ? []
          : linkReturns((
              await tx.dmpDelivery.findMany({
                where: { orderNumber: item.orderNumber },
                select: { observation: true },
              })
            ).map((r) => r.observation as Delivery)),
        row?.asn as AsnUnit | null,
        today,
      );
  if (!active && directive) Object.assign(facts, directive);
  const data = {
    lpn,
    orderNumber: item.orderNumber,
    sku: item.sku,
    trackingNumber: item.trackingNumber,
    customerName: row?.customerName || "",
    description: row?.description || "",
    serialNumber: facts.labelSerial || item.serialNumber,
    deliveryDate: facts.labelDate,
    lane: active?.lane || "",
    route: active?.route || "",
  };
  if (facts.labelKind === "mars" && !directive) {
    const otherUnit = { lpn: { not: lpn }, orderNumber: item.orderNumber, sku: item.sku };
    // The same order and model can identify both an original and a replacement.
    const peers = await tx.wmsInventoryItem.findMany({
      where: otherUnit,
      select: { lpn: true, orderNumber: true, sku: true, serialNumber: true, trackingNumber: true },
    });
    if (peers.some(other => competing({ ...item, serialNumber: data.serialNumber }, other))) {
      facts.labelKind = "hold";
      facts.labelReason = "Multiple LPNs match. Verify before moving to MARS.";
    }
  }
  const stale = !!active && warehouseCalendarDay(active.audit.startedAt) !== today;
  const hold = stale || facts.labelKind === "hold";
  let reason = stale ? "Audit is from a previous day. Review current data." : facts.labelReason;
  let suggested: LabelKind | null = hold
    ? null
    : facts.labelKind === "pick"
      ? "pick"
      : facts.labelKind === "mars"
        ? "mars"
        : facts.labelKind === "standard"
          ? "standard"
          : null;
  // A scan is evidence of an appointment, not a print. Compare the target
  // with the latest real label, falling back to the matching receiving sticker.
  // Without either baseline, retain the audit's new/changed date decision.
  if (active && !hold && data.deliveryDate && (!suggested || suggested === "standard")) {
    if (last) {
      if (last.kind !== "standard" || last.deliveryDate !== data.deliveryDate) {
        suggested = "standard";
        reason = "Update the delivery or routing label";
      }
    } else {
      const original = receivingLabelDate(data, row?.asn as AsnUnit | null);
      if (original) {
        const changed = original !== data.deliveryDate;
        suggested = changed ? "standard" : null;
        reason = changed
          ? "Original appointment " + original + " · deliver " + data.deliveryDate
          : "Receiving label matches " + data.deliveryDate;
      }
    }
  }
  let history = "";
  if (last) {
    history =
      (issued(last.status) ? "Submitted" : "Attempt unconfirmed") +
      " · " +
      labelNames[last.kind as LabelKind] +
      " · " +
      last.createdAt.toLocaleString("en-US", { timeZone: "America/Chicago" }) +
      " CT";
    // Submission history is independent of last seen date. A new count
    // always gets its own pick. Reprints count just like automatic jobs.
    const sameStandard = (!suggested || suggested === "standard") && last.kind === "standard" &&
      !!data.deliveryDate && last.deliveryDate === data.deliveryDate;
    const sameMars = suggested === "mars" && last.kind === "mars";
    if (!hold && (sameStandard || (sameMars && issued(last.status)))) {
      suggested = null;
      reason = issued(last.status)
        ? "Label already submitted"
        : "Print unconfirmed · check the label before reprinting";
    }
  }
  try {
    drawing(data, "standard", false);
  } catch {
    throw new RelayError("Check the LPN. It cannot safely fit the barcode.");
  }
  const revision = createHash("sha256")
    .update(JSON.stringify([data, active?.auditId, facts.labelKind, hold, last?.id, last?.status]))
    .digest("hex");
  return {
    data,
    history,
    suggested,
    reason,
    hold,
    revision,
    operational: facts.labelKind === "mars" ? "mars" : facts.labelKind === "pick" ? "pick" : "standard",
    activeAuditId: active?.auditId,
    canPrint: !process.env.TEMCO_DEV_MODE,
  };
}

export function previewPropertyLabel(req: LabelRequest, operator: string) {
  return prisma.$transaction((tx) => plan(tx, req, operator));
}
type Options = { printerId: string; selection?: PrintSelection; revision?: string };
export async function reservePropertyLabel(req: LabelRequest, operator: string, options: Options) {
  const automatic = !!req.observationId;
  if (process.env.TEMCO_DEV_MODE) throw new RelayError("Dev is preview only.", 403);
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${req.lpn}, 7124))`;
    const preview = await plan(tx, req, operator);
    const { data, suggested, reason } = preview;
    let selection: PrintSelection;
    if (automatic) {
      if (!suggested) return { message: reason || "No label needed" };
      if (
        await tx.propertyLabelJob.findFirst({
          where: {
            auditId: req.auditId,
            lpn: req.lpn,
            test: false,
            ...(suggested === "mars" ? { kind: "mars" } : {}),
          },
        })
      )
        return { message: "Already requested this audit · reprint if needed" };
      selection = { kind: suggested, test: false, date: "", lane: "" };
    } else {
      if (!options.selection || options.revision !== preview.revision)
        throw new RelayError("Label changed. Reopen to review.", 409);
      selection = options.selection;
    }
    const { kind, test } = selection;
    if (!test && (preview.hold || kind !== preview.operational))
      throw new RelayError("Use the recommended label or a marked test print.", 409);
    const unit = selectedData(data, selection);
    if (unit.deliveryDate && !parseLookup("date", unit.deliveryDate))
      throw new RelayError("Check delivery date.");
    if (kind === "pick" && (!unit.deliveryDate || !/^STG-\d{1,2}-[A-E]$/.test(unit.lane)))
      throw new RelayError("Check the date and staging lane.");
    const printer = await tx.labelPrinter.findFirst({
      where: { id: options.printerId, isActive: true },
      select: { id: true, name: true, endpoint: true, contentType: true },
    });
    if (!printer) throw new RelayError("Select an active printer.");
    const zpl = renderPropertyLabel(unit, kind, test);
    const job = await tx.propertyLabelJob.create({
      data: {
        operatorId: operator,
        printerId: printer.id,
        lpn: req.lpn,
        auditId: req.auditId ?? preview.activeAuditId,
        observationId: req.observationId,
        kind,
        automatic,
        test,
        deliveryDate: unit.deliveryDate,
        lane: unit.lane,
        route: unit.route,
      },
    });
    return { id: job.id, zpl, printer, message: labelNames[kind] };
  });
}
export async function finishPropertyLabel(id: string, operatorId: string, status: "uncertain" | "sent" | "submitted") {
  const result = await prisma.propertyLabelJob.updateMany({
    where: { id, operatorId, status: "pending" },
    data: { status, finishedAt: new Date() },
  });
  if (!result.count) throw new RelayError("Check print history before trying again.", 409);
}
