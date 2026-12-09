"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  addDaysIso,
  buildTimelineWeeks,
  buildWorkedCodeSet,
  computeDailyCountsForDate,
  computeMonthBreakdown,
  computeWeekWorkedTotal,
  endOfWeekSundayIso,
  formatMonthLabel,
  hexToRgba,
  startOfWeekMondayIso,
  type CrewRowKind,
  type CrewScheduleBoardPayload,
  type CrewScheduleCodeItem,
  type CrewScheduleEntryItem,
  type CrewScheduleRowItem,
  type CrewScheduleTotalsBreakdown,
  type TimelineWeek,
} from "@/lib/crew-schedule-core";
import CrewScheduleCellPopover from "@/components/crew-schedule/CrewScheduleCellPopover";
import EmployeeHistoryDrawer from "@/components/crew-schedule/EmployeeHistoryDrawer";
import MobileWeekView from "@/components/crew-schedule/MobileWeekView";
import {
  ArchivedRowsModal,
  CodeManagerModal,
  ImportExcelModal,
  RowEditorModal,
} from "@/components/crew-schedule/CrewScheduleModals";

const LEFT_COL_W_DESKTOP = 236;
const LEFT_COL_W_COMPACT = 136;
const DAY_COL_W = 44;
const WK_COL_W = 48;
const WEEK_W = DAY_COL_W * 7 + WK_COL_W; // 356px
const TOTAL_4WK_W = 62;
const TOTAL_MONTH_W = 64;
const TOTAL_ALL_W = 66;
const RIGHT_TOTALS_W_DESKTOP = TOTAL_4WK_W + TOTAL_MONTH_W + TOTAL_ALL_W; // 192px
const OVERSCAN_WEEKS = 3;

type ActivePopover = {
  rowId: string;
  employeeName: string;
  workDate: string;
  anchorRect: DOMRect;
};

function formatBreakdownTitle(
  breakdown: CrewScheduleTotalsBreakdown | undefined,
  codesByKey: ReadonlyMap<string, CrewScheduleCodeItem>,
): string {
  if (!breakdown) return "0 worked days";
  const parts = Object.entries(breakdown.byCode)
    .sort((a, b) => b[1] - a[1])
    .map(([code, cnt]) => {
      const label = codesByKey.get(code)?.label;
      return label ? `${code} (${label}): ${cnt}` : `${code}: ${cnt}`;
    });
  if (parts.length === 0) return "0 recorded days";
  return `${breakdown.worked} worked · ${parts.join(" | ")}`;
}

function getMonthKeyForWeekOffset(weeks: readonly TimelineWeek[], xPx: number): string | null {
  if (weeks.length === 0) return null;
  const clampedX = Math.max(0, Math.min(xPx, weeks.length * WEEK_W - 1));
  const weekIdx = Math.floor(clampedX / WEEK_W);
  const insideWeek = clampedX - weekIdx * WEEK_W;
  const dayIdx = Math.min(6, Math.floor(insideWeek / DAY_COL_W));
  return weeks[weekIdx]?.days[dayIdx]?.monthKey ?? null;
}

