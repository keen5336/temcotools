import assert from "node:assert/strict";
import test from "node:test";
import { timelineLayout } from "./crew-timeline";
import ExcelJS from "exceljs";
import {
  buildTimelineWeeks,
  buildWorkedCodeSet,
  computeDailyCountsForDate,
  computeMonthBreakdown,
  computeWeekWorkedTotal,
  createCodeSchema,
  DEFAULT_CREW_SCHEDULE_CODES,
  getRolling4WeekWindow,
  isSundayIso,
  startOfWeekMondayIso,
  type CrewScheduleEntryItem,
} from "./crew-schedule-core";
import { parseCrewScheduleWorkbook } from "./crew-schedule-import";

test("buildTimelineWeeks keeps cross-month weeks intact from Monday through Sunday", () => {
  // Nov 30, 2026 is Monday; Dec 6, 2026 is Sunday
  const weeks = buildTimelineWeeks("2026-11-30", "2026-12-06");
  assert.equal(weeks.length, 1);
  assert.equal(weeks[0].weekKey, "2026-11-30");
  assert.equal(weeks[0].days.length, 7);
  assert.equal(weeks[0].days[0].date, "2026-11-30");
  assert.equal(weeks[0].days[0].weekdayShort, "Mon");
  assert.equal(weeks[0].days[1].date, "2026-12-01");
  assert.equal(weeks[0].days[1].isMonthStart, true);
  assert.equal(weeks[0].days[6].date, "2026-12-06");
  assert.equal(weeks[0].days[6].isSunday, true);
  assert.equal(isSundayIso("2026-12-06"), true);
  assert.equal(isSundayIso("2026-12-05"), false);
  assert.equal(startOfWeekMondayIso("2026-12-06"), "2026-11-30");
});

test("worked code calculation counts W, D, P, TRN, HS, TRV and excludes SB, CI, NC, INJ, OFF", () => {
  const workedCodes = buildWorkedCodeSet(DEFAULT_CREW_SCHEDULE_CODES);
  assert.equal(workedCodes.has("W"), true);
  assert.equal(workedCodes.has("D"), true);
  assert.equal(workedCodes.has("P"), true);
  assert.equal(workedCodes.has("TRN"), true);
  assert.equal(workedCodes.has("HS"), true);
  assert.equal(workedCodes.has("TRV"), true);
  assert.equal(workedCodes.has("SB"), false);
  assert.equal(workedCodes.has("CI"), false);
  assert.equal(workedCodes.has("NC"), false);
  assert.equal(workedCodes.has("INJ"), false);
  assert.equal(workedCodes.has("OFF"), false);

  const [week] = buildTimelineWeeks("2026-11-30", "2026-12-06");
  const rowEntries = new Map<string, CrewScheduleEntryItem>([
    ["2026-11-30", { rowId: "r1", workDate: "2026-11-30", code: "W", note: null }],
    ["2026-12-01", { rowId: "r1", workDate: "2026-12-01", code: "D", note: null }],
    ["2026-12-02", { rowId: "r1", workDate: "2026-12-02", code: "P", note: null }],
    ["2026-12-03", { rowId: "r1", workDate: "2026-12-03", code: "SB", note: null }],
    ["2026-12-04", { rowId: "r1", workDate: "2026-12-04", code: "HS", note: null }],
    ["2026-12-05", { rowId: "r1", workDate: "2026-12-05", code: "CI", note: null }],
  ]);

  // Mon-Sat: W + D + P + HS = 4 worked (SB & CI excluded), crossing Nov/Dec boundary seamlessly
  assert.equal(computeWeekWorkedTotal(week, rowEntries, workedCodes), 4);

  // If someone explicitly overrides Sunday with TRV, it counts as worked
  rowEntries.set("2026-12-06", { rowId: "r1", workDate: "2026-12-06", code: "TRV", note: "Sunday special" });
  assert.equal(computeWeekWorkedTotal(week, rowEntries, workedCodes), 5);

  // Month breakdown for 2026-12 excludes Nov 30
  const decStats = computeMonthBreakdown(rowEntries, "2026-12", workedCodes);
  assert.equal(decStats.worked, 4); // D, P, HS, TRV
  assert.equal(decStats.byCode.SB, 1);
  assert.equal(decStats.byCode.CI, 1);
});

test("rolling 4-week window spans exactly 28 inclusive days", () => {
  const window = getRolling4WeekWindow("2026-12-09");
  assert.equal(window.end, "2026-12-09");
  assert.equal(window.start, "2026-11-12");
});

