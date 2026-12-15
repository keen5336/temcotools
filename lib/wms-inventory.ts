import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/warehouse";
import type { RelayOwner } from "@/lib/api-relay/control";
import { RelayError } from "@/lib/api-relay/model";
import { getRelayStatus, requestViaRelay } from "@/lib/api-relay/service";
import { isSameWarehouseDay, warehouseCalendarDay } from "@/lib/pick-waves-manifest-core";
import {
  inventoryRecordsEqual,
  parseWmsInventoryWorkbook,
  WmsInventoryValidationError,
  type WmsInventoryRecord,
} from "@/lib/wms-inventory-core";

export { WmsInventoryValidationError, parseWmsInventoryWorkbook };
export type { WmsInventoryRecord };

const UPDATE_CHUNK = 1000;

export type WmsInventorySyncSummary = {
  id: string;
  source: string;
  filename: string;
  totalRows: number;
  uniqueLpns: number;
  insertedCount: number;
  updatedCount: number;
  unchangedCount: number;
  duplicateCount: number;
  skippedBlankCount: number;
  durationMs: number;
  syncedBy: string | null;
  createdAt: string;
};

export function inventorySupplement(row: {
  supplement: Prisma.JsonValue; reportPending: boolean; orderNumber: string; sku: string;
}) {
  const original = row.supplement;
  if (!original || typeof original !== "object" || Array.isArray(original) || original.source !== "order_inquiry") return null;
  const conflict = !row.reportPending && (row.orderNumber.trim().toUpperCase() !== original.orderNumber ||
    row.sku.trim().toUpperCase() !== original.sku);
  return {
    source: "Order Inquiry",
    pending: row.reportPending, conflict,
    order: String(original.orderNumber), sku: String(original.sku),
  };
}

