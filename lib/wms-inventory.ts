import { captureReceiving } from "./daily-receiving";
import { normalized, serialSearchKeys, shippingIdentifier } from "./scan-match";
import { isDeepStrictEqual } from "node:util";
import { pullInventory, type AsnUnit, type ReceivingSnapshot } from "./wms-receiving";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/warehouse";
import type { RelayOwner } from "@/lib/api-relay/control";
import { RelayError } from "@/lib/api-relay/model";
import { getRelayStatus, requestViaRelay } from "@/lib/api-relay/service";
import { parseLookup } from "./dmp-core";
import { PutAwayDateError, putAwayDispatch, putAwayList, type StagingLine } from "./lpn-put-away";
import { warehouseDayRange } from "./warehouse-days";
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

type AsnSummary = {
  shipments: number; lpns: number; received: number; overlapping: number;
  withSerial: number; moving: number; reportLpns: number;
};

// Keep the admin receiving snapshot out of the inventory API.
function inventorySummary(value: Prisma.JsonValue): AsnSummary | null {
  if (!value) return null;
  const { shipments, lpns, received, overlapping, withSerial, moving, reportLpns } = value as AsnSummary;
  return { shipments, lpns, received, overlapping, withSerial, moving, reportLpns };
}

export type WmsInventorySyncSummary = {
  asnSummary?: AsnSummary | null;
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
    ignoredSerialSuffix?: string;
    asn: AsnUnit | null;
    asnOnly: boolean; asnOpen: boolean; asnLastSeenAt: string | null;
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
  receiving?: ReceivingSnapshot;
}): Promise<WmsInventorySyncSummary> {
  const started = options.reportStartedAt?.getTime() ?? Date.now();
  const parsed = parseWmsInventoryWorkbook(options.buffer);
  const receiving = options.receiving;
  const report = new Map(parsed.items.map(r => [r.lpn, r]));
  const inbound = new Map(receiving?.items.map(r => [r.lpn, r]));
  const summary = receiving && {
    shipments: receiving.shipments, lpns: inbound.size, moving: receiving.moving,
    received: receiving.items.filter(r => r.received).length,
    overlapping: receiving.items.filter(r => report.has(r.lpn)).length,
    withSerial: receiving.items.filter(r => r.serialNumber).length,
    reportLpns: report.size,
  };

  // The workbook, receiving evidence, label checks and freshness marker
  // commit together. Never hold a database connection while waiting on WMS.
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(8110120)`;
    if (options.reportStartedAt && await tx.wmsInventorySync.findFirst({
      where: { createdAt: { gt: options.reportStartedAt } }, select: { id: true },
    })) throw new RelayError("Another inventory sync completed during this pull. Refresh inventory.", 409);
    const now = new Date();
    const existingRows = await tx.wmsInventoryItem.findMany({
      select: {
        lpn: true, serialNumber: true, reportPending: true, status: true, orderNumber: true, trackingNumber: true,
        vendor: true, receivedDate: true, sku: true, description: true, customerName: true,
        asn: true, asnOnly: true, asnOpen: true,
      },
    });
    const existing = new Map(existingRows.map(r => [r.lpn, r]));
    const lpns = new Set([...report.keys(), ...inbound.keys()]);
    let insertedCount = 0, updatedCount = 0;
    const changes = [];
    const seenAgain: string[] = [];
    for (const lpn of lpns) {
      const prev = existing.get(lpn);
      const row = report.get(lpn);
      const asn = inbound.get(lpn);
      if (row && !row.serialNumber && prev?.serialNumber &&
          row.orderNumber === prev.orderNumber && row.sku === prev.sku) {
        row.serialNumber = prev.serialNumber;
      }
      // Keep order inquiry supplements and report values independent from ASN
      // metadata. A receipt scan alone never confirms a report row.
      const asnOnly = !row && (!prev || prev.asnOnly);
      const item = row ?? (!asnOnly && prev ? prev : {
        lpn, status: asn!.received ? "ASN received" : "Inbound",
        orderNumber: asn!.orderNumber || "", trackingNumber: asn!.trackingNumber || "",
        vendor: asn!.shipper || "", sku: asn!.sku || "", description: asn!.description || "",
        serialNumber: "", receivedDate: asn!.received ? asn!.scanDate || "" : "", customerName: "",
      });
      const changed = !prev || (row && prev.reportPending) || !inventoryRecordsEqual(prev, item) ||
        (asn && (!prev.asnOpen || !isDeepStrictEqual(prev.asn, asn)));
      if (!prev) insertedCount++;
      else if (changed) updatedCount++;
      if (asn && !changed) seenAgain.push(lpn);
      if (changed) changes.push({ item, asn, asnOnly, reportPending: !row && (prev?.reportPending ?? true) });
    }

    for (let i = 0; i < changes.length; i += UPDATE_CHUNK) {
      const values = changes.slice(i, i + UPDATE_CHUNK).map(({ item, asn, asnOnly, reportPending }) =>
        Prisma.sql`(${item.lpn}, ${item.status}, ${item.orderNumber}, ${item.trackingNumber}, ${item.vendor},
          ${item.receivedDate}, ${item.sku}, ${item.description}, ${item.customerName ?? ""}, ${item.serialNumber ?? ""}, ${now}, ${now}, ${now},
          ${reportPending}, ${asnOnly}, ${asn ? JSON.stringify(asn) : null}::jsonb, ${!!asn}, ${asn ? now : null}::timestamp)`);
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO "WmsInventoryItem" AS old
          ("lpn", "status", "orderNumber", "trackingNumber", "vendor", "receivedDate", "sku", "description",
           "customerName", "serialNumber", "firstSeenAt", "lastSeenAt", "updatedAt", "reportPending", "asnOnly", "asn", "asnOpen", "asnLastSeenAt")
        VALUES ${Prisma.join(values)}
        ON CONFLICT ("lpn") DO UPDATE SET
          "reportPending" = EXCLUDED."reportPending",
          "asnOnly" = EXCLUDED."asnOnly",
          "asn" = COALESCE(EXCLUDED."asn", old."asn"),
          "asnOpen" = EXCLUDED."asnOpen" OR old."asnOpen",
          "asnLastSeenAt" = COALESCE(EXCLUDED."asnLastSeenAt", old."asnLastSeenAt"),
          "status" = EXCLUDED."status", "orderNumber" = EXCLUDED."orderNumber",
          "trackingNumber" = EXCLUDED."trackingNumber", "vendor" = EXCLUDED."vendor",
          "receivedDate" = EXCLUDED."receivedDate", "sku" = EXCLUDED."sku",
          "description" = EXCLUDED."description", "customerName" = EXCLUDED."customerName",
          "serialNumber" = EXCLUDED."serialNumber",
          "lastSeenAt" = EXCLUDED."lastSeenAt",
          "updatedAt" = EXCLUDED."updatedAt"
        WHERE NOT EXCLUDED."asnOnly" OR old."asnOnly"
      `);
    }
    if (seenAgain.length) await tx.$executeRaw`
      UPDATE "WmsInventoryItem" SET "asnLastSeenAt" = ${now}, "lastSeenAt" = ${now}
      WHERE "lpn" IN (${Prisma.join(seenAgain)})`;
    // Closing an ASN never implies delivery, cancellation or receipt. Historical
    // ASN-only labels remain searchable without becoming available stock.
    if (receiving) await tx.wmsInventoryItem.updateMany({
      where: { asnOpen: true, asnLastSeenAt: { lt: now } }, data: { asnOpen: false },
    });
    // The LPN rows change on later pulls. Keep the day's receiving evidence
    // with the combined sync so history never borrows another day's receipts.
    const evidence = summary ? await captureReceiving(tx, warehouseCalendarDay(now)) : null;
    const durationMs = Date.now() - started;
    const sync = await tx.wmsInventorySync.create({
      data: {
        source: options.source,
        filename: options.filename.slice(0, 255),
        totalRows: parsed.totalRows,
        uniqueLpns: lpns.size, createdAt: now, asnSummary: summary && { ...summary, inbound: evidence },
        insertedCount, updatedCount, unchangedCount: lpns.size - insertedCount - updatedCount,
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
      const pending = await tx.wmsReverseLabel.findMany({
        where: { processedAt: { lt: options.reportStartedAt }, reportSyncId: null },
        select: { id: true, lpn: true, priorStatus: true, orderNumber: true, sku: true },
      });
      if (pending.length) {
        const byLpn = new Map(parsed.items.map(r => [r.lpn, r]));
        for (const record of pending) {
          const current = byLpn.get(record.lpn);
          const reportNote = !current ? "Check WMS · absent from report"
            : current.orderNumber !== record.orderNumber || current.sku !== record.sku ? "Check WMS · identity changed"
            : current.status === record.priorStatus ? "Check WMS · status unchanged"
            : "Report changed · " + record.priorStatus + " → " + current.status;
          await tx.wmsReverseLabel.updateMany({ where: { id: record.id, reportSyncId: null },
            data: { reportNote, reportSyncId: sync.id } });
        }
      }
    }

    return {
      asnSummary: summary, id: sync.id,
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
  }, { timeout: 60000 });
}

