import { z } from "zod";

export const WAREHOUSE_TIMEZONE = "America/Chicago";

export type CrewRowKind = "employee" | "divider";

export type CrewScheduleCodeItem = {
  code: string;
  label: string;
  color: string;
  textColor: string;
  countsAsWorked: boolean;
  sortOrder: number;
  isArchived: boolean;
};

export type CrewScheduleRowItem = {
  id: string;
  kind: CrewRowKind;
  name: string;
  accentColor: string | null;
  sortOrder: number;
  isArchived: boolean;
  archivedAt: string | null;
};

export type CrewScheduleEntryItem = {
  rowId: string;
  workDate: string;
  code: string;
  note: string | null;
};

export type CrewScheduleTotalsBreakdown = {
  worked: number;
  byCode: Record<string, number>;
};

export type CrewScheduleBoardPayload = {
  codes: CrewScheduleCodeItem[];
  rows: CrewScheduleRowItem[];
  entries: CrewScheduleEntryItem[];
  completeTotalsByRow: Record<string, CrewScheduleTotalsBreakdown>;
  rolling4WeekTotalsByRow: Record<string, CrewScheduleTotalsBreakdown>;
  rollingWindow: {
    start: string;
    end: string;
  };
  loadedRange: {
    start: string;
    end: string;
  };
  dateBounds: {
    earliest: string | null;
    latest: string | null;
  };
  todayDate: string;
};

export type TimelineDay = {
  date: string; // YYYY-MM-DD
  year: number;
  month: number; // 1-12
  monthKey: string; // YYYY-MM
  dayOfMonth: number;
  dayOfWeek: number; // 0=Sun..6=Sat
  weekdayShort: string; // Mon..Sun
  isSunday: boolean;
  isMonthStart: boolean;
};

export type TimelineWeek = {
  weekKey: string; // Monday YYYY-MM-DD
  days: TimelineDay[]; // Always 7 days: Mon..Sun
};

export type CrewScheduleEmployeeHistoryPayload = {
  row: CrewScheduleRowItem;
  codes: CrewScheduleCodeItem[];
  entries: CrewScheduleEntryItem[];
  completeTotal: CrewScheduleTotalsBreakdown;
  rolling4WeekTotal: CrewScheduleTotalsBreakdown;
  rollingWindow: {
    start: string;
    end: string;
  };
  todayDate: string;
};

export const DEFAULT_CREW_SCHEDULE_CODES: readonly CrewScheduleCodeItem[] = [
  { code: "W", label: "Worked", color: "#55B37C", textColor: "#FFFFFF", countsAsWorked: true, sortOrder: 10, isArchived: false },
  { code: "D", label: "Distance", color: "#F59B85", textColor: "#1E293B", countsAsWorked: true, sortOrder: 20, isArchived: false },
  { code: "P", label: "PLBR", color: "#B38BED", textColor: "#FFFFFF", countsAsWorked: true, sortOrder: 30, isArchived: false },
  { code: "TRN", label: "Training", color: "#F59E0B", textColor: "#1E293B", countsAsWorked: true, sortOrder: 40, isArchived: false },
  { code: "HS", label: "Hotshot", color: "#EF4444", textColor: "#FFFFFF", countsAsWorked: true, sortOrder: 50, isArchived: false },
  { code: "TRV", label: "Travel", color: "#7C3AED", textColor: "#FFFFFF", countsAsWorked: true, sortOrder: 60, isArchived: false },
  { code: "SB", label: "Standby", color: "#3B82F6", textColor: "#FFFFFF", countsAsWorked: false, sortOrder: 70, isArchived: false },
  { code: "CI", label: "Called In", color: "#94A3B8", textColor: "#FFFFFF", countsAsWorked: false, sortOrder: 80, isArchived: false },
  { code: "NC", label: "No Call", color: "#991B1B", textColor: "#FFFFFF", countsAsWorked: false, sortOrder: 90, isArchived: false },
  { code: "INJ", label: "Injured", color: "#C2410C", textColor: "#FFFFFF", countsAsWorked: false, sortOrder: 100, isArchived: false },
  { code: "OFF", label: "Off", color: "#CBD5E1", textColor: "#334155", countsAsWorked: false, sortOrder: 110, isArchived: false },
];

export const ROW_ACCENT_PRESETS: readonly { label: string; color: string | null }[] = [
  { label: "None", color: null },
  { label: "Cyan", color: "#00B0F0" },
  { label: "Yellow", color: "#EAB308" },
  { label: "Orange", color: "#F59E0B" },
  { label: "Emerald", color: "#10B981" },
  { label: "Gold", color: "#D97706" },
  { label: "Sky", color: "#38BDF8" },
  { label: "Violet", color: "#8B5CF6" },
  { label: "Rose", color: "#F43F5E" },
  { label: "Slate", color: "#64748B" },
];