export type WmsInventoryBoard = {
  items: (WmsInventoryRecord & {
    supplement: ReturnType<typeof inventorySupplement>;
    reverse?: { id: string; state: string; message: string; processedAt: string | null; reportNote: string | null } | null;
    firstSeenAt: string; lastSeenAt: string; updatedAt: string;
  })[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
  totalAll: number;
  activeCount: number;
  deliveredCount: number;
  statusCounts: { status: string; count: number }[];
  vendors: string[];
  latestSync: WmsInventorySyncSummary | null;
  recentSyncs: WmsInventorySyncSummary[];
};

export async function syncWmsInventoryFromWorkbook(options: {
  buffer: Buffer;
  source: "wms_relay" | "xlsx_upload";
  filename: string;
  syncedByUserId?: string;
  reportStartedAt?: Date;
}): Promise<WmsInventorySyncSummary> {
  const started = Date.now();
  const parsed = parseWmsInventoryWorkbook(options.buffer);
  const now = new Date();

  const existingRows = await prisma.wmsInventoryItem.findMany({
    select: {
      lpn: true,
      reportPending: true,
      status: true,
      orderNumber: true,
      trackingNumber: true,
      vendor: true,
      receivedDate: true,
      sku: true,
      description: true,
      customerName: true,
    },
  });

  const existingByLpn = new Map<string, (typeof existingRows)[number]>();
  for (const row of existingRows) existingByLpn.set(row.lpn, row);

  const toInsert: WmsInventoryRecord[] = [];
  const toUpdate: WmsInventoryRecord[] = [];
  let unchangedCount = 0;

  for (const item of parsed.items) {
    const prev = existingByLpn.get(item.lpn);
    if (!prev) {
      toInsert.push(item);
    } else if (prev.reportPending || !inventoryRecordsEqual(prev, item)) {
      toUpdate.push(item);
    } else {
      unchangedCount++;
    }
  }

  // A label can be added while a report is importing. Upsert new rows too so
  // the report wins that race without discarding the original supplement.
  const changes = [...toInsert, ...toUpdate];
  for (let i = 0; i < changes.length; i += UPDATE_CHUNK) {
    const chunk = changes.slice(i, i + UPDATE_CHUNK);
    const values = chunk.map(
      (item) =>
        Prisma.sql`(${item.lpn}, ${item.status}, ${item.orderNumber}, ${item.trackingNumber}, ${item.vendor}, ${item.receivedDate}, ${item.sku}, ${item.description}, ${item.customerName ?? ""}, ${now}, ${now}, ${now})`,
    );
    await prisma.$executeRaw(
      Prisma.sql`
        INSERT INTO "WmsInventoryItem" ("lpn", "status", "orderNumber", "trackingNumber", "vendor", "receivedDate", "sku", "description", "customerName", "firstSeenAt", "lastSeenAt", "updatedAt")
        VALUES ${Prisma.join(values)}
        ON CONFLICT ("lpn") DO UPDATE SET
          "reportPending" = false,
          "status" = EXCLUDED."status",
          "orderNumber" = EXCLUDED."orderNumber",
          "trackingNumber" = EXCLUDED."trackingNumber",
          "vendor" = EXCLUDED."vendor",
          "receivedDate" = EXCLUDED."receivedDate",
          "sku" = EXCLUDED."sku",
          "description" = EXCLUDED."description",
          "customerName" = EXCLUDED."customerName",
          "lastSeenAt" = EXCLUDED."lastSeenAt",
          "updatedAt" = EXCLUDED."updatedAt"
      `,
    );
  }

  const durationMs = Date.now() - started;
  const sync = await prisma.wmsInventorySync.create({
    data: {
      source: options.source,
      filename: options.filename.slice(0, 255),
      totalRows: parsed.totalRows,
      uniqueLpns: parsed.items.length,
      insertedCount: toInsert.length,
      updatedCount: toUpdate.length,
      unchangedCount,
      duplicateCount: parsed.duplicateCount,
      skippedBlankCount: parsed.skippedBlankCount,
      durationMs,
      syncedByUserId: options.syncedByUserId ?? null,
    },
    include: { syncedByUser: { select: { displayName: true } } },
  });

  // A regular full relay pull is independent evidence. Never infer customer
  // delivery or physical removal from a missing LPN or the WMS reason code.
  if (options.source === "wms_relay" && options.reportStartedAt) {
    const pending = await prisma.wmsReverseLabel.findMany({
      where: { processedAt: { lt: options.reportStartedAt }, reportSyncId: null },
      select: { id: true, lpn: true, priorStatus: true, orderNumber: true, sku: true },
    });
    if (pending.length) {
      const byLpn = new Map(parsed.items.map(r => [r.lpn, r]));
      await prisma.$transaction(pending.map(record => {
        const current = byLpn.get(record.lpn);
        const reportNote = !current ? "Check WMS · absent from report"
          : current.orderNumber !== record.orderNumber || current.sku !== record.sku ? "Check WMS · identity changed"
          : current.status === record.priorStatus ? "Check WMS · status unchanged"
          : "Report changed · " + record.priorStatus + " → " + current.status;
        return prisma.wmsReverseLabel.updateMany({ where: { id: record.id, reportSyncId: null },
          data: { reportNote, reportSyncId: sync.id } });
      }));
    }
  }

  return {
    id: sync.id,
    source: sync.source,
    filename: sync.filename,
    totalRows: sync.totalRows,
    uniqueLpns: sync.uniqueLpns,
    insertedCount: sync.insertedCount,
    updatedCount: sync.updatedCount,
    unchangedCount: sync.unchangedCount,
    duplicateCount: sync.duplicateCount,
    skippedBlankCount: sync.skippedBlankCount,
    durationMs: sync.durationMs,
    syncedBy: sync.syncedByUser?.displayName ?? null,
    createdAt: sync.createdAt.toISOString(),
  };
}

export async function syncWmsInventoryViaRelay(options: {
  owner: RelayOwner;
  connectionId?: string;
  reportUid?: string;
  filterSysId?: string;
}) {
  const status = await getRelayStatus(options.owner);
  const wmsConnections = status.connections.filter((c) => c.relayId === "wms" && c.ready);
  const selected = options.connectionId
    ? wmsConnections.find((c) => c.id === options.connectionId)
    : wmsConnections[0];

  if (!selected) {
    throw new RelayError("No ready WMS relay connection found. Open WMS and run Connect Temco first.", 409);
  }

  const input: Record<string, string> = {};
  if (options.reportUid) input.reportUid = options.reportUid;
  if (options.filterSysId) input.filterSysId = options.filterSysId;

  const reportStartedAt = new Date();
  const response = (await requestViaRelay(options.owner, selected.id, "custom_report_lpn", input)) as {
    ok?: boolean;
    status?: number;
    contentType?: string;
    body?: string;
    bodyEncoding?: string;
    error?: string;
  };

  if (!response?.ok) {
    throw new RelayError(response?.error || "WMS LPN report request failed.", 502);
  }
  if (response.status && (response.status < 200 || response.status >= 300)) {
    throw new RelayError(`WMS returned HTTP ${response.status} when generating the LPN report.`, 502);
  }
  if (response.bodyEncoding !== "base64" || typeof response.body !== "string" || !response.body) {
    throw new RelayError("WMS LPN report did not return binary Excel data. Make sure the WMS relay is updated and reconnected.", 502);
  }

  const buffer = Buffer.from(response.body, "base64");
  // XLSX files are ZIP archives starting with "PK" (0x50 0x4B).
  if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    const preview = buffer.subarray(0, 180).toString("utf8").replace(/\s+/g, " ").trim();
    throw new RelayError(`WMS did not return an .xlsx file (content-type: ${response.contentType || "unknown"}): ${preview}`, 502);
  }

  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  return syncWmsInventoryFromWorkbook({
    buffer,
    source: "wms_relay",
    filename: `WMS_LPN_Report_${stamp}.xlsx`,
    syncedByUserId: options.owner.userId,
    reportStartedAt: !options.reportUid && !options.filterSysId ? reportStartedAt : undefined,
  });
}

