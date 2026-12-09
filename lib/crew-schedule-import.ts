import * as XLSX from "xlsx";
import JSZip from "jszip";
import { DOMParser } from "@xmldom/xmldom";
import {
  CrewScheduleValidationError,
  DEFAULT_CREW_SCHEDULE_CODES,
} from "@/lib/crew-schedule-core";

const MONTH_NAME_TO_NUMBER: Record<string, number> = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
};

const KNOWN_CODE_SET = new Set(DEFAULT_CREW_SCHEDULE_CODES.map((c) => c.code));

export type ParsedCrewScheduleRow = {
  tempKey: string;
  kind: "employee" | "divider";
  name: string;
  accentColor: string | null;
  sortOrder: number;
  isArchived: boolean;
  entryCount: number;
};

export type ParsedCrewScheduleEntry = {
  employeeKey: string;
  workDate: string;
  code: string;
};

export type ParsedCrewScheduleWorkbook = {
  year: number;
  monthsFound: string[];
  latestPopulatedMonth: string | null;
  rows: ParsedCrewScheduleRow[];
  entries: ParsedCrewScheduleEntry[];
  codeCounts: Record<string, number>;
  skippedNumericCount: number;
  unknownCodes: string[];
};

function normalizeEmployeeKey(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").toLowerCase();
}

function cleanDisplayName(raw: string): string {
  const collapsed = raw.trim().replace(/\s+/g, " ");
  if (/^[a-z][A-Z]/.test(collapsed)) {
    return collapsed
      .split(" ")
      .map((part) => (part.toUpperCase() === "IC" ? "IC" : part.charAt(0).toUpperCase() + part.slice(1).toLowerCase()))
      .join(" ");
  }
  if (/^[A-Z][A-Z][a-z]/.test(collapsed)) {
    return collapsed
      .split(" ")
      .map((part) => {
        if (part.toUpperCase() === "IC") return "IC";
        if (/^[A-Z]{2}[a-z]/.test(part)) return part.charAt(0) + part.slice(1).toLowerCase();
        return part;
      })
      .join(" ");
  }
  return collapsed;
}

function cellTextFromSheet(ws: XLSX.WorkSheet, rowIdx0: number, colIdx0: number): string {
  const addr = XLSX.utils.encode_cell({ r: rowIdx0, c: colIdx0 });
  const cell = ws[addr];
  if (!cell || cell.v === null || cell.v === undefined) return "";
  return String(cell.v).trim();
}

function isNumericText(value: string): boolean {
  return /^-?\d+(\.\d+)?$/.test(value.trim());
}

function mapFillToAccentColor(
  rgb: string | null,
  theme: number | null,
): string | null {
  if (rgb && rgb.length >= 6) {
    const hex = `#${rgb.slice(-6).toUpperCase()}`;
    if (hex === "#FFFFFF" || hex === "#000000") return null;
    if (hex === "#00B0F0") return "#00B0F0";
    if (hex === "#FFFF00") return "#EAB308";
    if (hex === "#FFC000") return "#F59E0B";
    return hex;
  }
  if (theme !== null) {
    // Theme 0/1 = white/black; Theme 5 = light alternating Excel table stripe
    if (theme === 0 || theme === 1 || theme === 5) return null;
    if (theme === 4) return "#10B981";
    if (theme === 7) return "#D97706";
    if (theme === 6) return "#38BDF8";
    if (theme === 8) return "#8B5CF6";
    if (theme === 9) return "#F43F5E";
  }
  return null;
}

/**
 * Reads cell fill accent colors directly from the .xlsx zip XML (styles.xml + worksheet XML)
 * without relying on ExcelJS's strict table parser, which fails on edited Excel tables.
 * Returns Map<sheetNameLower, Map<cellRef (e.g. "B39"), hexColor>>.
 */
