"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CrewScheduleCodeItem, CrewScheduleEntryItem } from "@/lib/crew-schedule-core";
import { isSundayIso, parseIsoDateUtc } from "@/lib/crew-schedule-core";

type CellPopoverProps = {
  anchorRect: DOMRect | null;
  employeeName: string;
  workDate: string;
  currentEntry: CrewScheduleEntryItem | null;
  codes: readonly CrewScheduleCodeItem[];
  onSelect: (code: string | null, note?: string | null) => void;
  onClose: () => void;
};

function formatPrettyDate(isoDate: string): string {
  const dt = parseIsoDateUtc(isoDate);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(dt);
}

export default function CrewScheduleCellPopover({
  anchorRect,
  employeeName,
  workDate,
  currentEntry,
  codes,
  onSelect,
  onClose,
}: CellPopoverProps) {
  const popoverRef = useRef<HTMLDivElement>(null);
  const [note, setNote] = useState(currentEntry?.note ?? "");
  const [isMobileSheet, setIsMobileSheet] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.innerWidth < 640 : false,
  );
  const [pos, setPos] = useState<{ top: number; left: number; ready: boolean }>({
    top: (anchorRect?.bottom ?? 100) + 8,
    left: anchorRect?.left ?? 16,
    ready: false,
  });

  const sunday = isSundayIso(workDate);
  const activeCodes = codes.filter((c) => !c.isArchived);
  const workedCodes = activeCodes.filter((c) => c.countsAsWorked);
  const otherCodes = activeCodes.filter((c) => !c.countsAsWorked);

  useEffect(() => {
    const onResize = () => setIsMobileSheet(window.innerWidth < 640);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useLayoutEffect(() => {
    if (isMobileSheet || !anchorRect) return;
    const el = popoverRef.current;
    if (!el) return;
    const width = el.offsetWidth || 320;
    const height = el.offsetHeight || 290;
    const pad = 12;

    let left = anchorRect.left + anchorRect.width / 2 - width / 2;
    if (left + width > window.innerWidth - pad) {
      left = window.innerWidth - width - pad;
    }
    if (left < pad) left = pad;

    let top = anchorRect.bottom + 8;
    if (top + height > window.innerHeight - pad) {
      top = Math.max(pad, anchorRect.top - height - 8);
    }

    setPos({ top, left, ready: true });
  }, [anchorRect, isMobileSheet]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (document.activeElement?.tagName === "INPUT" || document.activeElement?.tagName === "TEXTAREA") {
        return;
      }
      if (e.key === "Backspace" || e.key === "Delete") {
        e.preventDefault();
        onSelect(null, null);
        return;
      }
      const upper = e.key.toUpperCase();
      if (upper.length === 1 && /^[A-Z]$/.test(upper)) {
        const exact = activeCodes.find((c) => c.code === upper);
        if (exact) {
          e.preventDefault();
          onSelect(exact.code, note.trim() || null);
        }
      }
    };

    const onPointerDown = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        onClose();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onPointerDown);
    };
  }, [activeCodes, note, onClose, onSelect]);

  const sheetOrPopover = (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={`Set status for ${employeeName} on ${workDate}`}
      style={
        isMobileSheet
          ? undefined
          : {
              position: "fixed",
              top: pos.top,
              left: pos.left,
              zIndex: 80,
            }
      }
      className={
        isMobileSheet
          ? "w-full max-w-lg mx-auto rounded-t-3xl bg-base-100 border-t border-base-300 shadow-2xl px-4 pt-2.5 pb-[max(1rem,env(safe-area-inset-bottom))] animate-[fadeIn_140ms_ease-out]"
          : `w-[320px] rounded-2xl bg-base-100 border border-base-300 shadow-2xl p-3.5 transition-all duration-150 origin-top ${
              pos.ready ? "opacity-100 scale-100" : "opacity-0 scale-95"
            }`
      }
    >
      {isMobileSheet && (
        <div className="w-10 h-1 rounded-full bg-base-300 mx-auto mb-2.5" aria-hidden="true" />
      )}

      <div className="flex items-start justify-between gap-2 pb-2.5 mb-2.5 border-b border-base-200">
        <div className="min-w-0">
          <div className="font-semibold text-sm sm:text-sm truncate text-base-content">
            {employeeName}
          </div>
          <div className="text-xs text-base-content/65 flex flex-wrap items-center gap-1.5 mt-0.5">
            <span>{formatPrettyDate(workDate)}</span>
            {sunday && (
              <span className="badge badge-xs badge-ghost font-medium">Sunday · defaults OFF</span>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="btn btn-ghost btn-xs btn-circle text-base-content/60"
          aria-label="Close picker"
        >
          ✕
        </button>
      </div>

      {/* Worked codes */}
      <div className="mb-3">
        <div className="text-[10px] font-bold uppercase tracking-wider text-success mb-1.5 flex items-center justify-between">
          <span>Counts as Worked</span>
          <span className="font-normal normal-case text-base-content/50">Adds to weekly total</span>
        </div>
        <div className="grid grid-cols-3 gap-2 sm:gap-1.5">
          {workedCodes.map((c) => {
            const isSelected = currentEntry?.code === c.code;
            return (
              <button
                key={c.code}
                type="button"
                onClick={() => onSelect(c.code, note.trim() || null)}
                style={{
                  backgroundColor: c.color,
                  color: c.textColor,
                }}
                className={`group relative rounded-xl px-2.5 py-2.5 sm:px-2 sm:py-2 text-left transition-all duration-100 hover:brightness-105 hover:-translate-y-0.5 active:scale-95 shadow-sm cursor-pointer ${
                  isSelected ? "ring-2 ring-offset-2 ring-base-content ring-offset-base-100" : ""
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-extrabold text-sm sm:text-xs tracking-wide">{c.code}</span>
                  {isSelected && <span className="text-xs leading-none">✓</span>}
                </div>
                <div className="text-[11px] sm:text-[10px] opacity-90 truncate mt-0.5 font-medium">
                  {c.label}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Non-worked codes */}
      <div className="mb-3">
        <div className="text-[10px] font-bold uppercase tracking-wider text-base-content/55 mb-1.5">
          Standby / Absence / Off
        </div>
        <div className="grid grid-cols-3 gap-2 sm:gap-1.5">
          {otherCodes.map((c) => {
            const isSelected = currentEntry?.code === c.code;
            return (
              <button
                key={c.code}
                type="button"
                onClick={() => onSelect(c.code, note.trim() || null)}
                style={{
                  backgroundColor: c.color,
                  color: c.textColor,
                }}
                className={`group relative rounded-xl px-2.5 py-2 sm:px-2 sm:py-1.5 text-left transition-all duration-100 hover:brightness-105 hover:-translate-y-0.5 active:scale-95 shadow-sm cursor-pointer ${
                  isSelected ? "ring-2 ring-offset-2 ring-base-content ring-offset-base-100" : ""
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-extrabold text-sm sm:text-xs tracking-wide">{c.code}</span>
                  {isSelected && <span className="text-xs leading-none">✓</span>}
                </div>
                <div className="text-[11px] sm:text-[10px] opacity-90 truncate mt-0.5 font-medium">
                  {c.label}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Optional Note & Clear */}
      <div className="pt-2.5 border-t border-base-200 flex flex-col gap-2">
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && currentEntry?.code) {
                e.preventDefault();
                onSelect(currentEntry.code, note.trim() || null);
              }
            }}
            placeholder="Optional note (e.g. covering SH08)..."
            maxLength={240}
            className="input input-sm sm:input-xs input-bordered flex-1 text-xs"
          />
          {currentEntry?.code && note !== (currentEntry.note ?? "") && (
            <button
              type="button"
              onClick={() => onSelect(currentEntry.code, note.trim() || null)}
              className="btn btn-sm sm:btn-xs btn-primary"
            >
              Save
            </button>
          )}
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[10px] text-base-content/50 hidden sm:inline">
            Keys: <kbd className="kbd kbd-xs">W</kbd> <kbd className="kbd kbd-xs">D</kbd>{" "}
            <kbd className="kbd kbd-xs">P</kbd> · <kbd className="kbd kbd-xs">⌫</kbd> clear
          </span>
          <span className="text-[11px] text-base-content/50 sm:hidden">
            Tap any code to assign
          </span>
          <button
            type="button"
            onClick={() => onSelect(null, null)}
            className="btn btn-sm sm:btn-xs btn-ghost text-error hover:bg-error/10"
          >
            {sunday ? "Reset to OFF" : "Clear Cell"}
          </button>
        </div>
      </div>
    </div>
  );

  if (isMobileSheet) {
    return (
      <div
        className="fixed inset-0 z-[80] flex flex-col justify-end bg-black/45 backdrop-blur-[1px]"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        {sheetOrPopover}
      </div>
    );
  }

  return sheetOrPopover;
}