export const CODE_COLOR_PRESETS: readonly string[] = [
  "#55B37C",
  "#10B981",
  "#F59B85",
  "#F59E0B",
  "#EF4444",
  "#991B1B",
  "#C2410C",
  "#B38BED",
  "#7C3AED",
  "#3B82F6",
  "#0EA5E9",
  "#14B8A6",
  "#EC4899",
  "#64748B",
  "#94A3B8",
  "#CBD5E1",
];

const WEEKDAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;
const MONTH_SHORT_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export class CrewScheduleValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CrewScheduleValidationError";
  }
}

export const isoDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD.");

export const hexColorSchema = z
  .string()
  .trim()
  .regex(/^#[0-9A-Fa-f]{6}$/, "Color must be a 6-digit hex code like #55B37C.");

export const crewCodeKeySchema = z
  .string()
  .trim()
  .min(1, "Code is required.")
  .max(8, "Code must be 8 characters or fewer.")
  .transform((val) => val.toUpperCase())
  .refine((val) => /^[A-Z0-9_-]+$/.test(val), "Code may only contain letters, numbers, hyphens, or underscores.");

export const createCodeSchema = z.object({
  code: crewCodeKeySchema,
  label: z.string().trim().min(1, "Label is required.").max(40, "Label must be 40 characters or fewer."),
  color: hexColorSchema,
  textColor: hexColorSchema.optional(),
  countsAsWorked: z.boolean().default(false),
  sortOrder: z.number().int().min(0).max(10000).optional(),
});

export const updateCodeSchema = z.object({
  label: z.string().trim().min(1).max(40).optional(),
  color: hexColorSchema.optional(),
  textColor: hexColorSchema.optional(),
  countsAsWorked: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(10000).optional(),
  isArchived: z.boolean().optional(),
});

export const createRowSchema = z.object({
  kind: z.enum(["employee", "divider"]).default("employee"),
  name: z.string().trim().min(1, "Name is required.").max(80, "Name must be 80 characters or fewer."),
  accentColor: hexColorSchema.nullable().optional(),
  insertAfterRowId: z.string().trim().min(1).nullable().optional(),
});

export const updateRowSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  accentColor: hexColorSchema.nullable().optional(),
  isArchived: z.boolean().optional(),
});

export const reorderRowsSchema = z.object({
  orderedIds: z.array(z.string().trim().min(1)).min(1),
});

export const upsertEntrySchema = z.object({
  rowId: z.string().trim().min(1),
  workDate: isoDateSchema,
  code: z.string().trim().max(8).nullable(),
  note: z.string().trim().max(240).nullable().optional(),
});

export function pickReadableTextColor(hexColor: string): string {
  const clean = hexColor.replace("#", "");
  if (clean.length !== 6) return "#FFFFFF";
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  // Relative luminance heuristic
  const yiq = (r * 299 + g * 587 + b * 114) / 1000;
  return yiq >= 158 ? "#1E293B" : "#FFFFFF";
}

export function normalizeIsoDate(raw: string): string {
  const trimmed = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    throw new CrewScheduleValidationError(`Invalid date "${raw}". Expected YYYY-MM-DD.`);
  }
  const [y, m, d] = trimmed.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new CrewScheduleValidationError(`Invalid calendar date "${raw}".`);
  }
  return trimmed;
}