async function extractCellAccentColorsFromXlsx(
  buffer: Buffer,
): Promise<Map<string, Map<string, string>>> {
  const result = new Map<string, Map<string, string>>();
  try {
    const zip = await JSZip.loadAsync(buffer);
    const stylesXml = await zip.file("xl/styles.xml")?.async("string");
    const workbookXml = await zip.file("xl/workbook.xml")?.async("string");
    const relsXml = await zip.file("xl/_rels/workbook.xml.rels")?.async("string");
    if (!stylesXml || !workbookXml || !relsXml) return result;

    const parser = new DOMParser();
    const stylesDoc = parser.parseFromString(stylesXml, "text/xml");

    // Parse fills
    const fills: (string | null)[] = [];
    const fillNodes = stylesDoc.getElementsByTagName("fill");
    for (let i = 0; i < fillNodes.length; i++) {
      const pf = fillNodes[i].getElementsByTagName("patternFill")[0];
      if (!pf || pf.getAttribute("patternType") === "none") {
        fills.push(null);
        continue;
      }
      const fg = pf.getElementsByTagName("fgColor")[0];
      if (!fg) {
        fills.push(null);
        continue;
      }
      const rgb = fg.getAttribute("rgb");
      const themeAttr = fg.getAttribute("theme");
      const theme = themeAttr !== null && themeAttr !== "" ? Number(themeAttr) : null;
      fills.push(mapFillToAccentColor(rgb, Number.isFinite(theme) ? theme : null));
    }

    // Parse cellXfs -> fillId
    const xfFillAccent: (string | null)[] = [];
    const cellXfsNode = stylesDoc.getElementsByTagName("cellXfs")[0];
    if (cellXfsNode) {
      const xfNodes = cellXfsNode.getElementsByTagName("xf");
      for (let i = 0; i < xfNodes.length; i++) {
        const fillId = Number(xfNodes[i].getAttribute("fillId") ?? "0");
        xfFillAccent.push(fills[fillId] ?? null);
      }
    }

    // Map relId -> sheet target
    const relsDoc = parser.parseFromString(relsXml, "text/xml");
    const relMap = new Map<string, string>();
    const relNodes = relsDoc.getElementsByTagName("Relationship");
    for (let i = 0; i < relNodes.length; i++) {
      const id = relNodes[i].getAttribute("Id");
      const target = relNodes[i].getAttribute("Target");
      if (id && target) relMap.set(id, target);
    }

    const wbDoc = parser.parseFromString(workbookXml, "text/xml");
    const sheetNodes = wbDoc.getElementsByTagName("sheet");
    for (let i = 0; i < sheetNodes.length; i++) {
      const name = sheetNodes[i].getAttribute("name")?.trim();
      const rid =
        sheetNodes[i].getAttribute("r:id") ??
        sheetNodes[i].getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id");
      if (!name || !rid) continue;
      const target = relMap.get(rid);
      if (!target) continue;

      const normalizedPath = target.startsWith("/")
        ? target.slice(1)
        : target.startsWith("xl/")
          ? target
          : `xl/${target}`;
      const sheetXml = await zip.file(normalizedPath)?.async("string");
      if (!sheetXml) continue;

      const cellMap = new Map<string, string>();
      const sheetDoc = parser.parseFromString(sheetXml, "text/xml");
      const cellNodes = sheetDoc.getElementsByTagName("c");
      for (let j = 0; j < cellNodes.length; j++) {
        const ref = cellNodes[j].getAttribute("r");
        const styleAttr = cellNodes[j].getAttribute("s");
        if (!ref || !styleAttr) continue;
        // We only need name column cells (A..E)
        if (!/^[A-E]\d+$/.test(ref)) continue;
        const accent = xfFillAccent[Number(styleAttr)] ?? null;
        if (accent) cellMap.set(ref, accent);
      }
      result.set(name.toLowerCase(), cellMap);
    }
  } catch {
    // Non-fatal: accents are optional enhancements
  }
  return result;
}

