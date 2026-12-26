"use client";

import { useRef, useState } from "react";
import {
  computeDailyCountsForDate,
  computeMonthBreakdown,
  computeWeekWorkedTotal,
  formatMonthLabel,
  hexToRgba,
  parseIsoDateUtc,
  type CrewScheduleCodeItem,
  type CrewScheduleEntryItem,
  type CrewScheduleRowItem,
  type CrewScheduleTotalsBreakdown,
  type TimelineWeek,
} from "@/lib/crew-schedule-core";

type MobileWeekViewProps = {
  week: TimelineWeek;
  todayDate: string;
  activeRows: readonly CrewScheduleRowItem[];
  filteredRows: readonly CrewScheduleRowItem[];
  activeEmployeeIds: readonly string[];
  entriesByRow: ReadonlyMap<string, Map<string, CrewScheduleEntryItem>>;
  codesByKey: ReadonlyMap<string, CrewScheduleCodeItem>;
  workedCodes: ReadonlySet<string>;
  completeTotalsByRow: Record<string, CrewScheduleTotalsBreakdown>;
  rolling4WeekTotalsByRow: Record<string, CrewScheduleTotalsBreakdown>;
  highlightCode: string | null;
  paintCode: string | null;
  stopPainting: () => void;
  onPrevWeek: () => void;
  onNextWeek: () => void;
  onJumpToday: () => void;
  onCellTap: (e: React.MouseEvent<HTMLButtonElement>, row: CrewScheduleRowItem, workDate: string) => void;
  onOpenEmployee: (rowId: string) => void;
  onEditRow: (row: CrewScheduleRowItem) => void;
  onArchiveRow: (row: CrewScheduleRowItem) => void;
  onMoveRow: (rowId: string, direction: "up" | "down") => void;
};

function formatWeekRangeLabel(week: TimelineWeek): string {
  const first = parseIsoDateUtc(week.days[0].date);
  const last = parseIsoDateUtc(week.days[6].date);
  const fmtMonthDay = new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
  });
  const sameYear = first.getUTCFullYear() === last.getUTCFullYear();
  return `${fmtMonthDay.format(first)} – ${fmtMonthDay.format(last)}, ${
    sameYear ? first.getUTCFullYear() : `${first.getUTCFullYear()}/${last.getUTCFullYear()}`
  }`;
}