test("daily rollup counts only active employees with worked codes", () => {
  const workedCodes = buildWorkedCodeSet(DEFAULT_CREW_SCHEDULE_CODES);
  const entriesByRow = new Map<string, Map<string, CrewScheduleEntryItem>>([
    ["r1", new Map([["2026-12-09", { rowId: "r1", workDate: "2026-12-09", code: "W", note: null }]])],
    ["r2", new Map([["2026-12-09", { rowId: "r2", workDate: "2026-12-09", code: "SB", note: null }]])],
    ["r3", new Map([["2026-12-09", { rowId: "r3", workDate: "2026-12-09", code: "P", note: null }]])],
  ]);

  const counts = computeDailyCountsForDate("2026-12-09", ["r1", "r2", "r3"], entriesByRow, workedCodes);
  assert.equal(counts.worked, 2);
  assert.equal(counts.byCode.W, 1);
  assert.equal(counts.byCode.SB, 1);
  assert.equal(counts.byCode.P, 1);
});

test("createCodeSchema normalizes code uppercase and validates format", () => {
  const ok = createCodeSchema.parse({
    code: " pto ",
    label: "Paid Time Off",
    color: "#10B981",
    countsAsWorked: false,
  });
  assert.equal(ok.code, "PTO");
  assert.throws(() =>
    createCodeSchema.parse({
      code: "BAD CODE!",
      label: "Invalid",
      color: "#10B981",
    }),
  );
});

test("parseCrewScheduleWorkbook extracts codes, skips Sunday numbers, preserves dividers & accent colors", async () => {
  const wb = new ExcelJS.Workbook();

  const jan = wb.addWorksheet("January");
  jan.getCell("AH6").value = 2026;
  jan.getRow(8).values = [null, "Employee name", 1, 2, 3, 4];
  jan.getRow(9).values = [null, "Wilson Rivera", "W", "D", "P", 3]; // 3 is manual Sunday total -> skipped
  jan.getRow(10).values = [null, "Former Driver", "W", "W", "", 2];
  jan.getRow(11).values = [null, "January Total", 2, 2, 1, 2];

  const dec = wb.addWorksheet("December");
  dec.getRow(8).values = [null, "Employee name", 1, 2, 3, 6];
  dec.getRow(9).values = [null, "Wilson Rivera", "W", "HS", "SB", 2];
  dec.getRow(10).values = [null, ""]; // Blank divider between W2 and IC
  const icRow = dec.getRow(11);
  icRow.values = [null, "Jorge Chacon", "D", "W", "TRV", 3];
  icRow.getCell(2).fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF00B0F0" },
  };
  dec.getRow(12).values = [null, "December Total", 2, 2, 2, 2];

  const buf = await wb.xlsx.writeBuffer();
  const parsed = await parseCrewScheduleWorkbook(buf as ArrayBuffer, {
    archiveInactiveFromLatestMonth: true,
  });

  assert.equal(parsed.year, 2026);
  assert.equal(parsed.latestPopulatedMonth, "December");
  assert.equal(parsed.skippedNumericCount, 4);

  const w2Div = parsed.rows.find((r) => r.kind === "divider" && r.name === "W2 Crew");
  const icDiv = parsed.rows.find((r) => r.kind === "divider" && r.name === "IC Contractors");
  assert.ok(w2Div);
  assert.ok(icDiv);

  const jorge = parsed.rows.find((r) => r.name === "Jorge Chacon");
  assert.equal(jorge?.accentColor, "#00B0F0");
  assert.equal(jorge?.isArchived, false);

  const former = parsed.rows.find((r) => r.name === "Former Driver");
  assert.equal(former?.isArchived, true);
  assert.equal(former?.entryCount, 2);

  // Entries should not contain any numeric strings
  assert.equal(parsed.entries.some((e) => /^\d+$/.test(e.code)), false);
  assert.equal(parsed.entries.length, 11);
});


test("desktop timeline fits full weeks between fixed name and totals columns", () => {
  for (let width = 720; width <= 2000; width++) {
    const {day, name, summary, week, totals, space} = timelineLayout(width, false);
    const count = Math.floor(space / week);
    assert.equal(7 * day + summary, week);
    assert.equal(space + name + totals, width);
    assert.ok(day >= 38 && summary >= day);
    assert.ok(count >= 1 && space % week < count);
  }
  const desktop = timelineLayout(1180, false);
  assert.equal(desktop.week * 2, desktop.space);
});

test("small screen timelines reserve space for names and allow day-by-day panning", () => {
  for (const width of [320, 390, 719]) {
    const layout = timelineLayout(width, true);
    assert.equal(layout.totals, 0);
    assert.equal(layout.day, 44);
    assert.ok(layout.space >= 4 * layout.day);
  }
});