export function parseIsoDateUtc(isoDate: string): Date {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function formatUtcDateIso(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function addDaysIso(isoDate: string, deltaDays: number): string {
  const dt = parseIsoDateUtc(isoDate);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return formatUtcDateIso(dt);
}

export function getDayOfWeekUtc(isoDate: string): number {
  return parseIsoDateUtc(isoDate).getUTCDay();
}

export function isSundayIso(isoDate: string): boolean {
  return getDayOfWeekUtc(isoDate) === 0;
}

export function startOfWeekMondayIso(isoDate: string): string {
  const dow = getDayOfWeekUtc(isoDate);
  // Sun=0 -> -6, Mon=1 -> 0, Tue=2 -> -1, ..., Sat=6 -> -5
  const offset = dow === 0 ? -6 : 1 - dow;
  return addDaysIso(isoDate, offset);
}

export function endOfWeekSundayIso(isoDate: string): string {
  return addDaysIso(startOfWeekMondayIso(isoDate), 6);
}

export function getWarehouseTodayIso(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: WAREHOUSE_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = parts.find((p) => p.type === "year")?.value ?? "2026";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

export function getRolling4WeekWindow(anchorIso: string): { start: string; end: string } {
  const end = normalizeIsoDate(anchorIso);
  const start = addDaysIso(end, -27);
  return { start, end };
}

export function formatMonthLabel(monthKey: string, style: "long" | "short" = "long"): string {
  const [yStr, mStr] = monthKey.split("-");
  const mIdx = Number(mStr) - 1;
  const names = style === "short" ? MONTH_SHORT_NAMES : MONTH_NAMES;
  const name = names[mIdx] ?? monthKey;
  return style === "short" ? `${name}` : `${name} ${yStr}`;
}

export function buildTimelineWeeks(startIso: string, endIso: string): TimelineWeek[] {
  const firstMonday = startOfWeekMondayIso(normalizeIsoDate(startIso));
  const lastSunday = endOfWeekSundayIso(normalizeIsoDate(endIso));
  const weeks: TimelineWeek[] = [];

  let cursor = firstMonday;
  while (cursor <= lastSunday) {
    const days: TimelineDay[] = [];
    for (let i = 0; i < 7; i++) {
      const date = addDaysIso(cursor, i);
      const dt = parseIsoDateUtc(date);
      const year = dt.getUTCFullYear();
      const month = dt.getUTCMonth() + 1;
      const dayOfMonth = dt.getUTCDate();
      const dayOfWeek = dt.getUTCDay();
      days.push({
        date,
        year,
        month,
        monthKey: `${year}-${String(month).padStart(2, "0")}`,
        dayOfMonth,
        dayOfWeek,
        weekdayShort: WEEKDAY_NAMES[dayOfWeek],
        isSunday: dayOfWeek === 0,
        isMonthStart: dayOfMonth === 1,
      });
    }
    weeks.push({ weekKey: cursor, days });
    cursor = addDaysIso(cursor, 7);
  }

  return weeks;
}

export function buildWorkedCodeSet(codes: readonly CrewScheduleCodeItem[]): Set<string> {
  const set = new Set<string>();
  for (const item of codes) {
    if (item.countsAsWorked) {
      set.add(item.code.toUpperCase());
    }
  }
  return set;
}

export function computeWeekWorkedTotal(
  week: TimelineWeek,
  rowEntryMap: ReadonlyMap<string, CrewScheduleEntryItem> | undefined,
  workedCodes: ReadonlySet<string>,
): number {
  if (!rowEntryMap) return 0;
  let total = 0;
  for (const day of week.days) {
    const entry = rowEntryMap.get(day.date);
    if (entry && workedCodes.has(entry.code.toUpperCase())) {
      total += 1;
    }
  }
  return total;
}

export function computeRangeBreakdown(
  rowEntryMap: ReadonlyMap<string, CrewScheduleEntryItem> | undefined,
  startIso: string,
  endIso: string,
  workedCodes: ReadonlySet<string>,
): CrewScheduleTotalsBreakdown {
  const byCode: Record<string, number> = {};
  let worked = 0;
  if (!rowEntryMap) return { worked, byCode };
  for (const [date, entry] of rowEntryMap.entries()) {
    if (date < startIso || date > endIso) continue;
    const key = entry.code.toUpperCase();
    byCode[key] = (byCode[key] ?? 0) + 1;
    if (workedCodes.has(key)) worked += 1;
  }
  return { worked, byCode };
}

export function computeMonthBreakdown(
  rowEntryMap: ReadonlyMap<string, CrewScheduleEntryItem> | undefined,
  monthKey: string,
  workedCodes: ReadonlySet<string>,
): CrewScheduleTotalsBreakdown {
  const prefix = `${monthKey}-`;
  const byCode: Record<string, number> = {};
  let worked = 0;
  if (!rowEntryMap) return { worked, byCode };
  for (const [date, entry] of rowEntryMap.entries()) {
    if (!date.startsWith(prefix)) continue;
    const key = entry.code.toUpperCase();
    byCode[key] = (byCode[key] ?? 0) + 1;
    if (workedCodes.has(key)) worked += 1;
  }
  return { worked, byCode };
}

export function computeDailyCountsForDate(
  date: string,
  activeEmployeeIds: readonly string[],
  entriesByRow: ReadonlyMap<string, Map<string, CrewScheduleEntryItem>>,
  workedCodes: ReadonlySet<string>,
): CrewScheduleTotalsBreakdown {
  const byCode: Record<string, number> = {};
  let worked = 0;
  for (const rowId of activeEmployeeIds) {
    const entry = entriesByRow.get(rowId)?.get(date);
    if (!entry) continue;
    const key = entry.code.toUpperCase();
    byCode[key] = (byCode[key] ?? 0) + 1;
    if (workedCodes.has(key)) worked += 1;
  }
  return { worked, byCode };
}

export function hexToRgba(hexColor: string, alpha: number): string {
  const clean = hexColor.replace("#", "");
  if (clean.length !== 6) return `rgba(100, 116, 139, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