export async function syncWmsInventoryViaRelay(options: {
  owner: RelayOwner;
  connectionId?: string;
  reportUid?: string;
  filterSysId?: string;
}) {
  if (process.env.TEMCO_DEV_MODE === "copy" && (options.reportUid || options.filterSysId))
    throw new RelayError("Copy mode only supports the standard Shakopee inventory sync.", 403);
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
  const report = () => requestViaRelay(options.owner, selected.id, "custom_report_lpn", input);
  const full = !options.reportUid && !options.filterSysId;
  const { workbook, receiving } = full
    ? await pullInventory(report, (op, args) => requestViaRelay(options.owner, selected.id, op, args))
    : { workbook: await report(), receiving: undefined };
  const response = workbook as {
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
    reportStartedAt: full ? reportStartedAt : undefined, receiving,
  });
}

// Probe the two expression indexes in one round trip. Keep all units at
// the longest complete serial, even if a filter will hide one of them.
export async function inventorySerialRows(keys: string[]) {
  if (!keys.length) return [];
  return prisma.$queryRaw<{ lpn: string; key: string }[]>`
    SELECT "lpn", upper(regexp_replace("serialNumber", '[[:space:]-]', '', 'g')) AS key
    FROM "WmsInventoryItem"
    WHERE "serialNumber" <> '' AND upper(regexp_replace("serialNumber", '[[:space:]-]', '', 'g')) IN (${Prisma.join(keys)})
    UNION ALL
    SELECT "lpn", upper(regexp_replace("asn"->>'serialNumber', '[[:space:]-]', '', 'g')) AS key
    FROM "WmsInventoryItem"
    WHERE "asn" IS NOT NULL AND upper(regexp_replace("asn"->>'serialNumber', '[[:space:]-]', '', 'g')) IN (${Prisma.join(keys)})`;
}