export default function CrewScheduleClient({
  initialBoard,
  initialEmployeeId = null,
}: {
  initialBoard: CrewScheduleBoardPayload;
  initialEmployeeId?: string | null;
}) {
  const [codes, setCodes] = useState<CrewScheduleCodeItem[]>(initialBoard.codes);
  const [rows, setRows] = useState<CrewScheduleRowItem[]>(initialBoard.rows);
  const [entries, setEntries] = useState<CrewScheduleEntryItem[]>(initialBoard.entries);
  const [completeTotalsByRow, setCompleteTotalsByRow] = useState<
    Record<string, CrewScheduleTotalsBreakdown>
  >(initialBoard.completeTotalsByRow);
  const [rolling4WeekTotalsByRow, setRolling4WeekTotalsByRow] = useState<
    Record<string, CrewScheduleTotalsBreakdown>
  >(initialBoard.rolling4WeekTotalsByRow);
  const [rollingWindow, setRollingWindow] = useState(initialBoard.rollingWindow);
  const [loadedRange, setLoadedRange] = useState(initialBoard.loadedRange);
  const [todayDate, setTodayDate] = useState(initialBoard.todayDate);

  // Responsive & Individual Employee History state
  const [isMobileScreen, setIsMobileScreen] = useState(false);
  const [viewModePref, setViewModePref] = useState<"auto" | "grid" | "week">("auto");
  const [mobileWeekKey, setMobileWeekKey] = useState<string>(() =>
    startOfWeekMondayIso(initialBoard.todayDate),
  );
  const [showMobileLegend, setShowMobileLegend] = useState(false);
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string | null>(initialEmployeeId);

  const effectiveViewMode: "grid" | "week" =
    viewModePref === "auto" ? (isMobileScreen ? "week" : "grid") : viewModePref;

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 767px)");
    const sync = () => setIsMobileScreen(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  // Sync selected employee ID with ?employee= URL query param for clean deep links
  const openEmployeeHistory = useCallback((id: string | null) => {
    setSelectedEmployeeId(id);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (id) url.searchParams.set("employee", id);
      else url.searchParams.delete("employee");
      window.history.replaceState({}, "", url.toString());
    }
  }, []);

  // UI state
  const [searchQuery, setSearchQuery] = useState("");
  const [highlightCode, setHighlightCode] = useState<string | null>(null);
  const [paintMode, setPaintMode] = useState(false);
  const [paintCode, setPaintCode] = useState<string>("W");
  const [activePopover, setActivePopover] = useState<ActivePopover | null>(null);
  const [viewedMonthKey, setViewedMonthKey] = useState<string>(initialBoard.todayDate.slice(0, 7));
  const [toast, setToast] = useState<{ kind: "info" | "error"; message: string } | null>(null);
  const [loadingRange, setLoadingRange] = useState(false);

  // Modals
  const [rowModal, setRowModal] = useState<
    | { mode: "create"; kind: CrewRowKind }
    | { mode: "edit"; row: CrewScheduleRowItem }
    | null
  >(null);
  const [showCodesModal, setShowCodesModal] = useState(false);
  const [showArchivedModal, setShowArchivedModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);

  // Drag-and-drop state
  const [draggingRowId, setDraggingRowId] = useState<string | null>(null);
  const [dragOverState, setDragOverState] = useState<{
    targetId: string;
    position: "before" | "after";
  } | null>(null);

  // Horizontal scroll virtualization state
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [viewportWidth, setViewportWidth] = useState(1100);
  const didInitialScrollRef = useRef(false);
  const pendingScrollAdjustRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);

  // Drag-to-pan & inertia physics state
  const [isPanning, setIsPanning] = useState(false);
  const inertiaRafRef = useRef<number | null>(null);
  const inertiaVelocityRef = useRef<{ vx: number; vy: number }>({ vx: 0, vy: 0 });
  const suppressClickRef = useRef<boolean>(false);
  const suppressClickTimerRef = useRef<number | null>(null);

  const armClickSuppression = useCallback((durationMs = 180) => {
    suppressClickRef.current = true;
    if (suppressClickTimerRef.current !== null) {
      window.clearTimeout(suppressClickTimerRef.current);
    }
    suppressClickTimerRef.current = window.setTimeout(() => {
      suppressClickRef.current = false;
      suppressClickTimerRef.current = null;
    }, durationMs);
  }, []);

  const stopInertia = useCallback(() => {
    if (inertiaRafRef.current !== null) {
      window.cancelAnimationFrame(inertiaRafRef.current);
      inertiaRafRef.current = null;
    }
    inertiaVelocityRef.current = { vx: 0, vy: 0 };
  }, []);

  const showToast = useCallback((message: string, kind: "info" | "error" = "info") => {
    setToast({ kind, message });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3600);
    return () => clearTimeout(t);
  }, [toast]);

  // Derived lookups
  const codesByKey = useMemo(() => {
    const map = new Map<string, CrewScheduleCodeItem>();
    for (const c of codes) map.set(c.code.toUpperCase(), c);
    return map;
  }, [codes]);

  const activeCodes = useMemo(() => codes.filter((c) => !c.isArchived), [codes]);
  const workedCodes = useMemo(() => buildWorkedCodeSet(codes), [codes]);

  const activeRows = useMemo(
    () => rows.filter((r) => !r.isArchived).sort((a, b) => a.sortOrder - b.sortOrder),
    [rows],
  );
  const archivedRows = useMemo(
    () => rows.filter((r) => r.isArchived && r.kind === "employee"),
    [rows],
  );

  const filteredActiveRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return activeRows;
    return activeRows.filter((r) => r.kind === "divider" || r.name.toLowerCase().includes(q));
  }, [activeRows, searchQuery]);

  const activeEmployeeIds = useMemo(
    () => activeRows.filter((r) => r.kind === "employee").map((r) => r.id),
    [activeRows],
  );
  const allEmployeeRows = useMemo(() => {
    const activeEmps = activeRows.filter((r) => r.kind === "employee");
    return [...activeEmps, ...archivedRows];
  }, [activeRows, archivedRows]);

  const entriesByRow = useMemo(() => {
    const map = new Map<string, Map<string, CrewScheduleEntryItem>>();
    for (const entry of entries) {
      let inner = map.get(entry.rowId);
      if (!inner) {
        inner = new Map<string, CrewScheduleEntryItem>();
        map.set(entry.rowId, inner);
      }
      inner.set(entry.workDate, entry);
    }
    return map;
  }, [entries]);

  const weeks = useMemo(
    () => buildTimelineWeeks(loadedRange.start, loadedRange.end),
    [loadedRange.start, loadedRange.end],
  );

  // Month list inside loaded range for quick jumper pills
  const loadedMonths = useMemo(() => {
    const seen = new Set<string>();
    const list: { monthKey: string; firstWeekIdx: number; firstDayOffsetPx: number }[] = [];
    weeks.forEach((week, wIdx) => {
      week.days.forEach((day, dIdx) => {
        if (!seen.has(day.monthKey)) {
          seen.add(day.monthKey);
          list.push({
            monthKey: day.monthKey,
            firstWeekIdx: wIdx,
            firstDayOffsetPx: wIdx * WEEK_W + dIdx * DAY_COL_W,
          });
        }
      });
    });
    return list;
  }, [weeks]);

  // Measure viewport width
  useEffect(() => {
    if (effectiveViewMode !== "grid") return;
    const el = scrollRef.current;
    if (!el) return;
    const update = () => setViewportWidth(el.clientWidth || 1100);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [effectiveViewMode, activeRows.length]);

  const compactGrid = isMobileScreen || viewportWidth < 720;
  const leftColW = compactGrid ? LEFT_COL_W_COMPACT : LEFT_COL_W_DESKTOP;
  const rightTotalsW = compactGrid ? 0 : RIGHT_TOTALS_W_DESKTOP;
  const timelineViewportWidth = Math.max(180, viewportWidth - leftColW - rightTotalsW);

  const scrollToDate = useCallback(
    (isoDate: string, align: "start" | "recent" = "start", smooth = true) => {
      stopInertia();
      const el = scrollRef.current;
      if (!el || weeks.length === 0) return;
      const monday = startOfWeekMondayIso(isoDate);
      const wIdx = weeks.findIndex((w) => w.weekKey === monday);
      if (wIdx === -1) return;
      const dayIdx = weeks[wIdx].days.findIndex((d) => d.date === isoDate);
      const targetPx = wIdx * WEEK_W + Math.max(0, dayIdx) * DAY_COL_W;
      const desiredLeft =
        align === "recent"
          ? Math.max(0, targetPx - Math.max(DAY_COL_W * 2, timelineViewportWidth - WEEK_W * 1.25))
          : Math.max(0, targetPx - DAY_COL_W);
      el.scrollTo({ left: desiredLeft, behavior: smooth ? "smooth" : "auto" });
      setScrollLeft(desiredLeft);
      const mk = getMonthKeyForWeekOffset(weeks, desiredLeft + timelineViewportWidth * 0.5);
      if (mk) setViewedMonthKey(mk);
    },
    [stopInertia, timelineViewportWidth, weeks],
  );

  // Initial scroll to Today (or active mobile week) when grid mounts
  useLayoutEffect(() => {
    if (effectiveViewMode !== "grid") {
      didInitialScrollRef.current = false;
      return;
    }
    if (didInitialScrollRef.current || weeks.length === 0) return;
    didInitialScrollRef.current = true;
    scrollToDate(todayDate, "recent", false);
  }, [effectiveViewMode, scrollToDate, todayDate, weeks.length]);

  // Preserve horizontal scroll position when prepending earlier weeks
  useLayoutEffect(() => {
    if (pendingScrollAdjustRef.current !== null && scrollRef.current) {
      const delta = pendingScrollAdjustRef.current;
      pendingScrollAdjustRef.current = null;
      scrollRef.current.scrollLeft += delta;
      setScrollLeft(scrollRef.current.scrollLeft);
    }
  }, [loadedRange.start]);

  const handleScroll = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      const el = scrollRef.current;
      if (!el) return;
      const sl = el.scrollLeft;
      setScrollLeft(sl);
      const centerX = sl + Math.max(80, (el.clientWidth - leftColW - rightTotalsW) * 0.55);
      const mk = getMonthKeyForWeekOffset(weeks, centerX);
      if (mk) setViewedMonthKey(mk);
      setActivePopover(null);
    });
  }, [leftColW, rightTotalsW, weeks]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
      }
      stopInertia();
    };
  }, [stopInertia]);

  const startInertiaCoast = useCallback(
    (initialVx: number, initialVy: number) => {
      stopInertia();
      const el = scrollRef.current;
      if (!el) return;

      let vx = initialVx;
      let vy = initialVy;
      let lastTs = performance.now();
      const DECAY_TAU_MS = 320; // Smooth, weighted macOS/iOS-style momentum decay
      const MIN_SPEED = 0.025;

      inertiaVelocityRef.current = { vx, vy };

      const step = (now: number) => {
        const dt = Math.min(48, Math.max(1, now - lastTs));
        lastTs = now;

        const prevLeft = el.scrollLeft;
        const prevTop = el.scrollTop;
        el.scrollLeft = prevLeft + vx * dt;
        el.scrollTop = prevTop + vy * dt;

        // Zero velocity on any axis that hit its scroll boundary
        if (Math.abs(el.scrollLeft - prevLeft) < 0.05) vx = 0;
        if (Math.abs(el.scrollTop - prevTop) < 0.05) vy = 0;

        const decay = Math.exp(-dt / DECAY_TAU_MS);
        vx *= decay;
        vy *= decay;
        inertiaVelocityRef.current = { vx, vy };

        if (Math.hypot(vx, vy) < MIN_SPEED) {
          inertiaRafRef.current = null;
          inertiaVelocityRef.current = { vx: 0, vy: 0 };
          return;
        }
        inertiaRafRef.current = window.requestAnimationFrame(step);
      };

      inertiaRafRef.current = window.requestAnimationFrame(step);
    },
    [stopInertia],
  );

  const handleGridPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      // Only handle primary mouse/pen drags (touch uses native browser inertia)
      if (e.button !== 0 || e.pointerType === "touch") return;
      const target = e.target as HTMLElement | null;
      if (
        target?.closest('[data-no-pan="true"], [draggable="true"], input, textarea, select')
      ) {
        return;
      }

      const el = scrollRef.current;
      if (!el) return;

      // Catching a fast-coasting grid stops momentum without accidentally opening a cell
      const coastSpeed = Math.hypot(
        inertiaVelocityRef.current.vx,
        inertiaVelocityRef.current.vy,
      );
      if (coastSpeed > 0.18) {
        armClickSuppression(220);
      }
      stopInertia();

      const startX = e.clientX;
      const startY = e.clientY;
      const startScrollLeft = el.scrollLeft;
      const startScrollTop = el.scrollTop;
      let lastX = startX;
      let lastY = startY;
      let lastTime = performance.now();
      let vx = 0;
      let vy = 0;
      let moved = false;
      const DRAG_THRESHOLD_PX = 5;
      const MAX_VELOCITY = 4.5;

      const onMove = (ev: PointerEvent) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;

        if (!moved) {
          if (Math.hypot(dx, dy) <= DRAG_THRESHOLD_PX) return;
          moved = true;
          setIsPanning(true);
          setActivePopover(null);
          lastX = ev.clientX;
          lastY = ev.clientY;
          lastTime = performance.now();
        }

        ev.preventDefault();
        el.scrollLeft = startScrollLeft - dx;
        el.scrollTop = startScrollTop - dy;

        const now = performance.now();
        const dt = now - lastTime;
        if (dt > 0 && dt < 120) {
          const instVx = Math.max(-MAX_VELOCITY, Math.min(MAX_VELOCITY, -(ev.clientX - lastX) / dt));
          const instVy = Math.max(-MAX_VELOCITY, Math.min(MAX_VELOCITY, -(ev.clientY - lastY) / dt));
          vx = vx * 0.42 + instVx * 0.58;
          vy = vy * 0.42 + instVy * 0.58;
        }
        lastX = ev.clientX;
        lastY = ev.clientY;
        lastTime = now;
      };

      const finish = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        setIsPanning(false);

        if (moved) {
          armClickSuppression(180);
          const staleMs = performance.now() - lastTime;
          if (staleMs < 90 && Math.hypot(vx, vy) > 0.08) {
            startInertiaCoast(vx, vy);
          }
        }
      };

      window.addEventListener("pointermove", onMove, { passive: false });
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", finish);
    },
    [armClickSuppression, startInertiaCoast, stopInertia],
  );

  // Visible week slice for smooth virtualization
  const totalTimelineW = weeks.length * WEEK_W;
  const totalBoardW = leftColW + totalTimelineW + rightTotalsW;
  const startWeekIdx = Math.max(0, Math.floor(scrollLeft / WEEK_W) - OVERSCAN_WEEKS);
  const endWeekIdx = Math.min(
    weeks.length,
    Math.ceil((scrollLeft + timelineViewportWidth) / WEEK_W) + OVERSCAN_WEEKS,
  );
  const visibleWeeks = useMemo(
    () => weeks.slice(startWeekIdx, endWeekIdx),
    [weeks, startWeekIdx, endWeekIdx],
  );
  const leftSpacerW = startWeekIdx * WEEK_W;
  const rightSpacerW = Math.max(0, (weeks.length - endWeekIdx) * WEEK_W);

  // Month spans across the currently visible weeks (for sticky top month header)
  const visibleMonthSpans = useMemo(() => {
    const spans: { key: string; monthKey: string; widthPx: number }[] = [];
    for (const week of visibleWeeks) {
      for (const day of week.days) {
        const last = spans[spans.length - 1];
        if (last && last.monthKey === day.monthKey) {
          last.widthPx += DAY_COL_W;
        } else {
          spans.push({
            key: `${day.monthKey}-${spans.length}`,
            monthKey: day.monthKey,
            widthPx: DAY_COL_W,
          });
        }
      }
      // Attach the Wk column width to the month of Sunday (the week's ending day)
      const last = spans[spans.length - 1];
      if (last) last.widthPx += WK_COL_W;
    }
    return spans;
  }, [visibleWeeks]);

  // Reload board for a given range
  const fetchBoard = useCallback(
    async (rangeStart: string, rangeEnd: string, prependWeeksDeltaPx?: number) => {
      setLoadingRange(true);
      try {
        const params = new URLSearchParams({ start: rangeStart, end: rangeEnd });
        const res = await fetch(`/api/crew-schedule?${params.toString()}`);
        const json = await res.json();
        if (!res.ok || !json.ok) {
          throw new Error(json.error || "Failed to load schedule.");
        }
        if (prependWeeksDeltaPx) {
          pendingScrollAdjustRef.current = prependWeeksDeltaPx;
        }
        setCodes(json.codes);
        setRows(json.rows);
        setEntries(json.entries);
        setCompleteTotalsByRow(json.completeTotalsByRow);
        setRolling4WeekTotalsByRow(json.rolling4WeekTotalsByRow);
        setRollingWindow(json.rollingWindow);
        setLoadedRange(json.loadedRange);
        setTodayDate(json.todayDate);
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to load range.", "error");
      } finally {
        setLoadingRange(false);
      }
    },
    [showToast],
  );

  const extendEarlier = () => {
    const newStart = startOfWeekMondayIso(addDaysIso(loadedRange.start, -91));
    const addedWeeks = Math.round(
      (Date.parse(loadedRange.start) - Date.parse(newStart)) / (7 * 86400_000),
    );
    void fetchBoard(newStart, loadedRange.end, Math.max(0, addedWeeks) * WEEK_W);
  };

  const extendLater = () => {
    const newEnd = endOfWeekSundayIso(addDaysIso(loadedRange.end, 91));
    void fetchBoard(loadedRange.start, newEnd);
  };

  // Optimistic + server-synced cell save
  const saveCell = useCallback(
    async (rowId: string, workDate: string, nextCode: string | null, nextNote?: string | null) => {
      const prevEntries = entries;
      const prevComplete = completeTotalsByRow;
      const prevRolling = rolling4WeekTotalsByRow;

      const existing = entriesByRow.get(rowId)?.get(workDate) ?? null;
      const oldCode = existing?.code ?? null;

      // Optimistically update entries
      setEntries((curr) => {
        const filtered = curr.filter((e) => !(e.rowId === rowId && e.workDate === workDate));
        if (!nextCode) return filtered;
        return [
          ...filtered,
          {
            rowId,
            workDate,
            code: nextCode,
            note: nextNote !== undefined ? nextNote : (existing?.note ?? null),
          },
        ];
      });

      // Optimistically adjust complete & rolling totals
      const adjustMap = (
        prev: Record<string, CrewScheduleTotalsBreakdown>,
      ): Record<string, CrewScheduleTotalsBreakdown> => {
        const base = prev[rowId] ?? { worked: 0, byCode: {} };
        const nextByCode = { ...base.byCode };
        let nextWorked = base.worked;

        if (oldCode) {
          const prevCnt = nextByCode[oldCode] ?? 0;
          if (prevCnt <= 1) delete nextByCode[oldCode];
          else nextByCode[oldCode] = prevCnt - 1;
          if (workedCodes.has(oldCode)) nextWorked = Math.max(0, nextWorked - 1);
        }
        if (nextCode) {
          nextByCode[nextCode] = (nextByCode[nextCode] ?? 0) + 1;
          if (workedCodes.has(nextCode)) nextWorked += 1;
        }
        return { ...prev, [rowId]: { worked: nextWorked, byCode: nextByCode } };
      };

      setCompleteTotalsByRow(adjustMap);
      if (workDate >= rollingWindow.start && workDate <= rollingWindow.end) {
        setRolling4WeekTotalsByRow(adjustMap);
      }

      try {
        const res = await fetch("/api/crew-schedule/entry", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            rowId,
            workDate,
            code: nextCode,
            ...(nextNote !== undefined ? { note: nextNote } : {}),
          }),
        });
        const json = await res.json();
        if (!res.ok || !json.ok) {
          throw new Error(json.error || "Failed to save cell.");
        }
        setCompleteTotalsByRow((prev) => ({ ...prev, [rowId]: json.completeTotal }));
        setRolling4WeekTotalsByRow((prev) => ({ ...prev, [rowId]: json.rolling4WeekTotal }));
      } catch (err) {
        setEntries(prevEntries);
        setCompleteTotalsByRow(prevComplete);
        setRolling4WeekTotalsByRow(prevRolling);
        showToast(err instanceof Error ? err.message : "Failed to save change.", "error");
      }
    },
    [
      completeTotalsByRow,
      entries,
      entriesByRow,
      rolling4WeekTotalsByRow,
      rollingWindow.end,
      rollingWindow.start,
      showToast,
      workedCodes,
    ],
  );

  // Row CRUD
  const handleSaveRowModal = async (payload: {
    kind: CrewRowKind;
    name: string;
    accentColor: string | null;
  }) => {
    if (!rowModal) return;
    if (rowModal.mode === "create") {
      const res = await fetch("/api/crew-schedule/rows", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "Failed to add row.");
      setRows((prev) => [...prev, json.row]);
      showToast(`Added ${payload.kind === "divider" ? "divider" : "employee"} "${payload.name}"`);
    } else {
      const res = await fetch(`/api/crew-schedule/rows/${rowModal.row.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: payload.name, accentColor: payload.accentColor }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "Failed to update row.");
      setRows((prev) => prev.map((r) => (r.id === json.row.id ? json.row : r)));
      showToast(`Updated "${payload.name}"`);
    }
  };

  const handleArchiveRow = async (row: CrewScheduleRowItem) => {
    if (row.kind === "divider") {
      const res = await fetch(`/api/crew-schedule/rows/${row.id}`, { method: "DELETE" });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        showToast(json.error || "Failed to remove divider.", "error");
        return;
      }
      setRows((prev) => prev.filter((r) => r.id !== row.id));
      showToast(`Removed divider "${row.name}"`);
      return;
    }

    const res = await fetch(`/api/crew-schedule/rows/${row.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isArchived: true }),
    });
    const json = await res.json();
    if (!res.ok || !json.ok) {
      showToast(json.error || "Failed to archive employee.", "error");
      return;
    }
    setRows((prev) => prev.map((r) => (r.id === row.id ? json.row : r)));
    showToast(`Archived "${row.name}" (history preserved)`);
  };

  const handleRestoreRow = async (id: string) => {
    const res = await fetch(`/api/crew-schedule/rows/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isArchived: false }),
    });
    const json = await res.json();
    if (!res.ok || !json.ok) {
      showToast(json.error || "Failed to restore employee.", "error");
      return;
    }
    setRows((prev) => prev.map((r) => (r.id === id ? json.row : r)));
    showToast(`Restored "${json.row.name}" to active roster`);
  };

  const handlePermanentDeleteRow = async (id: string) => {
    const res = await fetch(`/api/crew-schedule/rows/${id}`, { method: "DELETE" });
    const json = await res.json();
    if (!res.ok || !json.ok) {
      showToast(json.error || "Failed to delete employee.", "error");
      return;
    }
    setRows((prev) => prev.filter((r) => r.id !== id));
    setEntries((prev) => prev.filter((e) => e.rowId !== id));
    showToast("Deleted employee record");
  };

  // Drag-and-drop reordering
  const commitReorder = async (sourceId: string, targetId: string, position: "before" | "after") => {
    if (sourceId === targetId) return;
    const currentOrdered = [...activeRows];
    const fromIdx = currentOrdered.findIndex((r) => r.id === sourceId);
    const targetIdx = currentOrdered.findIndex((r) => r.id === targetId);
    if (fromIdx === -1 || targetIdx === -1) return;

    const [moved] = currentOrdered.splice(fromIdx, 1);
    const adjustedTargetIdx = currentOrdered.findIndex((r) => r.id === targetId);
    const insertIdx = position === "before" ? adjustedTargetIdx : adjustedTargetIdx + 1;
    currentOrdered.splice(insertIdx, 0, moved);

    const orderedIds = currentOrdered.map((r) => r.id);
    const orderLookup = new Map<string, number>();
    orderedIds.forEach((id, i) => orderLookup.set(id, (i + 1) * 10));

    const prevRows = rows;
    setRows((curr) =>
      curr.map((r) => (orderLookup.has(r.id) ? { ...r, sortOrder: orderLookup.get(r.id)! } : r)),
    );

    try {
      const res = await fetch("/api/crew-schedule/rows/reorder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderedIds }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "Failed to save order.");
    } catch (err) {
      setRows(prevRows);
      showToast(err instanceof Error ? err.message : "Failed to save row order.", "error");
    }
  };

  // Touch-friendly 1-step move up/down for Mobile Week View
  const handleMoveRow = (rowId: string, direction: "up" | "down") => {
    const idx = activeRows.findIndex((r) => r.id === rowId);
    if (idx === -1) return;
    const neighborIdx = direction === "up" ? idx - 1 : idx + 1;
    if (neighborIdx < 0 || neighborIdx >= activeRows.length) return;
    const neighbor = activeRows[neighborIdx];
    void commitReorder(rowId, neighbor.id, direction === "up" ? "before" : "after");
  };

  // Active week for Mobile Week View (falls back gracefully to nearest loaded week)
  const activeMobileWeek = useMemo(() => {
    const found = weeks.find((w) => w.weekKey === mobileWeekKey);
    if (found) return found;
    return buildTimelineWeeks(mobileWeekKey, mobileWeekKey)[0];
  }, [mobileWeekKey, weeks]);

  const stepMobileWeek = (deltaWeeks: number) => {
    const nextMonday = addDaysIso(mobileWeekKey, deltaWeeks * 7);
    setMobileWeekKey(nextMonday);
    const nextMidMonth = addDaysIso(nextMonday, 3).slice(0, 7);
    setViewedMonthKey(nextMidMonth);
    if (nextMonday < loadedRange.start) {
      const newStart = startOfWeekMondayIso(addDaysIso(nextMonday, -84));
      void fetchBoard(newStart, loadedRange.end);
    } else if (addDaysIso(nextMonday, 6) > loadedRange.end) {
      const newEnd = endOfWeekSundayIso(addDaysIso(nextMonday, 90));
      void fetchBoard(loadedRange.start, newEnd);
    }
  };

  // Code config CRUD
  const handleCreateCode = async (payload: {
    code: string;
    label: string;
    color: string;
    textColor: string;
    countsAsWorked: boolean;
  }) => {
    const res = await fetch("/api/crew-schedule/codes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const json = await res.json();
    if (!res.ok || !json.ok) throw new Error(json.error || "Failed to create code.");
    setCodes((prev) => [...prev, json.code].sort((a, b) => a.sortOrder - b.sortOrder));
    showToast(`Added code "${json.code.code}"`);
  };

  const handleUpdateCode = async (
    codeKey: string,
    payload: {
      label?: string;
      color?: string;
      textColor?: string;
      countsAsWorked?: boolean;
      isArchived?: boolean;
    },
  ) => {
    const res = await fetch(`/api/crew-schedule/codes/${encodeURIComponent(codeKey)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const json = await res.json();
    if (!res.ok || !json.ok) throw new Error(json.error || "Failed to update code.");
    setCodes((prev) => prev.map((c) => (c.code === codeKey ? json.code : c)));
    // If countsAsWorked changed, refresh server-computed totals
    if (payload.countsAsWorked !== undefined) {
      await fetchBoard(loadedRange.start, loadedRange.end);
    }
  };

  // Grand totals for bottom sticky footer (across active employees)
  const rightGrandTotals = useMemo(() => {
    let sum4Wk = 0;
    let sumMonth = 0;
    let sumComplete = 0;
    for (const id of activeEmployeeIds) {
      sum4Wk += rolling4WeekTotalsByRow[id]?.worked ?? 0;
      sumMonth += computeMonthBreakdown(entriesByRow.get(id), viewedMonthKey, workedCodes).worked;
      sumComplete += completeTotalsByRow[id]?.worked ?? 0;
    }
    return { sum4Wk, sumMonth, sumComplete };
  }, [
    activeEmployeeIds,
    completeTotalsByRow,
    entriesByRow,
    rolling4WeekTotalsByRow,
    viewedMonthKey,
    workedCodes,
  ]);

  // Precompute daily counts for visible weeks (bottom footer)
  const visibleDailyCounts = useMemo(() => {
    const map = new Map<string, CrewScheduleTotalsBreakdown>();
    for (const week of visibleWeeks) {
      for (const day of week.days) {
        map.set(
          day.date,
          computeDailyCountsForDate(day.date, activeEmployeeIds, entriesByRow, workedCodes),
        );
      }
    }
    return map;
  }, [activeEmployeeIds, entriesByRow, visibleWeeks, workedCodes]);

  const handleCellClick = (
    e: React.MouseEvent<HTMLButtonElement>,
    row: CrewScheduleRowItem,
    workDate: string,
  ) => {
    if (suppressClickRef.current) return;
    if (paintMode) {
      const current = entriesByRow.get(row.id)?.get(workDate);
      const next = current?.code === paintCode ? null : paintCode;
      void saveCell(row.id, workDate, next);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    setActivePopover({
      rowId: row.id,
      employeeName: row.name,
      workDate,
      anchorRect: rect,
    });
  };

  // Escape cancels paint mode
  useEffect(() => {
    if (!paintMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPaintMode(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [paintMode]);

  return (
    <div className="flex flex-col gap-2.5 sm:gap-3 flex-1 min-h-0">
      {/* Top Header + Action Strip */}
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight truncate">
                Crew Schedule
              </h1>
              <span className="badge badge-sm sm:badge-md badge-primary badge-outline font-semibold shrink-0">
                {formatMonthLabel(viewedMonthKey, isMobileScreen ? "short" : "long")}
              </span>
              {loadingRange && <span className="loading loading-spinner loading-xs text-primary" />}
            </div>
            <p className="text-xs text-base-content/65 mt-0.5 hidden sm:block">
              Click a name for full employee history · Click any square to pick a code · Drag grid to pan · Drag{" "}
              <span className="font-mono">⋮⋮</span> to reorder
            </p>
          </div>

          {/* Grid / Week View Switcher (visible on mobile right in header) */}
          <div role="tablist" className="tabs tabs-box tabs-xs shrink-0 sm:hidden">
            <button
              type="button"
              role="tab"
              onClick={() => setViewModePref("week")}
              className={`tab ${effectiveViewMode === "week" ? "tab-active font-semibold" : ""}`}
            >
              Week
            </button>
            <button
              type="button"
              role="tab"
              onClick={() => setViewModePref("grid")}
              className={`tab ${effectiveViewMode === "grid" ? "tab-active font-semibold" : ""}`}
            >
              Grid
            </button>
          </div>
        </div>

        {/* Actions & Search Row */}
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative flex-1 sm:flex-initial">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter crew..."
              className="input input-sm input-bordered w-full sm:w-44 pr-7 text-xs"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-base-content/50 hover:text-base-content"
              >
                ✕
              </button>
            )}
          </div>

          {/* Desktop Grid / Week Switcher */}
          <div role="tablist" className="tabs tabs-box tabs-xs hidden sm:inline-flex">
            <button
              type="button"
              role="tab"
              onClick={() => setViewModePref("grid")}
              className={`tab ${effectiveViewMode === "grid" ? "tab-active font-semibold" : ""}`}
            >
              Timeline
            </button>
            <button
              type="button"
              role="tab"
              onClick={() => setViewModePref("week")}
              className={`tab ${effectiveViewMode === "week" ? "tab-active font-semibold" : ""}`}
            >
              Week Cards
            </button>
          </div>

          <button
            type="button"
            onClick={() => setRowModal({ mode: "create", kind: "employee" })}
            className="btn btn-sm btn-primary shrink-0"
          >
            + <span className="hidden xs:inline">Employee</span>
            <span className="xs:hidden">Crew</span>
          </button>

          {/* Desktop action buttons */}
          <button
            type="button"
            onClick={() => setRowModal({ mode: "create", kind: "divider" })}
            className="btn btn-sm btn-outline hidden md:inline-flex"
          >
            + Divider
          </button>
          <button
            type="button"
            onClick={() => setShowCodesModal(true)}
            className="btn btn-sm btn-ghost border border-base-300 hidden md:inline-flex"
          >
            Codes
          </button>
          <button
            type="button"
            onClick={() => setShowArchivedModal(true)}
            className="btn btn-sm btn-ghost border border-base-300 hidden md:inline-flex"
          >
            Archived{archivedRows.length > 0 ? ` (${archivedRows.length})` : ""}
          </button>
          <button
            type="button"
            onClick={() => setShowImportModal(true)}
            className="btn btn-sm btn-ghost border border-base-300 hidden md:inline-flex"
          >
            Import .xlsx
          </button>

          {/* Compact mobile overflow menu for secondary actions */}
          <div className="dropdown dropdown-end md:hidden">
            <button
              type="button"
              tabIndex={0}
              className="btn btn-sm btn-ghost border border-base-300 px-2.5"
              aria-label="More options"
            >
              ⋯
            </button>
            <ul
              tabIndex={0}
              className="dropdown-content menu bg-base-100 rounded-2xl z-40 w-52 p-2 shadow-xl border border-base-300 mt-1"
            >
              <li>
                <button
                  type="button"
                  onClick={() => setShowMobileLegend((v) => !v)}
                >
                  {showMobileLegend ? "Hide Legend & Quick Paint" : "Show Legend & Quick Paint"}
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => setRowModal({ mode: "create", kind: "divider" })}
                >
                  + Add Section Divider
                </button>
              </li>
              <li>
                <button type="button" onClick={() => setShowCodesModal(true)}>
                  Configure Codes
                </button>
              </li>
              <li>
                <button type="button" onClick={() => setShowArchivedModal(true)}>
                  Archived Crew ({archivedRows.length})
                </button>
              </li>
              <li>
                <button type="button" onClick={() => setShowImportModal(true)}>
                  Import Excel (.xlsx)
                </button>
              </li>
            </ul>
          </div>
        </div>
      </div>

      {/* Interactive Legend + Quick-Paint + Month Jump Bar (compact collapsible on mobile) */}
      <div
        className={`rounded-2xl bg-base-100 border border-base-300 shadow-sm px-3 py-2 flex-col gap-2 ${
          effectiveViewMode === "week" && isMobileScreen && !showMobileLegend
            ? "hidden"
            : "flex"
        }`}
      >
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 sm:flex-wrap">
          <button
            type="button"
            onClick={() => setPaintMode((v) => !v)}
            className={`btn btn-xs rounded-full gap-1 shrink-0 ${
              paintMode ? "btn-secondary shadow-sm" : "btn-ghost border border-base-300"
            }`}
            title="Quick-Paint mode lets you stamp cells with one click instead of opening the pop-out"
          >
            <span>🖌</span>
            <span>{paintMode ? `Painting: ${paintCode}` : "Quick Paint"}</span>
          </button>

          <span className="text-base-content/25 mx-0.5 shrink-0">|</span>

          {activeCodes.map((c) => {
            const isActivePaint = paintMode && paintCode === c.code;
            const isHighlighted = !paintMode && highlightCode === c.code;
            return (
              <button
                key={c.code}
                type="button"
                onClick={() => {
                  if (paintMode) {
                    setPaintCode(c.code);
                  } else {
                    setHighlightCode((curr) => (curr === c.code ? null : c.code));
                  }
                }}
                title={
                  paintMode
                    ? `Select ${c.code} (${c.label}) brush`
                    : `${c.label} · ${c.countsAsWorked ? "Counts as Worked" : "Non-Worked"} (Click to highlight)`
                }
                className={`inline-flex items-center gap-1.5 rounded-full pl-1 pr-2.5 py-0.5 text-xs border transition-all cursor-pointer shrink-0 ${
                  isActivePaint || isHighlighted
                    ? "border-base-content bg-base-200 ring-1 ring-base-content/40 shadow-sm scale-[1.03]"
                    : "border-base-300/80 bg-base-100 hover:bg-base-200/70"
                }`}
              >
                <span
                  style={{ backgroundColor: c.color, color: c.textColor }}
                  className="px-1.5 py-0.5 rounded-full font-extrabold text-[10px] leading-none tracking-wide"
                >
                  {c.code}
                </span>
                <span className="font-medium text-base-content/80 text-[11px]">{c.label}</span>
                {c.countsAsWorked && (
                  <span
                    className="w-1.5 h-1.5 rounded-full bg-success/80"
                    title="Counts as worked"
                  />
                )}
              </button>
            );
          })}

          {highlightCode && !paintMode && (
            <button
              type="button"
              onClick={() => setHighlightCode(null)}
              className="btn btn-xs btn-ghost text-base-content/60 ml-1 shrink-0"
            >
              Clear highlight
            </button>
          )}
        </div>

        {/* Timeline Jump Bar */}
        {effectiveViewMode === "grid" && (
          <div className="flex items-center gap-1.5 overflow-x-auto pt-1 border-t border-base-200">
            <button
              type="button"
              disabled={loadingRange}
              onClick={extendEarlier}
              className="btn btn-xs btn-ghost border border-base-300 shrink-0"
            >
              ← Earlier
            </button>
            <button
              type="button"
              onClick={() => scrollToDate(todayDate, "recent", true)}
              className="btn btn-xs btn-primary btn-soft shrink-0 font-semibold"
            >
              Today
            </button>

            <div className="flex items-center gap-1 overflow-x-auto">
              {loadedMonths.map((m) => {
                const active = m.monthKey === viewedMonthKey;
                const isJan = m.monthKey.endsWith("-01");
                return (
                  <button
                    key={m.monthKey}
                    type="button"
                    onClick={() => {
                      stopInertia();
                      const el = scrollRef.current;
                      if (!el) return;
                      const left = Math.max(0, m.firstDayOffsetPx - 12);
                      el.scrollTo({ left, behavior: "smooth" });
                      setViewedMonthKey(m.monthKey);
                    }}
                    className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-all shrink-0 cursor-pointer ${
                      active
                        ? "bg-primary text-primary-content shadow-sm"
                        : "hover:bg-base-200 text-base-content/70"
                    }`}
                  >
                    {formatMonthLabel(m.monthKey, "short")}
                    {isJan ? ` '${m.monthKey.slice(2, 4)}` : ""}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              disabled={loadingRange}
              onClick={extendLater}
              className="btn btn-xs btn-ghost border border-base-300 shrink-0 ml-auto"
            >
              Later →
            </button>
          </div>
        )}
      </div>

      {/* Toast Notification */}
      {toast && (
        <div className="toast toast-end toast-bottom z-50">
          <div
            className={`alert py-2.5 px-4 shadow-lg text-sm ${
              toast.kind === "error" ? "alert-error" : "alert-info"
            }`}
          >
            <span>{toast.message}</span>
          </div>
        </div>
      )}

      {/* Main Board: Week Cards (Mobile Default) OR Virtualized Scrolling Timeline Grid */}
      {activeRows.length > 0 && effectiveViewMode === "week" ? (
        <MobileWeekView
          week={activeMobileWeek}
          todayDate={todayDate}
          activeRows={activeRows}
          filteredRows={filteredActiveRows}
          activeEmployeeIds={activeEmployeeIds}
          entriesByRow={entriesByRow}
          codesByKey={codesByKey}
          workedCodes={workedCodes}
          completeTotalsByRow={completeTotalsByRow}
          rolling4WeekTotalsByRow={rolling4WeekTotalsByRow}
          highlightCode={highlightCode}
          onPrevWeek={() => stepMobileWeek(-1)}
          onNextWeek={() => stepMobileWeek(1)}
          onJumpToday={() => {
            const mon = startOfWeekMondayIso(todayDate);
            setMobileWeekKey(mon);
            setViewedMonthKey(todayDate.slice(0, 7));
          }}
          onCellTap={handleCellClick}
          onOpenEmployee={(id) => openEmployeeHistory(id)}
          onEditRow={(r) => setRowModal({ mode: "edit", row: r })}
          onArchiveRow={(r) => void handleArchiveRow(r)}
          onMoveRow={handleMoveRow}
        />
      ) : (
      <div className="rounded-2xl bg-base-100 border border-base-300 shadow-sm overflow-hidden flex-1 flex flex-col min-h-[420px]">
        {activeRows.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center p-10 text-center gap-4">
            <div className="w-14 h-14 rounded-2xl bg-primary/10 text-primary flex items-center justify-center text-2xl font-bold">
              📅
            </div>
            <div>
              <h2 className="text-lg font-bold">No Crew Added Yet</h2>
              <p className="text-sm text-base-content/65 max-w-md mt-1">
                Import your existing <span className="font-mono">Weekly2026.xlsx</span> spreadsheet to populate the entire year instantly, or add your first employee manually.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => setShowImportModal(true)}
                className="btn btn-primary"
              >
                Import Weekly2026.xlsx
              </button>
              <button
                type="button"
                onClick={() => setRowModal({ mode: "create", kind: "employee" })}
                className="btn btn-outline"
              >
                + Add First Employee
              </button>
            </div>
          </div>
        ) : (
          <div
            ref={scrollRef}
            onScroll={handleScroll}
            onWheel={stopInertia}
            onPointerDown={handleGridPointerDown}
            onClickCapture={(e) => {
              if (suppressClickRef.current) {
                e.preventDefault();
                e.stopPropagation();
              }
            }}
            className={`flex-1 overflow-auto relative max-h-[calc(100vh-250px)] select-none ${
              isPanning ? "cursor-grabbing" : "cursor-grab"
            }`}
          >
            <div style={{ width: totalBoardW }} className="relative">
              {/* STICKY HEADER (Month Band + Day Band) */}
              <div className="sticky top-0 z-30 bg-base-100 border-b-2 border-base-300 shadow-xs">
                {/* Row 1: Month Banners */}
                <div className="flex items-stretch h-7 border-b border-base-200">
                  <div
                    style={{ width: leftColW }}
                    className="sticky left-0 z-40 shrink-0 bg-base-200/95 backdrop-blur px-2.5 sm:px-3 flex items-center justify-between border-r border-base-300 text-[10px] font-bold uppercase tracking-wider text-base-content/60"
                  >
                    <span>Crew ({activeEmployeeIds.length})</span>
                    {!compactGrid && (
                      <span className="font-normal normal-case opacity-70">Drag ⋮⋮</span>
                    )}
                  </div>

                  {leftSpacerW > 0 && <div style={{ width: leftSpacerW }} className="shrink-0" />}

                  {visibleMonthSpans.map((span) => (
                    <div
                      key={span.key}
                      style={{ width: span.widthPx }}
                      className="shrink-0 px-2.5 flex items-center text-[11px] font-bold tracking-wide text-base-content/80 bg-base-200/60 border-l border-base-300 first:border-l-0 overflow-hidden"
                    >
                      <span
                        style={{ left: leftColW + 8 }}
                        className="sticky whitespace-nowrap"
                      >
                        {formatMonthLabel(span.monthKey, "long")}
                      </span>
                    </div>
                  ))}

                  {rightSpacerW > 0 && <div style={{ width: rightSpacerW }} className="shrink-0" />}

                  {!compactGrid && (
                    <div
                      style={{ width: rightTotalsW }}
                      className="sticky right-0 z-40 shrink-0 bg-base-200/95 backdrop-blur border-l-2 border-base-300 flex items-center justify-center text-[10px] font-bold uppercase tracking-wider text-base-content/65"
                    >
                      Worked Totals
                    </div>
                  )}
                </div>

                {/* Row 2: Weekday + Date Numbers + Dedicated Wk Column */}
                <div className="flex items-stretch h-12">
                  <div
                    style={{ width: leftColW }}
                    className="sticky left-0 z-40 shrink-0 bg-base-100 px-2.5 sm:px-3 flex items-center text-xs font-semibold text-base-content/75 border-r border-base-300"
                  >
                    {compactGrid ? "Employee" : "Employee Name"}
                  </div>

                  {leftSpacerW > 0 && <div style={{ width: leftSpacerW }} className="shrink-0" />}

                  {visibleWeeks.map((week) => (
                    <div key={week.weekKey} className="flex items-stretch shrink-0">
                      {week.days.map((day) => {
                        const isToday = day.date === todayDate;
                        return (
                          <div
                            key={day.date}
                            style={{ width: DAY_COL_W }}
                            className={`shrink-0 flex flex-col items-center justify-center border-r border-base-200/80 relative ${
                              day.isMonthStart ? "border-l-2 border-l-primary/40" : ""
                            } ${
                              isToday
                                ? "bg-primary/12 text-primary"
                                : day.isSunday
                                  ? "bg-base-200/55 text-base-content/50"
                                  : "bg-base-100"
                            }`}
                          >
                            {isToday && (
                              <span className="absolute top-1 w-1.5 h-1.5 rounded-full bg-primary" />
                            )}
                            <span className="text-[10px] font-medium uppercase leading-none">
                              {day.weekdayShort}
                            </span>
                            <span
                              className={`text-xs mt-1 leading-none ${
                                isToday ? "font-extrabold" : "font-semibold"
                              }`}
                            >
                              {day.dayOfMonth}
                            </span>
                          </div>
                        );
                      })}
                      {/* Dedicated Weekly Total Header */}
                      <div
                        style={{ width: WK_COL_W }}
                        title={`Worked days for week of ${week.weekKey}`}
                        className="shrink-0 flex flex-col items-center justify-center bg-base-200/90 border-r-2 border-base-300 text-base-content/75"
                      >
                        <span className="text-[10px] font-extrabold uppercase tracking-wider leading-none">
                          Wk
                        </span>
                        <span className="text-[9px] text-base-content/50 mt-1 leading-none">
                          Total
                        </span>
                      </div>
                    </div>
                  ))}

                  {rightSpacerW > 0 && <div style={{ width: rightSpacerW }} className="shrink-0" />}

                  {/* Sticky Right Summary Headers */}
                  {!compactGrid && (
                    <div
                      style={{ width: rightTotalsW }}
                      className="sticky right-0 z-40 shrink-0 bg-base-100 border-l-2 border-base-300 flex items-stretch"
                    >
                      <div
                        style={{ width: TOTAL_4WK_W }}
                        title={`Rolling 4 Weeks (${rollingWindow.start} to ${rollingWindow.end})`}
                        className="flex flex-col items-center justify-center border-r border-base-200 px-1"
                      >
                        <span className="text-[11px] font-bold leading-none">4 Wk</span>
                        <span className="text-[9px] text-base-content/50 mt-0.5 leading-none">
                          Rolling
                        </span>
                      </div>
                      <div
                        style={{ width: TOTAL_MONTH_W }}
                        title={`Total worked days in ${formatMonthLabel(viewedMonthKey, "long")}`}
                        className="flex flex-col items-center justify-center border-r border-base-200 px-1 bg-primary/5"
                      >
                        <span className="text-[11px] font-bold text-primary leading-none">
                          {formatMonthLabel(viewedMonthKey, "short")}
                        </span>
                        <span className="text-[9px] text-base-content/50 mt-0.5 leading-none">
                          Month
                        </span>
                      </div>
                      <div
                        style={{ width: TOTAL_ALL_W }}
                        title="Complete all-time worked days recorded"
                        className="flex flex-col items-center justify-center px-1"
                      >
                        <span className="text-[11px] font-bold leading-none">Total</span>
                        <span className="text-[9px] text-base-content/50 mt-0.5 leading-none">
                          All-Time
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* BODY ROWS (Employees & Section Dividers) */}
              <div className="divide-y divide-base-200/80">
                {filteredActiveRows.map((row) => {
                  const isDragging = draggingRowId === row.id;
                  const isDragBefore =
                    dragOverState?.targetId === row.id && dragOverState.position === "before";
                  const isDragAfter =
                    dragOverState?.targetId === row.id && dragOverState.position === "after";

                  const dragHandlers = {
                    onDragOver: (e: React.DragEvent) => {
                      if (!draggingRowId || draggingRowId === row.id) return;
                      e.preventDefault();
                      const rect = e.currentTarget.getBoundingClientRect();
                      const pos: "before" | "after" =
                        e.clientY - rect.top < rect.height / 2 ? "before" : "after";
                      setDragOverState((prev) =>
                        prev?.targetId === row.id && prev.position === pos
                          ? prev
                          : { targetId: row.id, position: pos },
                      );
                    },
                    onDrop: (e: React.DragEvent) => {
                      e.preventDefault();
                      const src = draggingRowId;
                      const pos = dragOverState?.position ?? "after";
                      setDraggingRowId(null);
                      setDragOverState(null);
                      if (src && src !== row.id) {
                        void commitReorder(src, row.id, pos);
                      }
                    },
                  };

                  if (row.kind === "divider") {
                    return (
                      <div
                        key={row.id}
                        {...dragHandlers}
                        className={`flex items-stretch h-8 bg-base-200/85 relative group transition-opacity ${
                          isDragging ? "opacity-40" : ""
                        } ${isDragBefore ? "border-t-2 border-t-primary" : ""} ${
                          isDragAfter ? "border-b-2 border-b-primary" : ""
                        }`}
                      >
                        <div
                          data-no-pan="true"
                          style={{
                            width: leftColW,
                            borderLeft: row.accentColor
                              ? `4px solid ${row.accentColor}`
                              : "4px solid transparent",
                          }}
                          draggable
                          onDragStart={(e) => {
                            setDraggingRowId(row.id);
                            e.dataTransfer.effectAllowed = "move";
                            e.dataTransfer.setData("text/plain", row.id);
                          }}
                          onDragEnd={() => {
                            setDraggingRowId(null);
                            setDragOverState(null);
                          }}
                          className="sticky left-0 z-20 shrink-0 bg-base-200 px-2 flex items-center justify-between gap-1.5 border-r border-base-300 cursor-grab active:cursor-grabbing"
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-base-content/40 text-xs font-mono">⋮⋮</span>
                            <span className="text-[11px] font-extrabold uppercase tracking-wider text-base-content/75 truncate">
                              {row.name}
                            </span>
                          </div>
                          <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                            <button
                              type="button"
                              onClick={() => setRowModal({ mode: "edit", row })}
                              className="btn btn-ghost btn-xs px-1 h-5 min-h-0 text-[11px]"
                              title="Edit divider"
                            >
                              ✎
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleArchiveRow(row)}
                              className="btn btn-ghost btn-xs px-1 h-5 min-h-0 text-[11px] text-error/80"
                              title="Remove divider"
                            >
                              ✕
                            </button>
                          </div>
                        </div>

                        <div
                          style={{
                            width: totalTimelineW,
                            backgroundColor: row.accentColor
                              ? hexToRgba(row.accentColor, 0.08)
                              : undefined,
                          }}
                          className="shrink-0 flex items-center"
                        >
                          <div className="w-full border-t border-dashed border-base-content/15" />
                        </div>

                        {!compactGrid && (
                          <div
                            style={{ width: rightTotalsW }}
                            className="sticky right-0 z-20 shrink-0 bg-base-200 border-l-2 border-base-300"
                          />
                        )}
                      </div>
                    );
                  }

                  // Employee Row
                  const rowMap = entriesByRow.get(row.id);
                  const rollingTotal = rolling4WeekTotalsByRow[row.id];
                  const monthTotal = computeMonthBreakdown(rowMap, viewedMonthKey, workedCodes);
                  const completeTotal = completeTotalsByRow[row.id];

                  return (
                    <div
                      key={row.id}
                      {...dragHandlers}
                      className={`flex items-stretch h-10 bg-base-100 hover:bg-base-200/35 relative group transition-opacity ${
                        isDragging ? "opacity-40" : ""
                      } ${isDragBefore ? "border-t-2 border-t-primary" : ""} ${
                        isDragAfter ? "border-b-2 border-b-primary" : ""
                      }`}
                    >
                      {/* Sticky Left Employee Cell */}
                      <div
                        data-no-pan="true"
                        style={{
                          width: leftColW,
                          borderLeft: row.accentColor
                            ? `4px solid ${row.accentColor}`
                            : "4px solid transparent",
                        }}
                        draggable={!compactGrid}
                        onDragStart={(e) => {
                          setDraggingRowId(row.id);
                          e.dataTransfer.effectAllowed = "move";
                          e.dataTransfer.setData("text/plain", row.id);
                        }}
                        onDragEnd={() => {
                          setDraggingRowId(null);
                          setDragOverState(null);
                        }}
                        className={`sticky left-0 z-20 shrink-0 bg-base-100 px-2 flex items-center justify-between gap-1 border-r border-base-300 ${
                          compactGrid ? "" : "cursor-grab active:cursor-grabbing"
                        }`}
                      >
                        {row.accentColor && (
                          <span
                            aria-hidden="true"
                            style={{ backgroundColor: hexToRgba(row.accentColor, 0.14) }}
                            className="absolute inset-0 pointer-events-none"
                          />
                        )}
                        <div className="relative z-10 flex items-center gap-1.5 min-w-0 flex-1">
                          {!compactGrid && (
                            <span
                              className="text-base-content/35 group-hover:text-base-content/70 text-xs font-mono shrink-0"
                              title="Drag to reorder"
                            >
                              ⋮⋮
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openEmployeeHistory(row.id);
                            }}
                            title={`View complete schedule history for ${row.name}`}
                            className="min-w-0 flex-1 text-left cursor-pointer group/name"
                          >
                            <div className="text-[12.5px] sm:text-[13px] font-medium truncate text-base-content group-hover/name:text-primary transition-colors">
                              {row.name}
                            </div>
                            {compactGrid && (
                              <div className="text-[9.5px] text-base-content/55 tabular-nums leading-none mt-0.5 truncate">
                                4w:{rollingTotal?.worked ?? 0} · {formatMonthLabel(viewedMonthKey, "short")}:{monthTotal.worked} · {completeTotal?.worked ?? 0}
                              </div>
                            )}
                          </button>
                        </div>

                        {!compactGrid && (
                          <div className="relative z-10 flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setRowModal({ mode: "edit", row });
                              }}
                              className="btn btn-ghost btn-xs px-1.5 h-6 min-h-0 text-[11px]"
                              title="Edit name & accent color"
                            >
                              ✎
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleArchiveRow(row);
                              }}
                              className="btn btn-ghost btn-xs px-1.5 h-6 min-h-0 text-[11px] text-warning"
                              title="Archive employee (keeps history)"
                            >
                              ⊟
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Virtualized Left Spacer */}
                      {leftSpacerW > 0 && <div style={{ width: leftSpacerW }} className="shrink-0" />}

                      {/* Visible Weeks */}
                      {visibleWeeks.map((week) => {
                        const wkWorked = computeWeekWorkedTotal(week, rowMap, workedCodes);
                        return (
                          <div key={week.weekKey} className="flex items-stretch shrink-0">
                            {week.days.map((day) => {
                              const entry = rowMap?.get(day.date) ?? null;
                              const codeDef = entry ? codesByKey.get(entry.code.toUpperCase()) : null;
                              const isToday = day.date === todayDate;
                              const isOpen =
                                activePopover?.rowId === row.id &&
                                activePopover?.workDate === day.date;
                              const dimmed =
                                highlightCode !== null &&
                                (entry?.code ?? (day.isSunday ? "OFF" : null)) !== highlightCode;

                              return (
                                <div
                                  key={day.date}
                                  style={{ width: DAY_COL_W }}
                                  className={`shrink-0 p-[3px] flex items-center justify-center border-r border-base-200/70 ${
                                    day.isMonthStart ? "border-l-2 border-l-primary/35" : ""
                                  } ${
                                    isToday
                                      ? "bg-primary/6"
                                      : day.isSunday
                                        ? "bg-base-200/40"
                                        : ""
                                  }`}
                                >
                                  <button
                                    type="button"
                                    onClick={(e) => handleCellClick(e, row, day.date)}
                                    title={
                                      entry
                                        ? `${row.name} · ${day.date} · ${entry.code}${
                                            codeDef ? ` (${codeDef.label})` : ""
                                          }${entry.note ? ` — ${entry.note}` : ""}`
                                        : day.isSunday
                                          ? `${row.name} · ${day.date} · Sunday (defaults OFF — click to override)`
                                          : `${row.name} · ${day.date} — Click to set code`
                                    }
                                    style={
                                      entry
                                        ? {
                                            backgroundColor: codeDef?.color ?? "#64748B",
                                            color: codeDef?.textColor ?? "#FFFFFF",
                                          }
                                        : undefined
                                    }
                                    className={`relative w-full h-full rounded-lg flex items-center justify-center text-[11px] font-extrabold tracking-tight transition-all duration-100 ${
                                      isPanning ? "pointer-events-none cursor-grabbing" : "cursor-pointer"
                                    } ${
                                      entry
                                        ? "shadow-xs hover:scale-[1.07] hover:shadow-md active:scale-95"
                                        : day.isSunday
                                          ? "border border-dashed border-base-300/90 text-[9px] font-semibold text-base-content/40 hover:border-base-content/40 hover:text-base-content/75 hover:bg-base-200/70"
                                          : "hover:bg-base-200/80 hover:border hover:border-base-300 text-transparent hover:text-base-content/30"
                                    } ${
                                      isOpen
                                        ? "ring-2 ring-primary ring-offset-1 ring-offset-base-100 scale-[1.08] z-10"
                                        : ""
                                    } ${dimmed ? "opacity-20" : ""}`}
                                  >
                                    {entry ? (
                                      <span>{entry.code}</span>
                                    ) : day.isSunday ? (
                                      <span>OFF</span>
                                    ) : (
                                      <span className="text-xs leading-none">+</span>
                                    )}
                                    {entry?.note && (
                                      <span
                                        className="absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full bg-amber-300 ring-1 ring-black/30"
                                        aria-label="Has note"
                                      />
                                    )}
                                  </button>
                                </div>
                              );
                            })}

                            {/* Dedicated Weekly Worked Total Cell */}
                            <div
                              style={{ width: WK_COL_W }}
                              className={`shrink-0 flex items-center justify-center border-r-2 border-base-300 text-xs font-bold tabular-nums ${
                                wkWorked >= 6
                                  ? "bg-warning/18 text-warning-content"
                                  : wkWorked >= 4
                                    ? "bg-success/12 text-success"
                                    : wkWorked > 0
                                      ? "bg-base-200/65 text-base-content/85"
                                      : "bg-base-200/45 text-base-content/30 font-normal"
                              }`}
                            >
                              {wkWorked > 0 ? wkWorked : "·"}
                            </div>
                          </div>
                        );
                      })}

                      {/* Virtualized Right Spacer */}
                      {rightSpacerW > 0 && (
                        <div style={{ width: rightSpacerW }} className="shrink-0" />
                      )}

                      {/* Sticky Right Summary Totals */}
                      {!compactGrid && (
                        <div
                          style={{ width: rightTotalsW }}
                          className="sticky right-0 z-20 shrink-0 bg-base-100 border-l-2 border-base-300 flex items-stretch tabular-nums"
                        >
                          <div
                            style={{ width: TOTAL_4WK_W }}
                            title={`Rolling 4 Weeks (${rollingWindow.start} → ${rollingWindow.end}): ${formatBreakdownTitle(
                              rollingTotal,
                              codesByKey,
                            )}`}
                            className="flex items-center justify-center border-r border-base-200 text-xs font-semibold text-base-content/80"
                          >
                            {rollingTotal?.worked ?? 0}
                          </div>
                          <div
                            style={{ width: TOTAL_MONTH_W }}
                            title={`${formatMonthLabel(viewedMonthKey, "long")}: ${formatBreakdownTitle(
                              monthTotal,
                              codesByKey,
                            )}`}
                            className="flex items-center justify-center border-r border-base-200 text-xs font-bold text-primary bg-primary/5"
                          >
                            {monthTotal.worked}
                          </div>
                          <div
                            style={{ width: TOTAL_ALL_W }}
                            title={`Complete Total: ${formatBreakdownTitle(completeTotal, codesByKey)}`}
                            className="flex items-center justify-center text-xs font-extrabold text-base-content"
                          >
                            {completeTotal?.worked ?? 0}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* STICKY BOTTOM DAILY TOTALS ROLLUP */}
              <div className="sticky bottom-0 z-30 bg-base-200 border-t-2 border-base-300 shadow-[0_-2px_8px_rgba(0,0,0,0.06)] flex items-stretch h-10 tabular-nums">
                <div
                  style={{ width: leftColW }}
                  className="sticky left-0 z-40 shrink-0 bg-base-200 px-2.5 sm:px-3 flex items-center justify-between border-r border-base-300 text-xs font-bold text-base-content/80"
                >
                  <span>Daily Worked</span>
                  {!compactGrid && (
                    <span className="text-[10px] font-normal text-base-content/55">Headcount</span>
                  )}
                </div>

                {leftSpacerW > 0 && <div style={{ width: leftSpacerW }} className="shrink-0" />}

                {visibleWeeks.map((week) => {
                  let weekSum = 0;
                  return (
                    <div key={week.weekKey} className="flex items-stretch shrink-0">
                      {week.days.map((day) => {
                        const stats = visibleDailyCounts.get(day.date);
                        const worked = stats?.worked ?? 0;
                        weekSum += worked;
                        return (
                          <div
                            key={day.date}
                            style={{ width: DAY_COL_W }}
                            title={`${day.date}: ${formatBreakdownTitle(stats, codesByKey)}`}
                            className={`shrink-0 flex items-center justify-center border-r border-base-300/60 text-xs font-bold ${
                              day.isMonthStart ? "border-l-2 border-l-primary/35" : ""
                            } ${
                              worked > 0
                                ? "text-base-content"
                                : "text-base-content/30 font-normal"
                            }`}
                          >
                            {worked > 0 ? worked : "—"}
                          </div>
                        );
                      })}
                      <div
                        style={{ width: WK_COL_W }}
                        title={`Total crew worked days for week of ${week.weekKey}`}
                        className="shrink-0 flex items-center justify-center border-r-2 border-base-300 bg-base-300/50 text-xs font-extrabold text-base-content/85"
                      >
                        {weekSum > 0 ? weekSum : "—"}
                      </div>
                    </div>
                  );
                })}

                {rightSpacerW > 0 && <div style={{ width: rightSpacerW }} className="shrink-0" />}

                {!compactGrid && (
                  <div
                    style={{ width: rightTotalsW }}
                    className="sticky right-0 z-40 shrink-0 bg-base-200 border-l-2 border-base-300 flex items-stretch text-xs font-extrabold"
                  >
                    <div
                      style={{ width: TOTAL_4WK_W }}
                      className="flex items-center justify-center border-r border-base-300/70"
                    >
                      {rightGrandTotals.sum4Wk}
                    </div>
                    <div
                      style={{ width: TOTAL_MONTH_W }}
                      className="flex items-center justify-center border-r border-base-300/70 text-primary bg-primary/8"
                    >
                      {rightGrandTotals.sumMonth}
                    </div>
                    <div
                      style={{ width: TOTAL_ALL_W }}
                      className="flex items-center justify-center"
                    >
                      {rightGrandTotals.sumComplete}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
      )}

      {/* Individual Employee Full History Drawer */}
      {selectedEmployeeId && (
        <EmployeeHistoryDrawer
          key={selectedEmployeeId}
          employeeId={selectedEmployeeId}
          allEmployees={allEmployeeRows}
          codes={codes}
          onClose={() => openEmployeeHistory(null)}
          onSelectEmployee={(id) => openEmployeeHistory(id)}
          onEditRow={(r) => setRowModal({ mode: "edit", row: r })}
          onArchiveToggle={async (r) => {
            if (r.isArchived) {
              await handleRestoreRow(r.id);
            } else {
              await handleArchiveRow(r);
            }
          }}
          onSaveCell={saveCell}
        />
      )}

      {/* Pop-Out Cell Picker */}
      {activePopover && (
        <CrewScheduleCellPopover
          anchorRect={activePopover.anchorRect}
          employeeName={activePopover.employeeName}
          workDate={activePopover.workDate}
          currentEntry={entriesByRow.get(activePopover.rowId)?.get(activePopover.workDate) ?? null}
          codes={codes}
          onSelect={(code, note) => {
            const { rowId, workDate } = activePopover;
            setActivePopover(null);
            void saveCell(rowId, workDate, code, note);
          }}
          onClose={() => setActivePopover(null)}
        />
      )}

      {/* Modals */}
      {rowModal && (
        <RowEditorModal
          mode={rowModal.mode}
          initialKind={rowModal.mode === "create" ? rowModal.kind : rowModal.row.kind}
          row={rowModal.mode === "edit" ? rowModal.row : null}
          onClose={() => setRowModal(null)}
          onSave={handleSaveRowModal}
        />
      )}

      {showCodesModal && (
        <CodeManagerModal
          codes={codes}
          onClose={() => setShowCodesModal(false)}
          onCreateCode={handleCreateCode}
          onUpdateCode={handleUpdateCode}
        />
      )}

      {showArchivedModal && (
        <ArchivedRowsModal
          archivedRows={archivedRows}
          completeTotalsByRow={completeTotalsByRow}
          onClose={() => setShowArchivedModal(false)}
          onViewHistory={(id) => openEmployeeHistory(id)}
          onRestore={handleRestoreRow}
          onDelete={handlePermanentDeleteRow}
        />
      )}

      {showImportModal && (
        <ImportExcelModal
          onClose={() => setShowImportModal(false)}
          onImported={async () => {
            await fetchBoard(loadedRange.start, loadedRange.end);
            showToast("Imported Excel schedule successfully!");
          }}
        />
      )}
    </div>
  );
}