export default function MobileWeekView({
  week,
  todayDate,
  activeRows,
  filteredRows,
  activeEmployeeIds,
  entriesByRow,
  codesByKey,
  workedCodes,
  completeTotalsByRow,
  rolling4WeekTotalsByRow,
  highlightCode,
  paintCode,
  stopPainting,
  onPrevWeek,
  onNextWeek,
  onJumpToday,
  onCellTap,
  onOpenEmployee,
  onEditRow,
  onArchiveRow,
  onMoveRow,
}: MobileWeekViewProps) {
  const [reorderMode, setReorderMode] = useState(false);
  const [openMenuRowId, setOpenMenuRowId] = useState<string | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  // Use the Thursday of the week (ISO standard) as the primary month label for month totals
  const focusMonthKey = week.days[3]?.monthKey ?? week.days[0].monthKey;
  const focusMonthShort = formatMonthLabel(focusMonthKey, "short");

  const weekDailyCounts = week.days.map((day) =>
    computeDailyCountsForDate(day.date, activeEmployeeIds, entriesByRow, workedCodes),
  );
  const weekCrewTotal = weekDailyCounts.reduce((acc, d) => acc + d.worked, 0);

  return (
    <div
      className="flex flex-col gap-2.5 flex-1"
      onTouchStart={(e) => {
        if (e.touches.length !== 1) return;
        touchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      }}
      onTouchEnd={(e) => {
        if (!touchStartRef.current || e.changedTouches.length !== 1) return;
        const dx = e.changedTouches[0].clientX - touchStartRef.current.x;
        const dy = e.changedTouches[0].clientY - touchStartRef.current.y;
        touchStartRef.current = null;
        if (Math.abs(dx) > 65 && Math.abs(dx) > Math.abs(dy) * 1.6) {
          if (dx > 0) onPrevWeek();
          else onNextWeek();
        }
      }}
    >
      {/* Sticky Week Navigator + Daily Staffing Strip */}
      <div className="sticky top-0 z-20 rounded-2xl bg-base-100 border border-base-300 shadow-sm p-2.5 space-y-2">
        <div className="flex items-center justify-between gap-1.5">
          <button
            type="button"
            onClick={onPrevWeek}
            className="btn btn-sm btn-ghost border border-base-300 px-2.5"
            aria-label="Previous week"
          >
            ◀
          </button>

          <div className="text-center min-w-0 flex-1">
            <div className="font-bold text-sm leading-tight">{formatWeekRangeLabel(week)}</div>
            <div className="text-[11px] text-base-content/60">
              {weekCrewTotal} crew-days<span className="hidden sm:inline"> · Swipe to change week</span>
            </div>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onJumpToday}
              className="btn btn-sm btn-primary btn-soft px-2.5 text-xs"
            >
              Today
            </button>
            <button
              type="button"
              onClick={onNextWeek}
              className="btn btn-sm btn-ghost border border-base-300 px-2.5"
              aria-label="Next week"
            >
              ▶
            </button>
          </div>
        </div>

        {/* Daily Headcount Strip */}
        <div className="grid grid-cols-7 gap-1 pt-1 border-t border-base-200">
          {week.days.map((day, idx) => {
            const isToday = day.date === todayDate;
            const worked = weekDailyCounts[idx]?.worked ?? 0;
            return (
              <div
                key={day.date}
                className={`rounded-lg py-1 text-center ${
                  isToday
                    ? "bg-primary/15 text-primary ring-1 ring-primary/40"
                    : day.isSunday
                      ? "bg-base-200/70 text-base-content/50"
                      : "bg-base-200/45"
                }`}
              >
                <div className="text-[9px] font-semibold uppercase leading-none">
                  {day.weekdayShort.slice(0, 2)}
                </div>
                <div className="text-[11px] font-bold leading-tight mt-0.5">{day.dayOfMonth}</div>
                <div className="text-[10px] font-extrabold tabular-nums leading-none mt-0.5 opacity-80">
                  {worked > 0 ? worked : "–"}
                </div>
              </div>
            );
          })}
        </div>

        <div className="flex items-center justify-between text-[11px] text-base-content/60 pt-0.5">
          {paintCode ?
            <button type="button" className="btn btn-xs btn-primary" onClick={stopPainting}>Painting {paintCode} · Stop</button> :
            <span>Tap a name for history or a day to set a code.</span>}
          <button
            type="button"
            onClick={() => {
              setReorderMode((v) => !v);
              setOpenMenuRowId(null);
            }}
            className={`btn btn-xs ${
              reorderMode ? "btn-primary" : "btn-ghost border border-base-300"
            }`}
          >
            {reorderMode ? "Done Reordering" : "⇅ Reorder"}
          </button>
        </div>
      </div>

      {/* Crew Cards */}
      <div className="space-y-2 pb-6">
        {filteredRows.map((row) => {
          const activeIndex = activeRows.findIndex((r) => r.id === row.id);
          const isFirst = activeIndex <= 0;
          const isLast = activeIndex === -1 || activeIndex >= activeRows.length - 1;

          if (row.kind === "divider") {
            return (
              <div
                key={row.id}
                style={{
                  borderLeft: row.accentColor
                    ? `4px solid ${row.accentColor}`
                    : "4px solid transparent",
                  backgroundColor: row.accentColor
                    ? hexToRgba(row.accentColor, 0.1)
                    : undefined,
                }}
                className="rounded-xl bg-base-200 border border-base-300 px-3 py-1.5 flex items-center justify-between gap-2"
              >
                <span className="text-xs font-extrabold uppercase tracking-wider text-base-content/80 truncate">
                  {row.name}
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  {reorderMode ? (
                    <>
                      <button
                        type="button"
                        disabled={isFirst}
                        onClick={() => onMoveRow(row.id, "up")}
                        className="btn btn-xs btn-ghost border border-base-300"
                        aria-label={`Move ${row.name} up`}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        disabled={isLast}
                        onClick={() => onMoveRow(row.id, "down")}
                        className="btn btn-xs btn-ghost border border-base-300"
                        aria-label={`Move ${row.name} down`}
                      >
                        ↓
                      </button>
                    </>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => onEditRow(row)}
                    className="btn btn-xs btn-ghost px-1.5"
                    title="Edit divider"
                  >
                    ✎
                  </button>
                  <button
                    type="button"
                    onClick={() => onArchiveRow(row)}
                    className="btn btn-xs btn-ghost px-1.5 text-error/80"
                    title="Remove divider"
                  >
                    ✕
                  </button>
                </div>
              </div>
            );
          }

          const rowMap = entriesByRow.get(row.id);
          const wkWorked = computeWeekWorkedTotal(week, rowMap, workedCodes);
          const rollingWorked = rolling4WeekTotalsByRow[row.id]?.worked ?? 0;
          const monthWorked = computeMonthBreakdown(rowMap, focusMonthKey, workedCodes).worked;
          const allWorked = completeTotalsByRow[row.id]?.worked ?? 0;
          const menuOpen = openMenuRowId === row.id;

          return (
            <div
              key={row.id}
              style={{
                borderLeft: row.accentColor
                  ? `4px solid ${row.accentColor}`
                  : "4px solid transparent",
              }}
              className="rounded-2xl bg-base-100 border border-base-300 shadow-xs overflow-hidden"
            >
              {/* Card Header */}
              <div
                style={{
                  backgroundColor: row.accentColor
                    ? hexToRgba(row.accentColor, 0.08)
                    : undefined,
                }}
                className="px-3 py-2 flex items-center justify-between gap-2 border-b border-base-200/80"
              >
                <button
                  type="button"
                  onClick={() => onOpenEmployee(row.id)}
                  className="text-left min-w-0 flex-1 group cursor-pointer"
                >
                  <div className="flex items-center gap-1.5">
                    <span className="font-semibold text-sm truncate group-hover:text-primary transition-colors">
                      {row.name}
                    </span>
                    <span className="text-xs text-base-content/40 group-hover:text-primary">›</span>
                  </div>
                  <div className="text-[11px] text-base-content/60 tabular-nums flex items-center gap-2 mt-0.5">
                    <span>4w: <strong className="text-base-content/85">{rollingWorked}</strong></span>
                    <span>·</span>
                    <span className="text-primary">
                      {focusMonthShort}: <strong>{monthWorked}</strong>
                    </span>
                    <span>·</span>
                    <span>All: <strong className="text-base-content/85">{allWorked}</strong></span>
                  </div>
                </button>

                <div className="flex items-center gap-1.5 shrink-0">
                  <span
                    className={`px-2 py-0.5 rounded-lg text-xs font-extrabold tabular-nums ${
                      wkWorked >= 6
                        ? "bg-warning/25 text-warning-content"
                        : wkWorked >= 4
                          ? "bg-success/15 text-success"
                          : "bg-base-200 text-base-content/75"
                    }`}
                  >
                    Wk {wkWorked}
                  </span>

                  {reorderMode ? (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={isFirst}
                        onClick={() => onMoveRow(row.id, "up")}
                        className="btn btn-xs btn-ghost border border-base-300"
                        aria-label={`Move ${row.name} up`}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        disabled={isLast}
                        onClick={() => onMoveRow(row.id, "down")}
                        className="btn btn-xs btn-ghost border border-base-300"
                        aria-label={`Move ${row.name} down`}
                      >
                        ↓
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setOpenMenuRowId(menuOpen ? null : row.id)}
                      className="btn btn-xs btn-ghost btn-circle text-base-content/60"
                      aria-label={`Actions for ${row.name}`}
                    >
                      ⋯
                    </button>
                  )}
                </div>
              </div>

              {/* Expandable Row Actions Bar (Mobile-friendly replacement for hover icons) */}
              {menuOpen && (
                <div className="px-3 py-1.5 bg-base-200/70 border-b border-base-200 flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenuRowId(null);
                      onOpenEmployee(row.id);
                    }}
                    className="btn btn-xs btn-ghost"
                  >
                    Full History
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenuRowId(null);
                      onEditRow(row);
                    }}
                    className="btn btn-xs btn-ghost"
                  >
                    ✎ Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenuRowId(null);
                      onArchiveRow(row);
                    }}
                    className="btn btn-xs btn-ghost text-warning"
                  >
                    Archive
                  </button>
                </div>
              )}

              {/* 7-Day Thumb-Friendly Grid */}
              <div className="p-2 grid grid-cols-7 gap-1.5">
                {week.days.map((day) => {
                  const entry = rowMap?.get(day.date) ?? null;
                  const codeDef = entry ? codesByKey.get(entry.code.toUpperCase()) : null;
                  const isToday = day.date === todayDate;
                  const dimmed =
                    highlightCode !== null &&
                    (entry?.code ?? (day.isSunday ? "OFF" : null)) !== highlightCode;

                  return (
                    <button
                      key={day.date}
                      type="button"
                      onClick={(e) => onCellTap(e, row, day.date)}
                      style={
                        entry
                          ? {
                              backgroundColor: codeDef?.color ?? "#64748B",
                              color: codeDef?.textColor ?? "#FFFFFF",
                            }
                          : undefined
                      }
                      className={`relative h-11 rounded-xl flex flex-col items-center justify-center leading-none transition-all active:scale-95 cursor-pointer ${
                        entry
                          ? "shadow-xs"
                          : day.isSunday
                            ? "border border-dashed border-base-300 bg-base-200/45 text-base-content/45"
                            : "border border-base-200 bg-base-200/25 text-base-content/60"
                      } ${
                        isToday ? "ring-2 ring-primary ring-offset-1 ring-offset-base-100" : ""
                      } ${dimmed ? "opacity-20" : ""}`}
                    >
                      <span className="text-[9px] font-medium opacity-75">
                        {day.weekdayShort.slice(0, 2)} {day.dayOfMonth}
                      </span>
                      <span className="text-xs font-extrabold mt-0.5">
                        {entry ? entry.code : day.isSunday ? "OFF" : "·"}
                      </span>
                      {entry?.note && (
                        <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-amber-300 ring-1 ring-black/30" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