export async function queryWmsInventory(params: {
  search?: string;
  status?: string;
  vendor?: string;
  hideDelivered?: boolean;
  pendingOnly?: boolean;
  page?: number;
  pageSize?: number;
}): Promise<WmsInventoryBoard> {
  const pageSize = Math.min(200, Math.max(10, params.pageSize ?? 100));
  const requestedPage = Math.max(1, params.page ?? 1);
  const search = (params.search ?? "").trim();
  const statusFilter = (params.status ?? "").trim();
  const vendorFilter = (params.vendor ?? "").trim();
  const hideDelivered = params.hideDelivered ?? true;

  const where: Prisma.WmsInventoryItemWhereInput = {};
  if (params.pendingOnly) where.reportPending = true;
  if (statusFilter && statusFilter !== "ALL") {
    where.status = statusFilter;
  } else if (hideDelivered) {
    where.NOT = { status: { equals: "Delivered", mode: "insensitive" } };
  }
  if (vendorFilter && vendorFilter !== "ALL") {
    where.vendor = vendorFilter;
  }
  if (search) {
    where.OR = [
      { lpn: { contains: search, mode: "insensitive" } },
      { orderNumber: { contains: search, mode: "insensitive" } },
      { trackingNumber: { contains: search, mode: "insensitive" } },
      { sku: { contains: search, mode: "insensitive" } },
      { vendor: { contains: search, mode: "insensitive" } },
      { description: { contains: search, mode: "insensitive" } },
      { customerName: { contains: search, mode: "insensitive" } },
    ];
  }

  const [total, statusGroups, vendorGroups, recentSyncRows] = await Promise.all([
    prisma.wmsInventoryItem.count({ where }),
    prisma.wmsInventoryItem.groupBy({ by: ["status"], _count: { _all: true }, orderBy: { _count: { lpn: "desc" } } }),
    prisma.wmsInventoryItem.groupBy({ by: ["vendor"], orderBy: { vendor: "asc" } }),
    prisma.wmsInventorySync.findMany({
      orderBy: { createdAt: "desc" },
      take: 10,
      include: { syncedByUser: { select: { displayName: true } } },
    }),
  ]);

  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, pageCount);

  const items = await prisma.wmsInventoryItem.findMany({
    where,
    orderBy: [{ receivedDate: "desc" }, { lpn: "asc" }],
    skip: (page - 1) * pageSize,
    take: pageSize,
  });

  const labels = await prisma.wmsReverseLabel.findMany({
    where: { activeLpn: { in: items.map(item => item.lpn) } },
    select: { id: true, activeLpn: true, state: true, message: true, processedAt: true, reportNote: true, orderNumber: true, sku: true },
  });
  const byLpn = new Map(labels.map(label => [label.activeLpn, label]));
  function reverseStatus(item: WmsInventoryRecord) {
    const label = byLpn.get(item.lpn);
    if (!label) return null;
    const conflict = label.orderNumber !== item.orderNumber || label.sku !== item.sku;
    return { id: label.id, state: conflict ? "blocked" : label.state,
      message: conflict ? "Check reverse label · inventory changed" : label.message,
      processedAt: label.processedAt?.toISOString() ?? null, reportNote: label.reportNote };
  }

  const statusCounts = statusGroups.map((g) => ({ status: g.status || "(Blank)", count: g._count._all }));
  let totalAll = 0;
  let deliveredCount = 0;
  for (const g of statusGroups) {
    totalAll += g._count._all;
    if (g.status.toLowerCase() === "delivered") deliveredCount += g._count._all;
  }

  const recentSyncs: WmsInventorySyncSummary[] = recentSyncRows.map((s) => ({
    id: s.id,
    source: s.source,
    filename: s.filename,
    totalRows: s.totalRows,
    uniqueLpns: s.uniqueLpns,
    insertedCount: s.insertedCount,
    updatedCount: s.updatedCount,
    unchangedCount: s.unchangedCount,
    duplicateCount: s.duplicateCount,
    skippedBlankCount: s.skippedBlankCount,
    durationMs: s.durationMs,
    syncedBy: s.syncedByUser?.displayName ?? null,
    createdAt: s.createdAt.toISOString(),
  }));

  return {
    items: items.map((row) => ({
      lpn: row.lpn,
      status: row.status,
      orderNumber: row.orderNumber,
      trackingNumber: row.trackingNumber,
      vendor: row.vendor,
      receivedDate: row.receivedDate,
      sku: row.sku,
      description: row.description,
      customerName: row.customerName,
      supplement: inventorySupplement(row),
      reverse: reverseStatus(row),
      firstSeenAt: row.firstSeenAt.toISOString(),
      lastSeenAt: row.lastSeenAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    })),
    total,
    page,
    pageSize,
    pageCount,
    totalAll,
    activeCount: totalAll - deliveredCount,
    deliveredCount,
    statusCounts,
    vendors: vendorGroups.map((v) => v.vendor).filter(Boolean),
    latestSync: recentSyncs[0] ?? null,
    recentSyncs,
  };
}