function detectWorkbookYear(wb: XLSX.WorkBook): number {
  const janName =
    wb.SheetNames.find((n) => n.trim().toLowerCase() === "january") ?? wb.SheetNames[0];
  if (janName) {
    const ws = wb.Sheets[janName];
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 40; c++) {
        const text = cellTextFromSheet(ws, r, c);
        if (/^20\d{2}$/.test(text)) {
          return Number(text);
        }
      }
    }
  }
  return new Date().getUTCFullYear();
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export async function parseCrewScheduleWorkbook(
  buffer: ArrayBuffer | Uint8Array | Buffer,
  options?: { archiveInactiveFromLatestMonth?: boolean },
): Promise<ParsedCrewScheduleWorkbook> {
  const archiveInactive = options?.archiveInactiveFromLatestMonth ?? true;
  const nodeBuf = Buffer.isBuffer(buffer)
    ? buffer
    : buffer instanceof Uint8Array
      ? Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength)
      : Buffer.from(new Uint8Array(buffer));

  const wb = XLSX.read(nodeBuf, { type: "buffer", cellFormula: true });
  const accentMapBySheet = await extractCellAccentColorsFromXlsx(nodeBuf);

  const monthSheets: { ws: XLSX.WorkSheet; month: number; name: string }[] = [];
  for (const sheetName of wb.SheetNames) {
    const m = MONTH_NAME_TO_NUMBER[sheetName.trim().toLowerCase()];
    if (m && wb.Sheets[sheetName]) {
      monthSheets.push({ ws: wb.Sheets[sheetName], month: m, name: sheetName.trim() });
    }
  }

  if (monthSheets.length === 0) {
    throw new CrewScheduleValidationError(
      "No monthly sheets (January–December) were found in this workbook.",
    );
  }

  monthSheets.sort((a, b) => a.month - b.month);
  const year = detectWorkbookYear(wb);

  const entryMap = new Map<string, ParsedCrewScheduleEntry>();
  const employeeDisplayNames = new Map<string, string>();
  const employeeAccentColors = new Map<string, string | null>();
  const employeeEntryCounts = new Map<string, number>();
  const codeCounts: Record<string, number> = {};
  const unknownCodeSet = new Set<string>();
  let skippedNumericCount = 0;

  type MonthRosterRow =
    | { kind: "employee"; key: string; name: string; accentColor: string | null }
    | { kind: "blank" };

  const rosterByMonth = new Map<number, MonthRosterRow[]>();
  const entryCountByMonth = new Map<number, number>();
  const monthsFound: string[] = [];

  for (const { ws, month, name: monthName } of monthSheets) {
    const ref = ws["!ref"];
    if (!ref) continue;
    const range = XLSX.utils.decode_range(ref);
    const sheetAccents = accentMapBySheet.get(monthName.toLowerCase());

    // Locate header row containing "Employee name"
    let headerRow0 = -1;
    let nameCol0 = 1;
    for (let r = range.s.r; r <= Math.min(range.e.r, 12); r++) {
      for (let c = range.s.c; c <= Math.min(range.e.c, 5); c++) {
        const text = cellTextFromSheet(ws, r, c).toLowerCase();
        if (text.includes("employee name")) {
          headerRow0 = r;
          nameCol0 = c;
          break;
        }
      }
      if (headerRow0 !== -1) break;
    }
    if (headerRow0 === -1) continue;

    const maxDay = daysInMonth(year, month);
    const dayColToIso = new Map<number, string>();
    for (let c = nameCol0 + 1; c <= Math.min(range.e.c, 42); c++) {
      const text = cellTextFromSheet(ws, headerRow0, c);
      if (!/^\d{1,2}$/.test(text)) continue;
      const dayNum = Number(text);
      if (dayNum >= 1 && dayNum <= maxDay) {
        const iso = `${year}-${String(month).padStart(2, "0")}-${String(dayNum).padStart(2, "0")}`;
        dayColToIso.set(c, iso);
      }
    }

    if (dayColToIso.size === 0) continue;
    monthsFound.push(monthName);

    const monthRoster: MonthRosterRow[] = [];
    let monthEntries = 0;

    for (let r = headerRow0 + 1; r <= range.e.r; r++) {
      const rawName = cellTextFromSheet(ws, r, nameCol0);

      if (rawName.toLowerCase().includes("total")) break;
      const firstDayAddr = XLSX.utils.encode_cell({ r, c: nameCol0 + 1 });
      const firstDayCell = ws[firstDayAddr];
      if (
        !rawName &&
        firstDayCell?.f &&
        String(firstDayCell.f).toUpperCase().includes("SUBTOTAL")
      ) {
        break;
      }

      if (!rawName) {
        monthRoster.push({ kind: "blank" });
        continue;
      }

      const empKey = normalizeEmployeeKey(rawName);
      const displayName = cleanDisplayName(rawName);
      const nameAddr = XLSX.utils.encode_cell({ r, c: nameCol0 });
      const accentColor = sheetAccents?.get(nameAddr) ?? null;

      employeeDisplayNames.set(empKey, displayName);
      if (accentColor !== null || !employeeAccentColors.has(empKey)) {
        employeeAccentColors.set(empKey, accentColor);
      }
      monthRoster.push({ kind: "employee", key: empKey, name: displayName, accentColor });

      for (const [col0, workDate] of dayColToIso.entries()) {
        const val = cellTextFromSheet(ws, r, col0);
        if (!val) continue;
        if (isNumericText(val)) {
          skippedNumericCount += 1;
          continue;
        }
        const normalizedCode = val.toUpperCase().replace(/\s+/g, "");
        if (normalizedCode.length === 0 || normalizedCode.length > 8) continue;
        if (!KNOWN_CODE_SET.has(normalizedCode)) {
          unknownCodeSet.add(normalizedCode);
        }

        const dedupeKey = `${empKey}|${workDate}`;
        if (!entryMap.has(dedupeKey)) {
          employeeEntryCounts.set(empKey, (employeeEntryCounts.get(empKey) ?? 0) + 1);
        }
        entryMap.set(dedupeKey, {
          employeeKey: empKey,
          workDate,
          code: normalizedCode,
        });
        codeCounts[normalizedCode] = (codeCounts[normalizedCode] ?? 0) + 1;
        monthEntries += 1;
      }
    }

    rosterByMonth.set(month, monthRoster);
    entryCountByMonth.set(month, monthEntries);
  }

  let latestMonth: number | null = null;
  let latestMonthName: string | null = null;
  for (const { month, name } of monthSheets) {
    if ((entryCountByMonth.get(month) ?? 0) > 0) {
      latestMonth = month;
      latestMonthName = name;
    }
  }

  const rows: ParsedCrewScheduleRow[] = [];
  const placedKeys = new Set<string>();
  let sortOrder = 10;

  const latestRoster = latestMonth !== null ? rosterByMonth.get(latestMonth) ?? [] : [];
  let sawBlankDivider = false;
  let insertedW2Header = false;

  const trimmedLatest = [...latestRoster];
  while (trimmedLatest.length > 0 && trimmedLatest[trimmedLatest.length - 1].kind === "blank") {
    trimmedLatest.pop();
  }

  const hasInteriorBlank = trimmedLatest.some((item, idx) => item.kind === "blank" && idx > 0);

  for (const item of trimmedLatest) {
    if (item.kind === "blank") {
      if (!sawBlankDivider && rows.length > 0) {
        sawBlankDivider = true;
        rows.push({
          tempKey: "divider:ic",
          kind: "divider",
          name: "IC Contractors",
          accentColor: "#F59E0B",
          sortOrder,
          isArchived: false,
          entryCount: 0,
        });
        sortOrder += 10;
      }
      continue;
    }
    if (placedKeys.has(item.key)) continue;

    if (hasInteriorBlank && !insertedW2Header && rows.length === 0) {
      insertedW2Header = true;
      rows.push({
        tempKey: "divider:w2",
        kind: "divider",
        name: "W2 Crew",
        accentColor: "#55B37C",
        sortOrder,
        isArchived: false,
        entryCount: 0,
      });
      sortOrder += 10;
    }

    placedKeys.add(item.key);
    rows.push({
      tempKey: item.key,
      kind: "employee",
      name: item.name,
      accentColor: item.accentColor,
      sortOrder,
      isArchived: false,
      entryCount: employeeEntryCounts.get(item.key) ?? 0,
    });
    sortOrder += 10;
  }

  for (const [empKey, displayName] of employeeDisplayNames.entries()) {
    if (placedKeys.has(empKey)) continue;
    const count = employeeEntryCounts.get(empKey) ?? 0;
    if (count === 0) continue;
    placedKeys.add(empKey);
    rows.push({
      tempKey: empKey,
      kind: "employee",
      name: displayName,
      accentColor: employeeAccentColors.get(empKey) ?? null,
      sortOrder,
      isArchived: archiveInactive,
      entryCount: count,
    });
    sortOrder += 10;
  }

  return {
    year,
    monthsFound,
    latestPopulatedMonth: latestMonthName,
    rows,
    entries: Array.from(entryMap.values()),
    codeCounts,
    skippedNumericCount,
    unknownCodes: Array.from(unknownCodeSet).sort(),
  };
}
