"use client";

import { useEffect, useMemo, useState } from "react";
import {
  buildTimelineWeeks,
  buildWorkedCodeSet,
  computeWeekWorkedTotal,
  formatMonthLabel,
  hexToRgba,
  parseIsoDateUtc,
  type CrewScheduleCodeItem,
  type CrewScheduleEmployeeHistoryPayload,
  type CrewScheduleEntryItem,
  type CrewScheduleRowItem,
} from "@/lib/crew-schedule-core";
import CrewScheduleCellPopover from "@/components/crew-schedule/CrewScheduleCellPopover";

type EmployeeHistoryDrawerProps = {
  employeeId: string;
  allEmployees: readonly CrewScheduleRowItem[];
  codes: readonly CrewScheduleCodeItem[];
  onClose: () => void;
  onSelectEmployee: (id: string) => void;
  onEditRow: (row: CrewScheduleRowItem) => void;
  onArchiveToggle: (row: CrewScheduleRowItem) => Promise<void>;
  onSaveCell: (
    rowId: string,
    workDate: string,
    code: string | null,
    note?: string | null,
  ) => Promise<void>;
};

function daysInMonthUtc(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function formatLongDate(isoDate: string): string {
  const dt = parseIsoDateUtc(isoDate);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(dt);
}

export default function EmployeeHistoryDrawer({
  employeeId,
  allEmployees,
  codes,
  onClose,
  onSelectEmployee,
  onEditRow,
  onArchiveToggle,
  onSaveCell,
}: EmployeeHistoryDrawerProps) {
  const [history, setHistory] = useState<CrewScheduleEmployeeHistoryPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"calendar" | "log">("calendar");
  const [selectedYear, setSelectedYear] = useState<string>("auto");
  const [filterCode, setFilterCode] = useState<string | null>(null);
  const [logSearch, setLogSearch] = useState("");
  const [archiving, setArchiving] = useState(false);

  const [popover, setPopover] = useState<{
    workDate: string;
    anchorRect: DOMRect;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/crew-schedule/rows/${encodeURIComponent(employeeId)}/history`, {
      cache: "no-store",
    })
      .then((res) => res.json().then((json) => ({ ok: res.ok, json })))
      .then(({ ok, json }) => {
        if (cancelled) return;
        if (!ok || !json.ok) {
          setError(json.error || "Failed to load employee history.");
        } else {
          setHistory(json);
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to load employee history.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [employeeId]);

  // Keep local row metadata synced with parent updates (e.g. rename / accent color / archive)
  const parentRow = useMemo(
    () => allEmployees.find((e) => e.id === employeeId) ?? null,
    [allEmployees, employeeId],
  );
  const displayRow = parentRow ?? history?.row ?? null;

  // Escape closes drawer when no cell popover is open
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !popover) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, popover]);

  const effectiveCodes = useMemo(
    () => (codes.length > 0 ? codes : (history?.codes ?? [])),
    [codes, history],
  );
  const codesByKey = useMemo(() => {
    const map = new Map<string, CrewScheduleCodeItem>();
    for (const c of effectiveCodes) map.set(c.code.toUpperCase(), c);
    return map;
  }, [effectiveCodes]);
  const workedCodes = useMemo(() => buildWorkedCodeSet(effectiveCodes), [effectiveCodes]);

  const entries = useMemo(() => history?.entries ?? [], [history]);

  const entryByDate = useMemo(() => {
    const map = new Map<string, CrewScheduleEntryItem>();
    for (const e of entries) map.set(e.workDate, e);
    return map;
  }, [entries]);

  // Available years sorted newest first
  const years = useMemo(() => {
    const set = new Set<string>();
    if (history?.todayDate) set.add(history.todayDate.slice(0, 4));
    for (const e of entries) set.add(e.workDate.slice(0, 4));
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [entries, history]);

  const activeYear = useMemo(() => {
    if (selectedYear !== "auto") return selectedYear;
    if (entries.length > 0) return entries[0].workDate.slice(0, 4);
    return years[0] ?? String(new Date().getFullYear());
  }, [entries, selectedYear, years]);

  const scopedEntries = useMemo(() => {
    if (activeYear === "all") return entries;
    const prefix = `${activeYear}-`;
    return entries.filter((e) => e.workDate.startsWith(prefix));
  }, [activeYear, entries]);

  const scopedStats = useMemo(() => {
    let worked = 0;
    const byCode: Record<string, number> = {};
    for (const e of scopedEntries) {
      const k = e.code.toUpperCase();
      byCode[k] = (byCode[k] ?? 0) + 1;
      if (workedCodes.has(k)) worked += 1;
    }
    return { worked, total: scopedEntries.length, byCode };
  }, [scopedEntries, workedCodes]);

  const currentMonthKey = history?.todayDate.slice(0, 7) ?? "";
  const currentMonthWorked = useMemo(() => {
    if (!currentMonthKey) return 0;
    const prefix = `${currentMonthKey}-`;
    let n = 0;
    for (const e of entries) {
      if (e.workDate.startsWith(prefix) && workedCodes.has(e.code.toUpperCase())) n += 1;
    }
    return n;
  }, [currentMonthKey, entries, workedCodes]);

  // Months to render in Calendar view (newest first within selected year, or all months with data for "all")
  const calendarMonths = useMemo(() => {
    if (activeYear === "all") {
      const set = new Set<string>();
      for (const e of entries) set.add(e.workDate.slice(0, 7));
      if (set.size === 0 && currentMonthKey) set.add(currentMonthKey);
      return Array.from(set).sort((a, b) => b.localeCompare(a));
    }
    const yNum = Number(activeYear);
    if (!Number.isFinite(yNum)) return [];
    const todayYear = history?.todayDate ? Number(history.todayDate.slice(0, 4)) : yNum;
    const todayMonth = history?.todayDate ? Number(history.todayDate.slice(5, 7)) : 12;

    // Show all months up to Dec (or up to latest populated month / current month + 1 for current year)
    let maxMonth = 12;
    if (yNum === todayYear) {
      let latestWithData = todayMonth;
      for (const e of scopedEntries) {
        const m = Number(e.workDate.slice(5, 7));
        if (m > latestWithData) latestWithData = m;
      }
      maxMonth = Math.min(12, Math.max(latestWithData, todayMonth));
    }
    const list: string[] = [];
    for (let m = maxMonth; m >= 1; m--) {
      list.push(`${yNum}-${String(m).padStart(2, "0")}`);
    }
    return list;
  }, [activeYear, currentMonthKey, entries, history, scopedEntries]);

  // Filtered entries for Timeline Log
  const logEntries = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    return scopedEntries.filter((e) => {
      if (filterCode && e.code.toUpperCase() !== filterCode) return false;
      if (!q) return true;
      const codeLabel = codesByKey.get(e.code.toUpperCase())?.label.toLowerCase() ?? "";
      return (
        e.workDate.includes(q) ||
        e.code.toLowerCase().includes(q) ||
        codeLabel.includes(q) ||
        (e.note?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [codesByKey, filterCode, logSearch, scopedEntries]);

  // Prev / Next employee navigation
  const currentIdx = allEmployees.findIndex((e) => e.id === employeeId);
  const prevEmployee = currentIdx > 0 ? allEmployees[currentIdx - 1] : null;
  const nextEmployee =
    currentIdx !== -1 && currentIdx < allEmployees.length - 1 ? allEmployees[currentIdx + 1] : null;

  // Handle cell edits inside Employee History drawer -> updates local state AND parent board
  const handleLocalCellSelect = async (
    workDate: string,
    code: string | null,
    note?: string | null,
  ) => {
    setPopover(null);
    const prevHistory = history;

    if (history) {
      const nextEntries = history.entries.filter((e) => e.workDate !== workDate);
      if (code) {
        nextEntries.push({
          rowId: employeeId,
          workDate,
          code,
          note: note !== undefined ? note : (entryByDate.get(workDate)?.note ?? null),
        });
        nextEntries.sort((a, b) => b.workDate.localeCompare(a.workDate));
      }

      const completeTotal = { worked: 0, byCode: {} as Record<string, number> };
      const rolling4WeekTotal = { worked: 0, byCode: {} as Record<string, number> };
      for (const e of nextEntries) {
        const k = e.code.toUpperCase();
        completeTotal.byCode[k] = (completeTotal.byCode[k] ?? 0) + 1;
        if (workedCodes.has(k)) completeTotal.worked += 1;
        if (e.workDate >= history.rollingWindow.start && e.workDate <= history.rollingWindow.end) {
          rolling4WeekTotal.byCode[k] = (rolling4WeekTotal.byCode[k] ?? 0) + 1;
          if (workedCodes.has(k)) rolling4WeekTotal.worked += 1;
        }
      }

      setHistory({
        ...history,
        entries: nextEntries,
        completeTotal,
        rolling4WeekTotal,
      });
    }

    try {
      await onSaveCell(employeeId, workDate, code, note);
    } catch {
      setHistory(prevHistory);
    }
  };

  const sortedCodeEntries = useMemo(
    () =>
      Object.entries(scopedStats.byCode).sort((a, b) => {
        const aWorked = workedCodes.has(a[0]) ? 1 : 0;
        const bWorked = workedCodes.has(b[0]) ? 1 : 0;
        if (aWorked !== bWorked) return bWorked - aWorked;
        return b[1] - a[1];
      }),
    [scopedStats.byCode, workedCodes],
  );

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label={`Schedule history for ${displayRow?.name ?? "employee"}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-3xl lg:max-w-4xl h-full bg-base-100 shadow-2xl flex flex-col overflow-hidden sm:border-l border-base-300">
        {/* Sticky Top Header */}
        <div
          style={{
            borderLeft: displayRow?.accentColor
              ? `5px solid ${displayRow.accentColor}`
              : undefined,
            backgroundColor: displayRow?.accentColor
              ? hexToRgba(displayRow.accentColor, 0.08)
              : undefined,
          }}
          className="px-3.5 sm:px-5 py-3 border-b border-base-300 flex items-center justify-between gap-2 shrink-0"
        >
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={onClose}
              className="btn btn-sm btn-ghost btn-circle shrink-0"
              aria-label="Back to crew board"
              title="Back to board"
            >
              ←
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-base sm:text-xl font-bold truncate">
                  {displayRow?.name ?? "Loading..."}
                </h2>
                {displayRow?.isArchived ? (
                  <span className="badge badge-xs sm:badge-sm badge-warning badge-outline shrink-0">
                    Archived
                  </span>
                ) : (
                  <span className="badge badge-xs sm:badge-sm badge-success badge-outline shrink-0">
                    Active
                  </span>
                )}
              </div>
              <div className="text-[11px] text-base-content/60 truncate">
                Full individual history · Tap any date to edit
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <div className="join">
              <button
                type="button"
                disabled={!prevEmployee}
                onClick={() => prevEmployee && onSelectEmployee(prevEmployee.id)}
                title={prevEmployee ? `Previous: ${prevEmployee.name}` : "No previous employee"}
                className="btn btn-xs sm:btn-sm btn-ghost border border-base-300 join-item"
              >
                ◀
              </button>
              <button
                type="button"
                disabled={!nextEmployee}
                onClick={() => nextEmployee && onSelectEmployee(nextEmployee.id)}
                title={nextEmployee ? `Next: ${nextEmployee.name}` : "No next employee"}
                className="btn btn-xs sm:btn-sm btn-ghost border border-base-300 join-item"
              >
                ▶
              </button>
            </div>
            {displayRow && (
              <>
                <button
                  type="button"
                  onClick={() => onEditRow(displayRow)}
                  className="btn btn-xs sm:btn-sm btn-ghost border border-base-300"
                  title="Edit name & accent color"
                >
                  ✎<span className="hidden sm:inline ml-1">Edit</span>
                </button>
                <button
                  type="button"
                  disabled={archiving}
                  onClick={async () => {
                    setArchiving(true);
                    try {
                      await onArchiveToggle(displayRow);
                    } finally {
                      setArchiving(false);
                    }
                  }}
                  className={`btn btn-xs sm:btn-sm btn-ghost border border-base-300 ${
                    displayRow.isArchived ? "text-success" : "text-warning"
                  }`}
                >
                  {displayRow.isArchived ? "Restore" : "Archive"}
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              className="btn btn-xs sm:btn-sm btn-ghost btn-circle hidden sm:inline-flex"
              aria-label="Close"
            >
              ✕
            </button>
          </div>
        </div>

        {/* Body Content */}
        <div className="flex-1 overflow-y-auto px-3.5 sm:px-5 py-4 space-y-4">
          {loading ? (
            <div className="py-16 flex flex-col items-center justify-center gap-2 text-base-content/60">
              <span className="loading loading-spinner loading-md text-primary" />
              <span className="text-sm">Loading complete schedule history...</span>
            </div>
          ) : error ? (
            <div className="alert alert-error text-sm">{error}</div>
          ) : history ? (
            <>
              {/* 4-Card Summary Stats */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="rounded-xl bg-base-200/70 border border-base-300/70 p-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-base-content/55">
                    Rolling 4 Wk
                  </div>
                  <div className="text-2xl font-extrabold tabular-nums mt-0.5">
                    {history.rolling4WeekTotal.worked}
                  </div>
                  <div className="text-[10px] text-base-content/55 truncate mt-0.5">
                    {history.rollingWindow.start.slice(5)} → {history.rollingWindow.end.slice(5)}
                  </div>
                </div>

                <div className="rounded-xl bg-primary/8 border border-primary/25 p-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-primary">
                    {currentMonthKey ? formatMonthLabel(currentMonthKey, "short") : "Month"} Worked
                  </div>
                  <div className="text-2xl font-extrabold tabular-nums text-primary mt-0.5">
                    {currentMonthWorked}
                  </div>
                  <div className="text-[10px] text-base-content/55 mt-0.5">Current month</div>
                </div>

                <div className="rounded-xl bg-base-200/70 border border-base-300/70 p-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-base-content/55">
                    {activeYear === "all" ? "All Years" : `${activeYear} Worked`}
                  </div>
                  <div className="text-2xl font-extrabold tabular-nums mt-0.5">
                    {scopedStats.worked}
                  </div>
                  <div className="text-[10px] text-base-content/55 mt-0.5">
                    {scopedStats.total} total logged days
                  </div>
                </div>

                <div className="rounded-xl bg-base-200/70 border border-base-300/70 p-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-base-content/55">
                    Complete Total
                  </div>
                  <div className="text-2xl font-extrabold tabular-nums mt-0.5">
                    {history.completeTotal.worked}
                  </div>
                  <div className="text-[10px] text-base-content/55 mt-0.5">
                    {entries.length} all-time entries
                  </div>
                </div>
              </div>

              {/* Code Breakdown Bar + Clickable Filter Chips */}
              <div className="rounded-xl bg-base-200/50 border border-base-300/70 p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-base-content/65">
                    Code Breakdown ({activeYear === "all" ? "All Time" : activeYear})
                  </span>
                  {filterCode && (
                    <button
                      type="button"
                      onClick={() => setFilterCode(null)}
                      className="btn btn-xs btn-ghost text-primary"
                    >
                      Clear filter ({filterCode})
                    </button>
                  )}
                </div>

                {scopedStats.total > 0 ? (
                  <>
                    <div className="h-2.5 w-full rounded-full overflow-hidden flex bg-base-300/60">
                      {sortedCodeEntries.map(([codeKey, cnt]) => {
                        const def = codesByKey.get(codeKey);
                        const pct = (cnt / scopedStats.total) * 100;
                        return (
                          <div
                            key={codeKey}
                            title={`${codeKey} (${def?.label ?? codeKey}): ${cnt}`}
                            style={{
                              width: `${pct}%`,
                              backgroundColor: def?.color ?? "#64748B",
                            }}
                            className="h-full transition-all"
                          />
                        );
                      })}
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {sortedCodeEntries.map(([codeKey, cnt]) => {
                        const def = codesByKey.get(codeKey);
                        const active = filterCode === codeKey;
                        return (
                          <button
                            key={codeKey}
                            type="button"
                            onClick={() => setFilterCode((curr) => (curr === codeKey ? null : codeKey))}
                            className={`inline-flex items-center gap-1.5 rounded-full pl-1 pr-2.5 py-0.5 text-xs border transition-all cursor-pointer ${
                              active
                                ? "border-base-content bg-base-100 ring-1 ring-base-content/40 shadow-xs"
                                : "border-base-300 bg-base-100/80 hover:bg-base-100"
                            }`}
                          >
                            <span
                              style={{
                                backgroundColor: def?.color ?? "#64748B",
                                color: def?.textColor ?? "#FFFFFF",
                              }}
                              className="px-1.5 py-0.5 rounded-full font-extrabold text-[10px] leading-none"
                            >
                              {codeKey}
                            </span>
                            <span className="text-[11px] font-medium text-base-content/75">
                              {def?.label ?? codeKey}
                            </span>
                            <span className="font-bold text-[11px] tabular-nums">{cnt}</span>
                          </button>
                        );
                      })}
                    </div>
                  </>
                ) : (
                  <p className="text-xs text-base-content/55">
                    No entries recorded for {activeYear === "all" ? "this employee" : activeYear}.
                  </p>
                )}
              </div>

              {/* Year Filter + View Switcher */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1 overflow-x-auto">
                  {years.map((y) => (
                    <button
                      key={y}
                      type="button"
                      onClick={() => setSelectedYear(y)}
                      className={`btn btn-xs rounded-lg ${
                        activeYear === y ? "btn-primary" : "btn-ghost border border-base-300"
                      }`}
                    >
                      {y}
                    </button>
                  ))}
                  {years.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setSelectedYear("all")}
                      className={`btn btn-xs rounded-lg ${
                        activeYear === "all" ? "btn-primary" : "btn-ghost border border-base-300"
                      }`}
                    >
                      All Years
                    </button>
                  )}
                </div>

                <div role="tablist" className="tabs tabs-box tabs-xs">
                  <button
                    type="button"
                    role="tab"
                    onClick={() => setViewMode("calendar")}
                    className={`tab ${viewMode === "calendar" ? "tab-active font-semibold" : ""}`}
                  >
                    Calendar
                  </button>
                  <button
                    type="button"
                    role="tab"
                    onClick={() => setViewMode("log")}
                    className={`tab ${viewMode === "log" ? "tab-active font-semibold" : ""}`}
                  >
                    History Log ({logEntries.length})
                  </button>
                </div>
              </div>

              {/* CALENDAR VIEW */}
              {viewMode === "calendar" ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 pb-6">
                  {calendarMonths.map((monthKey) => {
                    const [yStr, mStr] = monthKey.split("-");
                    const y = Number(yStr);
                    const m = Number(mStr);
                    const startIso = `${monthKey}-01`;
                    const endIso = `${monthKey}-${String(daysInMonthUtc(y, m)).padStart(2, "0")}`;
                    const monthWeeks = buildTimelineWeeks(startIso, endIso);

                    let monthWorked = 0;
                    for (const [dt, entry] of entryByDate.entries()) {
                      if (dt.startsWith(`${monthKey}-`) && workedCodes.has(entry.code.toUpperCase())) {
                        monthWorked += 1;
                      }
                    }

                    return (
                      <div
                        key={monthKey}
                        className="rounded-2xl border border-base-300 bg-base-100 shadow-xs overflow-hidden"
                      >
                        <div className="px-3 py-2 bg-base-200/75 border-b border-base-300 flex items-center justify-between">
                          <span className="font-bold text-sm">
                            {formatMonthLabel(monthKey, "long")}
                          </span>
                          <span className="badge badge-sm badge-primary badge-outline font-bold tabular-nums">
                            {monthWorked} worked
                          </span>
                        </div>

                        <div className="p-2">
                          <div className="grid grid-cols-8 gap-1 mb-1 text-center text-[10px] font-semibold uppercase text-base-content/55">
                            <span>Mon</span>
                            <span>Tue</span>
                            <span>Wed</span>
                            <span>Thu</span>
                            <span>Fri</span>
                            <span>Sat</span>
                            <span>Sun</span>
                            <span className="text-base-content/75 font-extrabold">Wk</span>
                          </div>

                          <div className="space-y-1">
                            {monthWeeks.map((week) => {
                              const wkWorked = computeWeekWorkedTotal(week, entryByDate, workedCodes);
                              return (
                                <div key={week.weekKey} className="grid grid-cols-8 gap-1 items-center">
                                  {week.days.map((day) => {
                                    const inMonth = day.monthKey === monthKey;
                                    const entry = entryByDate.get(day.date) ?? null;
                                    const codeDef = entry
                                      ? codesByKey.get(entry.code.toUpperCase())
                                      : null;
                                    const isToday = day.date === history.todayDate;
                                    const dimmed =
                                      filterCode !== null &&
                                      (entry?.code.toUpperCase() ?? null) !== filterCode;

                                    if (!inMonth) {
                                      return (
                                        <div
                                          key={day.date}
                                          className="h-9 rounded-lg bg-base-200/25 flex items-center justify-center text-[10px] text-base-content/20"
                                        >
                                          {day.dayOfMonth}
                                        </div>
                                      );
                                    }

                                    return (
                                      <button
                                        key={day.date}
                                        type="button"
                                        onClick={(e) =>
                                          setPopover({
                                            workDate: day.date,
                                            anchorRect: e.currentTarget.getBoundingClientRect(),
                                          })
                                        }
                                        title={
                                          entry
                                            ? `${day.date} · ${entry.code}${
                                                codeDef ? ` (${codeDef.label})` : ""
                                              }${entry.note ? ` — ${entry.note}` : ""}`
                                            : day.isSunday
                                              ? `${day.date} · Sunday (defaults OFF)`
                                              : `${day.date} — Click to set code`
                                        }
                                        style={
                                          entry
                                            ? {
                                                backgroundColor: codeDef?.color ?? "#64748B",
                                                color: codeDef?.textColor ?? "#FFFFFF",
                                              }
                                            : undefined
                                        }
                                        className={`relative h-9 rounded-lg flex flex-col items-center justify-center leading-none transition-all cursor-pointer active:scale-95 ${
                                          entry
                                            ? "shadow-xs hover:brightness-105"
                                            : day.isSunday
                                              ? "border border-dashed border-base-300 bg-base-200/40 text-base-content/45 hover:bg-base-200"
                                              : "border border-base-200 bg-base-100 hover:bg-base-200/70 text-base-content/75"
                                        } ${
                                          isToday ? "ring-2 ring-primary ring-offset-1 ring-offset-base-100" : ""
                                        } ${dimmed ? "opacity-20" : ""}`}
                                      >
                                        <span className="text-[9px] opacity-75">{day.dayOfMonth}</span>
                                        <span className="text-[11px] font-extrabold mt-0.5">
                                          {entry ? entry.code : day.isSunday ? "OFF" : ""}
                                        </span>
                                        {entry?.note && (
                                          <span className="absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full bg-amber-300 ring-1 ring-black/30" />
                                        )}
                                      </button>
                                    );
                                  })}

                                  {/* Week Worked Total */}
                                  <div
                                    className={`h-9 rounded-lg flex items-center justify-center text-xs font-bold tabular-nums ${
                                      wkWorked >= 6
                                        ? "bg-warning/20 text-warning-content"
                                        : wkWorked >= 4
                                          ? "bg-success/15 text-success"
                                          : wkWorked > 0
                                            ? "bg-base-200/80 text-base-content/80"
                                            : "bg-base-200/40 text-base-content/30 font-normal"
                                    }`}
                                  >
                                    {wkWorked > 0 ? wkWorked : "·"}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                /* TIMELINE LOG VIEW */
                <div className="space-y-2.5 pb-6">
                  <input
                    type="text"
                    value={logSearch}
                    onChange={(e) => setLogSearch(e.target.value)}
                    placeholder="Search dates, codes, or notes..."
                    className="input input-sm input-bordered w-full"
                  />

                  <div className="rounded-2xl border border-base-300 divide-y divide-base-200 overflow-hidden bg-base-100">
                    {logEntries.length === 0 ? (
                      <div className="p-8 text-center text-sm text-base-content/55">
                        No matching history entries.
                      </div>
                    ) : (
                      logEntries.map((entry) => {
                        const def = codesByKey.get(entry.code.toUpperCase());
                        return (
                          <button
                            key={entry.workDate}
                            type="button"
                            onClick={(e) =>
                              setPopover({
                                workDate: entry.workDate,
                                anchorRect: e.currentTarget.getBoundingClientRect(),
                              })
                            }
                            className="w-full px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-base-200/50 text-left transition-colors cursor-pointer"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <span
                                style={{
                                  backgroundColor: def?.color ?? "#64748B",
                                  color: def?.textColor ?? "#FFFFFF",
                                }}
                                className="w-12 text-center py-1 rounded-lg font-extrabold text-xs shrink-0 shadow-xs"
                              >
                                {entry.code}
                              </span>
                              <div className="min-w-0">
                                <div className="text-sm font-semibold">
                                  {formatLongDate(entry.workDate)}
                                </div>
                                <div className="text-xs text-base-content/65 truncate">
                                  {def?.label ?? entry.code}
                                  {entry.note ? ` · ${entry.note}` : ""}
                                </div>
                              </div>
                            </div>
                            <span className="text-xs text-base-content/40 shrink-0">Edit ›</span>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </>
          ) : null}
        </div>
      </div>

      {/* Cell Popover / Bottom Sheet inside Drawer */}
      {popover && displayRow && (
        <CrewScheduleCellPopover
          anchorRect={popover.anchorRect}
          employeeName={displayRow.name}
          workDate={popover.workDate}
          currentEntry={entryByDate.get(popover.workDate) ?? null}
          codes={effectiveCodes}
          onSelect={(code, note) => void handleLocalCellSelect(popover.workDate, code, note)}
          onClose={() => setPopover(null)}
        />
      )}
    </div>
  );
}
