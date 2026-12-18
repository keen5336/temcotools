import * as XLSX from "xlsx";
import { lpnInputDate } from "@/lib/lpn-report";

export class WmsInventoryValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WmsInventoryValidationError";
  }
}

export type WmsInventoryRecord = {
  lpn: string;
  status: string;
  orderNumber: string;
  trackingNumber: string;
  serialNumber?: string;
  vendor: string;
  receivedDate: string;
  sku: string;
  description: string;
  customerName?: string;
};

export type ParsedWmsInventoryReport = {
  items: WmsInventoryRecord[];
  totalRows: number;
  duplicateCount: number;
  skippedBlankCount: number;
};

function normHeader(raw: string): string {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function cleanCell(raw: unknown): string {
  if (raw == null) return "";
  if (raw instanceof Date) return raw.toISOString();
  return String(raw).replace(/\s+/g, " ").trim();
}

function reportSerial(raw: unknown): string {
  const serial = cleanCell(raw);
  // WMS exports these placeholders on hundreds of unrelated units.
  return /^(?:NON?SERIAL|NA|NONE|NULL)$/i.test(serial.replace(/[\s/-]/g, "")) ? "" : serial;
}

const COLUMN_ALIASES = {
  lpn: ["lpn"],
  serialNumber: ["serialnumber", "serialno", "serial", "sn"],
  status: ["status"],
  orderNumber: ["ordernumber", "orderno", "order"],
  trackingNumber: ["trackingnumber", "trackingno", "tracking"],
  vendor: ["vendor"],
  receivedDate: ["receiveddate", "recvdate", "received"],
  sku: ["sku", "partnumber", "partno"],
  description: ["description", "partdescription", "desc"],
  customerName: ["deliverto", "customername", "customer", "consignee"],
} as const;

function resolveColumns(sampleRow: Record<string, unknown>) {
  const byNorm = new Map<string, string>();
  for (const key of Object.keys(sampleRow)) {
    const n = normHeader(key);
    if (n && !byNorm.has(n)) byNorm.set(n, key);
  }
  const pick = (aliases: readonly string[]): string | null => {
    for (const alias of aliases) {
      const found = byNorm.get(alias);
      if (found) return found;
    }
    return null;
  };
  const cols = {
    lpn: pick(COLUMN_ALIASES.lpn),
    serialNumber: pick(COLUMN_ALIASES.serialNumber),
    status: pick(COLUMN_ALIASES.status),
    orderNumber: pick(COLUMN_ALIASES.orderNumber),
    trackingNumber: pick(COLUMN_ALIASES.trackingNumber),
    vendor: pick(COLUMN_ALIASES.vendor),
    receivedDate: pick(COLUMN_ALIASES.receivedDate),
    sku: pick(COLUMN_ALIASES.sku),
    description: pick(COLUMN_ALIASES.description),
    customerName: pick(COLUMN_ALIASES.customerName),
  };
  if (!cols.lpn || !cols.status) {
    throw new WmsInventoryValidationError(
      `LPN report is missing required columns (found: ${Object.keys(sampleRow).slice(0, 12).join(", ") || "none"}).`,
    );
  }
  return cols;
}

export function parseWmsInventoryRows(rows: Record<string, unknown>[]): ParsedWmsInventoryReport {
  if (!rows.length) {
    throw new WmsInventoryValidationError("The WMS LPN report contains no rows.");
  }
  const cols = resolveColumns(rows[0]);
  const byLpn = new Map<string, WmsInventoryRecord>();
  let duplicateCount = 0;
  let skippedBlankCount = 0;

  for (const row of rows) {
    const lpn = cleanCell(row[cols.lpn!]).toUpperCase();
    if (!lpn) {
      skippedBlankCount++;
      continue;
    }
    const next: WmsInventoryRecord = {
      lpn,
      serialNumber: cols.serialNumber ? reportSerial(row[cols.serialNumber]) : "",
      status: cleanCell(row[cols.status!]),
      orderNumber: cols.orderNumber ? cleanCell(row[cols.orderNumber]) : "",
      trackingNumber: cols.trackingNumber ? cleanCell(row[cols.trackingNumber]) : "",
      vendor: cols.vendor ? cleanCell(row[cols.vendor]) : "",
      receivedDate: cols.receivedDate ? lpnInputDate(row[cols.receivedDate]) : "",
      sku: cols.sku ? cleanCell(row[cols.sku]) : "",
      description: cols.description ? cleanCell(row[cols.description]) : "",
      customerName: cols.customerName ? cleanCell(row[cols.customerName]) : "",
    };

    const existing = byLpn.get(lpn);
    if (existing) {
      duplicateCount++;
      // Merge duplicate rows for the same LPN (e.g. WMS occasionally emits one row with
      // blank Received Date and one with the date populated), preferring non-empty values.
      byLpn.set(lpn, {
        lpn,
        serialNumber: next.serialNumber || existing.serialNumber || "",
        status: next.status || existing.status,
        orderNumber: next.orderNumber || existing.orderNumber,
        trackingNumber: next.trackingNumber || existing.trackingNumber,
        vendor: next.vendor || existing.vendor,
        receivedDate: next.receivedDate || existing.receivedDate,
        sku: next.sku || existing.sku,
        description: next.description || existing.description,
        customerName: next.customerName || existing.customerName || "",
      });
    } else {
      byLpn.set(lpn, next);
    }
  }

  if (byLpn.size === 0) {
    throw new WmsInventoryValidationError("The WMS LPN report contained no valid LPNs.");
  }

  return {
    items: [...byLpn.values()],
    totalRows: rows.length,
    duplicateCount,
    skippedBlankCount,
  };
}

export function parseWmsInventoryWorkbook(buffer: Buffer | ArrayBuffer | Uint8Array): ParsedWmsInventoryReport {
  const bytes = buffer instanceof Buffer ? buffer : Buffer.from(buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : buffer);
  if (!bytes.length) {
    throw new WmsInventoryValidationError("The WMS LPN report file is empty.");
  }
  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(bytes, { type: "buffer" });
  } catch {
    throw new WmsInventoryValidationError("Unable to read the WMS LPN report spreadsheet (.xlsx).");
  }
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) {
    throw new WmsInventoryValidationError("The WMS LPN report spreadsheet has no worksheets.");
  }
  const sheet = workbook.Sheets[sheetName];
  // Keep leading zeros on numeric serial cells with an Excel format mask.
  const range = XLSX.utils.decode_range(sheet["!ref"] || "A1");
  for (let c = range.s.c; c <= range.e.c; c++) {
    const header = sheet[XLSX.utils.encode_cell({ r: range.s.r, c })];
    if (!COLUMN_ALIASES.serialNumber.some(name => name === normHeader(header?.v))) continue;
    for (let r = range.s.r + 1; r <= range.e.r; r++) {
      const cell = sheet[XLSX.utils.encode_cell({ r, c })];
      if (cell?.t === "n" && /^0[0-9]+$/.test(cell.w)) {
        cell.t = "s";
        cell.v = cell.w;
      }
    }
  }
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: "" });
  return parseWmsInventoryRows(rows);
}

export function inventoryRecordsEqual(a: WmsInventoryRecord, b: WmsInventoryRecord): boolean {
  return (
    (a.serialNumber ?? "") === (b.serialNumber ?? "") &&
    a.status === b.status &&
    a.orderNumber === b.orderNumber &&
    a.trackingNumber === b.trackingNumber &&
    a.vendor === b.vendor &&
    a.receivedDate === b.receivedDate &&
    a.sku === b.sku &&
    a.description === b.description &&
    (a.customerName ?? "") === (b.customerName ?? "")
  );
}
