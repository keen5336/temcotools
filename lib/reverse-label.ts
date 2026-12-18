import { Prisma, type WmsReverseLabel } from "@prisma/client";
import { prisma } from "./db/warehouse";
import { RelayError } from "./api-relay/model";
import { warehouseCalendarDay } from "./pick-waves-manifest-core";
import { gridBody, reviewRows, uploadWorkbook, verifyLabel, verifyResult, wmsData,
  type Match, type ReverseCall, type Unit } from "./reverse-label-core";
import { inventorySupplement } from "./wms-inventory";

export type ReverseItem = Unit & {
  id?: string; state: string; message: string; priorStatus: string;
  reportNote?: string | null; processedAt?: string | null;
};
type Operator = { userId: string; connectionId: string };
const reviewWindow = 15 * 60 * 1000;
const sameItem = (a: Unit, b: Unit) => a.orderNumber === b.orderNumber && a.sku === b.sku && a.lpn === b.lpn;
const summary = (row: WmsReverseLabel): ReverseItem => ({
  id: row.id, lpn: row.lpn, orderNumber: row.orderNumber, sku: row.sku, priorStatus: row.priorStatus,
  state: row.state, message: row.message, reportNote: row.reportNote, processedAt: row.processedAt?.toISOString(),
});

export async function reviewReverseLabels(operator: Operator, lpns: string[], call: ReverseCall) {
  const day = warehouseCalendarDay();
  const [inventory, previous] = await Promise.all([
    prisma.wmsInventoryItem.findMany({ where: { lpn: { in: lpns } } }),
    prisma.wmsReverseLabel.findMany({ where: { activeLpn: { in: lpns } } }),
  ]);
  const results = new Map<string, ReverseItem>();
  const candidates = inventory.filter(item => {
    const existing = previous.find(r => r.activeLpn === item.lpn);
    const issue = item.asnOnly ? "Awaiting LPN report" : !item.orderNumber.trim() || !item.sku.trim() ? "Missing order number or SKU"
      : inventorySupplement(item)?.conflict || (existing && !sameItem(item, existing)) ? "Inventory identity conflict" : "";
    if (issue) results.set(item.lpn, { lpn: item.lpn, orderNumber: item.orderNumber, sku: item.sku,
      priorStatus: item.status, state: "blocked", message: issue });
    else if (existing) results.set(item.lpn, summary(existing));
    return !issue && !existing;
  });
  if (inventory.length !== lpns.length) throw new RelayError("Inventory changed. Refresh the list and select the units again.", 409);
  if (candidates.length) {
    const body = await uploadWorkbook(candidates, day);
    let reviews;
    try {
      reviews = reviewRows(candidates, await wmsData(call("upload", body)), day);
    } catch {
      throw new RelayError("WMS could not validate the workbook. Run Connect Temco again in WMS and check the selection.", 502);
    }
    const eligible: Prisma.WmsReverseLabelCreateManyInput[] = [];
    for (const [i, item] of candidates.entries()) {
      const { row, message } = reviews[i];
      const unit = { lpn: item.lpn, orderNumber: item.orderNumber, sku: item.sku, priorStatus: item.status, message };
      if (!row) results.set(item.lpn, { ...unit, state: "blocked" });
      else eligible.push({ ...unit, ...operator, inventoryUpdatedAt: item.updatedAt, requestDate: day, state: "review", wmsRow: row });
    }
    await prisma.wmsReverseLabel.deleteMany({ where: { state: "review", createdAt: { lt: new Date(Date.now() - reviewWindow) } } });
    if (eligible.length) {
      const created = await prisma.wmsReverseLabel.createManyAndReturn({ data: eligible });
      for (const row of created) results.set(row.lpn, summary(row));
    }
  }
  return lpns.map(lpn => results.get(lpn)!);
}

export async function advanceReverseLabel(operator: Operator, id: string, action: "approve" | "generate", call: ReverseCall) {
  const generate = action === "generate";
  const stale = new RelayError("This review changed or expired. Reopen Reverse Label to check its current status.", 409);
  const record = await prisma.wmsReverseLabel.findUnique({ where: { id } });
  if (!record || record.state !== (generate ? "ready" : "review")) throw stale;
  if (!generate && (record.userId !== operator.userId || record.connectionId !== operator.connectionId ||
      record.createdAt.getTime() < Date.now() - reviewWindow || record.requestDate !== warehouseCalendarDay())) throw stale;
  const payload = gridBody(record.wmsRow, generate);
  const previous = record.wmsRow as Match;
  const uncertain = generate ? "Check label generation in WMS before printing" : "Check return in WMS before processing again";
  // Commit the claim before dispatch. A lost reply, crashed process or second
  // review never frees an LPN for another WMS write.
  try {
    await prisma.$transaction(async tx => {
      const current = await tx.wmsInventoryItem.findUnique({ where: { lpn: record.lpn } });
      if (!current || !sameItem(current, record) || inventorySupplement(current)?.conflict ||
          (!generate && (current.status !== record.priorStatus || +current.updatedAt !== +record.inventoryUpdatedAt))) throw stale;
      const claim = await tx.wmsReverseLabel.updateMany({ where: { id, state: record.state },
        data: { state: generate ? "generating" : "processing", message: uncertain,
          ...(!generate && { activeLpn: record.lpn, approvedAt: new Date() }) } });
      if (!claim.count) throw stale;
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw stale;
    throw err;
  }
  try {
    const data = await wmsData(call(generate ? "generate" : "match", payload));
    if (generate) {
      const { row, zpl } = verifyLabel(data, previous);
      return summary(await prisma.wmsReverseLabel.update({ where: { id }, data: {
        state: "saved", message: "Label saved · available to print", wmsRow: row, generatedAt: new Date(), zpl,
      } }));
    }
    const row = verifyResult(data, previous);
    return summary(await prisma.wmsReverseLabel.update({ where: { id }, data: {
      state: "ready", message: "Return processed · ready to generate", wmsRow: row, processedAt: new Date(),
    } }));
  } catch {
    return summary(await prisma.wmsReverseLabel.update({ where: { id }, data: { state: "uncertain", message: uncertain } }));
  }
}

export async function savedReverseLabel(id: string) {
  const row = await prisma.wmsReverseLabel.findUnique({ where: { id } });
  const current = row && await prisma.wmsInventoryItem.findUnique({ where: { lpn: row.lpn } });
  if (!row?.zpl || row.state !== "saved" || !current || !sameItem(row, current) || inventorySupplement(current)?.conflict)
    throw new RelayError("No saved label for this inventory item.", 409);
  return { lpn: row.lpn, zpl: row.zpl };
}