async function inventorySerialMatch(search: string) {
  const keys = serialSearchKeys(search);
  if (!keys.length || keys[0].length < 6) return null;
  const matches = await inventorySerialRows(keys);
  const best = keys.find(k => matches.some(m => m.key === k));
  if (!best) return null;
  return {
    lpns: [...new Set(matches.filter(m => m.key === best).map(m => m.lpn))],
    suffix: keys[0].slice(best.length),
  };
}

export async function queryWmsInventory(params: {
  exactLpn?: string;
  search?: string;
  status?: string;
  vendor?: string;
  hideDelivered?: boolean;
  pendingOnly?: boolean;
  asnFilter?: string;
  page?: number;
  pageSize?: number;
}): Promise<WmsInventoryBoard> {
  const pageSize = Math.min(200, Math.max(10, params.pageSize ?? 100));
  const requestedPage = Math.max(1, params.page ?? 1);
  const search = (params.search ?? "").trim();
  const statusFilter = (params.status ?? "").trim();
  const vendorFilter = (params.vendor ?? "").trim();
  const hideDelivered = params.hideDelivered ?? true;

  const current = { OR: [{ asnOnly: false }, { asnOpen: true }] };
  const where: Prisma.WmsInventoryItemWhereInput = { AND: current };
  if (params.asnFilter === "open") where.asnOpen = true;
  if (params.asnFilter === "pending" || params.asnFilter === "received") {
    where.asnOpen = true;
    where.asn = { path: ["received"], equals: params.asnFilter === "received" };
  }
  if (params.asnFilter === "history") {
    delete where.AND;
    where.asnOpen = false;
    where.asnLastSeenAt = { not: null };
  }
  if (params.pendingOnly) where.reportPending = true;
  if (statusFilter && statusFilter !== "ALL") {
    where.status = statusFilter;
  } else if (hideDelivered) {
    where.NOT = { status: { equals: "Delivered", mode: "insensitive" } };
  }
  if (vendorFilter && vendorFilter !== "ALL") {
    where.vendor = vendorFilter;
  }
  let ignoredSerialSuffix: string | undefined;
  const key = normalized(search);
  const identifier = shippingIdentifier(key);
  if (params.exactLpn) {
    where.lpn = params.exactLpn;
  } else if (identifier === "LPN") {
    where.lpn = key.startsWith("00") ? [key.slice(0, 2), key.slice(2, 6), key.slice(6)].join("-") : key;
  } else if (search) {
    // MSN is a manifest identifier. Match whole order/SKU pairs, never
    // assign a shared stop number to an arbitrary physical unit.
    const [serial, lines] = await Promise.all([
      inventorySerialMatch(search),
      search.length >= 4 ? prisma.routeManifestItem.findMany({
        where: { msnNumber: { equals: identifier === "MSN" ? key : search, mode: "insensitive" }, isServiceOrAccessory: false },
        select: { customerOrderNumber: true, sku: true, description: true }, distinct: ["customerOrderNumber", "sku", "description"], take: 100,
      }) : [],
    ]);
    const manifestMatches = lines.filter(l => l.customerOrderNumber && l.sku).map(l => ({
      orderNumber: { equals: l.customerOrderNumber, mode: "insensitive" as const },
      sku: { in: [l.sku, l.description.trim().split(/\s+/)[0]].filter(Boolean), mode: "insensitive" as const },
    }));
    where.OR = [
      ...manifestMatches,
      ...["serialNumber", "sscc", "billOfLading", "equipment", "carrier", "shipper", "shipperName"].map(key => ({
        asn: { path: [key], string_contains: search, mode: "insensitive" as const },
      })),
      { serialNumber: { contains: search, mode: "insensitive" } },
      { lpn: { contains: search, mode: "insensitive" } },
      { orderNumber: { contains: search, mode: "insensitive" } },
      { trackingNumber: { contains: search, mode: "insensitive" } },
      { sku: { contains: search, mode: "insensitive" } },
      { vendor: { contains: search, mode: "insensitive" } },
      { description: { contains: search, mode: "insensitive" } },
      { customerName: { contains: search, mode: "insensitive" } },
    ];
    if (identifier === "MSN") {
      where.OR = [...manifestMatches, { trackingNumber: { equals: key, mode: "insensitive" } }];
    } else if (serial) {
      // An exact order, model or tracking number takes priority over
      // removing a suffix. Preserve ordinary text search in that case.
      const other = serial.suffix && (lines.length || await prisma.wmsInventoryItem.findFirst({
        where: { OR: ["lpn", "orderNumber", "sku", "trackingNumber"].map(field => ({
          [field]: { equals: search, mode: "insensitive" },
        })) }, select: { lpn: true },
      }));
      if (!other) {
        delete where.OR;
        where.lpn = { in: serial.lpns };
        ignoredSerialSuffix = serial.suffix || undefined;
      }
    }
  }

  const [total, statusGroups, vendorGroups, recentSyncRows] = await Promise.all([
    prisma.wmsInventoryItem.count({ where }),
    prisma.wmsInventoryItem.groupBy({ where: current, by: ["status"], _count: { _all: true }, orderBy: { _count: { lpn: "desc" } } }),
    prisma.wmsInventoryItem.groupBy({ where: current, by: ["vendor"], orderBy: { vendor: "asc" } }),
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
    asnSummary: inventorySummary(s.asnSummary),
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
      serialNumber: row.serialNumber, ignoredSerialSuffix,
      status: row.status,
      orderNumber: row.orderNumber,
      trackingNumber: row.trackingNumber,
      vendor: row.vendor,
      receivedDate: row.receivedDate,
      sku: row.sku,
      description: row.description,
      customerName: row.customerName,
      asn: row.asn as AsnUnit | null, asnOnly: row.asnOnly, asnOpen: row.asnOpen,
      asnLastSeenAt: row.asnLastSeenAt?.toISOString() ?? null,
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
  status: string;
  lpn: string;
  vendor: string;
  customerName: string;
  orderNumber: string;
  description: string;
  receivedDate: string;
  sku: string;
};

export type LpnPutAwayInventoryData = ReturnType<typeof putAwayList<LpnPutAwayInventoryRow>> & ReturnType<typeof putAwayDispatch> & {
  selectedDate: string;
  todayWarehouseDate: string;
  manifest: { revision: number; items: StagingLine[] } | null;
  availableDates: { date: string; count: number }[];
  latestSync: (WmsInventorySyncSummary & { isFreshToday: boolean }) | null;
};

export async function getLpnPutAwayFromInventory(rawDate?: string, override?: string): Promise<LpnPutAwayInventoryData> {
  const now = new Date();
  const todayWarehouseDate = warehouseCalendarDay(now);
  const selectedDate = rawDate ? parseLookup("date", rawDate)?.query : todayWarehouseDate;
  if (!selectedDate) throw new PutAwayDateError("Choose a valid receipt date.");
  const audit = override ? null : await prisma.propertyAudit.findFirst({
    where: { mode: "walk", startedAt: warehouseDayRange(selectedDate), dispatchDate: { gte: selectedDate } },
    orderBy: { startedAt: "desc" },
    select: { dispatchDate: true },
  });
  const dispatch = putAwayDispatch(selectedDate, audit?.dispatchDate, override);

  // Read every receipt for the counts, then classify before returning the work list.
  // Open ASNs and pending Order Inquiry supplements are not report receipts.
  const receiptWhere = { asnOnly: false, reportPending: false, receivedDate: { not: "" } };
  const [rows, dateGroups, latestSyncRow, manifest] = await Promise.all([
    prisma.wmsInventoryItem.findMany({
      where: {
        ...receiptWhere,
        receivedDate: selectedDate,
      },
      orderBy: [{ vendor: "asc" }, { lpn: "asc" }],
      select: {
        lpn: true,
        status: true,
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
      where: receiptWhere,
      _count: { _all: true },
      orderBy: { receivedDate: "desc" },
    }),
    prisma.wmsInventorySync.findFirst({
      orderBy: { createdAt: "desc" },
      include: { syncedByUser: { select: { displayName: true } } },
    }),
    prisma.routeManifestSnapshot.findFirst({
      where: { manifestDate: dispatch.dispatchDate },
      orderBy: { revision: "desc" },
      select: { revision: true, items: {
        where: { isServiceOrAccessory: false }, orderBy: { rowIndex: "asc" },
        select: { lpn: true, customerOrderNumber: true, sku: true, description: true, qty: true,
          routeCode: true, isServiceOrAccessory: true },
      } },
    }),
  ]);

  const availableDates: { date: string; count: number }[] = [];
  for (const g of dateGroups) {
    if (g.receivedDate) {
      availableDates.push({ date: g.receivedDate, count: g._count._all });
    }
  }

  return {
    selectedDate,
    todayWarehouseDate,
    ...putAwayList(rows, manifest?.items ?? []),
    ...dispatch,
    manifest,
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