export type LpnPutAwayInventoryRow = {
  lpn: string;
  vendor: string;
  customerName: string;
  orderNumber: string;
  description: string;
  receivedDate: string;
  sku: string;
};

export type LpnPutAwayInventoryData = {
  selectedDate: string;
  todayWarehouseDate: string;
  rows: LpnPutAwayInventoryRow[];
  totalPlacingCount: number;
  availableDates: { date: string; count: number }[];
  latestSync: (WmsInventorySyncSummary & { isFreshToday: boolean }) | null;
};

export async function getLpnPutAwayFromInventory(rawDate?: string): Promise<LpnPutAwayInventoryData> {
  const now = new Date();
  const todayWarehouseDate = warehouseCalendarDay(now);
  const cleaned = (rawDate ?? "").trim();
  const selectedDate = /^\d{4}-\d{2}-\d{2}$/.test(cleaned) ? cleaned : todayWarehouseDate;

  const placingWhere: Prisma.WmsInventoryItemWhereInput = {
    status: { equals: "Placing", mode: "insensitive" },
  };

  const [rows, dateGroups, latestSyncRow] = await Promise.all([
    prisma.wmsInventoryItem.findMany({
      where: {
        ...placingWhere,
        receivedDate: selectedDate,
      },
      orderBy: [{ vendor: "asc" }, { lpn: "asc" }],
      select: {
        lpn: true,
        vendor: true,
        customerName: true,
        orderNumber: true,
        description: true,
        receivedDate: true,
        sku: true,
      },
    }),
    prisma.wmsInventoryItem.groupBy({
      by: ["receivedDate"],
      where: placingWhere,
      _count: { _all: true },
      orderBy: { receivedDate: "desc" },
    }),
    prisma.wmsInventorySync.findFirst({
      orderBy: { createdAt: "desc" },
      include: { syncedByUser: { select: { displayName: true } } },
    }),
  ]);

  let totalPlacingCount = 0;
  const availableDates: { date: string; count: number }[] = [];
  for (const g of dateGroups) {
    totalPlacingCount += g._count._all;
    if (g.receivedDate) {
      availableDates.push({ date: g.receivedDate, count: g._count._all });
    }
  }

  return {
    selectedDate,
    todayWarehouseDate,
    rows,
    totalPlacingCount,
    availableDates,
    latestSync: latestSyncRow
      ? {
          id: latestSyncRow.id,
          source: latestSyncRow.source,
          filename: latestSyncRow.filename,
          totalRows: latestSyncRow.totalRows,
          uniqueLpns: latestSyncRow.uniqueLpns,
          insertedCount: latestSyncRow.insertedCount,
          updatedCount: latestSyncRow.updatedCount,
          unchangedCount: latestSyncRow.unchangedCount,
          duplicateCount: latestSyncRow.duplicateCount,
          skippedBlankCount: latestSyncRow.skippedBlankCount,
          durationMs: latestSyncRow.durationMs,
          syncedBy: latestSyncRow.syncedByUser?.displayName ?? null,
          createdAt: latestSyncRow.createdAt.toISOString(),
          isFreshToday: isSameWarehouseDay(latestSyncRow.createdAt, now),
        }
      : null,
  };
}
