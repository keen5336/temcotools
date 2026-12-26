"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { formatMonthLabel, type CrewScheduleCodeItem } from "@/lib/crew-schedule-core";

export type CodeTool = { mode: "paint" | "highlight"; code: string };
type Panel = "manage" | "codes";

function Menu({ label, name, children, active = false }: {
  label: ReactNode; name: Panel; children: (close: () => void) => ReactNode; active?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const triggerId = "crew-" + name + "-toggle";
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);
  const close = () => {
    setOpen(false);
    document.getElementById(triggerId)?.focus();
  };
  return (
    <div className="relative" ref={box} onKeyDown={e => {
      if (open && e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    }}>
      <button type="button" id={triggerId} aria-expanded={open} aria-controls={open ? "crew-" + name : undefined}
        onClick={() => setOpen(!open)}
        className={`btn btn-sm gap-1.5 px-2.5 shadow-none ${active ? "btn-primary" : "bg-base-100 border-base-300"}`}>
        {label}
        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6">
          <path d="m2 4 4 4 4-4"/>
        </svg>
      </button>
      {open && <div id={"crew-" + name}
        className={`absolute z-[60] top-full mt-1.5 rounded-xl bg-base-100 border border-base-300 p-2 shadow-xl overflow-y-auto max-h-[min(65dvh,26rem)] ${name === "manage" ? "right-0 w-56" : "right-0 w-80 max-w-[calc(100vw-1.5rem)] @max-[46rem]/crew:fixed @max-[46rem]/crew:inset-x-3 @max-[46rem]/crew:top-auto @max-[46rem]/crew:w-auto"}`}>
        {children(close)}
      </div>}
    </div>
  );
}

function CodePicker({ codes, tool, choose }: {
  codes: CrewScheduleCodeItem[]; tool: CodeTool | null; choose: (value: CodeTool | null) => void;
}) {
  const [mode, setMode] = useState<CodeTool["mode"]>(tool?.mode ?? "highlight");
  return <>
    <div className="flex rounded-lg bg-base-200 p-1 mb-2">
      {(["highlight", "paint"] as const).map(value => (
        <button type="button" key={value} aria-pressed={mode === value} onClick={() => setMode(value)}
          className="btn btn-sm btn-ghost flex-1 aria-pressed:bg-base-100 aria-pressed:shadow-sm">
          {value === "paint" ? "Quick paint" : "Highlight"}
        </button>
      ))}
    </div>
    <p className="text-xs text-base-content/70 px-2 pb-2">
      {mode === "paint" ? "Choose a code, then click days to apply it. Click again to clear a day." : "Choose a code to highlight matching days."}
    </p>
    <div className="grid grid-cols-2 gap-1">
      {codes.map(c => {
        const selected = mode === tool?.mode && c.code === tool.code;
        return <button type="button" key={c.code} aria-pressed={selected}
          title={c.countsAsWorked ? "Counts as worked" : "Does not count as worked"}
          onClick={() => choose(selected ? null : {mode, code:c.code})}
          className="flex items-center gap-2 p-2 text-xs font-medium text-left cursor-pointer rounded-lg hover:bg-base-200 aria-pressed:bg-primary/10 aria-pressed:ring-1 aria-pressed:ring-primary">
          <span className="rounded-md min-w-9 px-1 py-1 text-center text-[11px] font-bold" style={{backgroundColor:c.color,color:c.textColor}}>{c.code}</span>
          <span className="wrap-anywhere">{c.label}</span>
        </button>;
      })}
    </div>
    {!codes.length && <p className="text-xs px-2">Add a code under Manage to get started.</p>}
    {tool && <button type="button" onClick={() => choose(null)} className="btn btn-sm btn-ghost w-full mt-2">
      {tool.mode === "paint" ? "Stop painting" : "Clear highlight"}
    </button>}
  </>;
}

export default function ScheduleToolbar({ view, onView, search, onSearch, archived, addEmployee, addDivider, configure,
  showArchive, importFile, codes, tool, onTool, months, month, loading, onMonth, onStep, onToday }: {
  view: "grid" | "week"; onView: (view: "grid" | "week") => void;
  search: string; onSearch: (value: string) => void; archived: number;
  addEmployee: () => void; addDivider: () => void; configure: () => void; showArchive: () => void; importFile: () => void;
  codes: CrewScheduleCodeItem[]; tool: CodeTool | null; onTool: (tool: CodeTool | null) => void;
  months: string[]; month: string; loading: boolean; onMonth: (key:string) => void;
  onStep: (delta:number) => void; onToday: () => void;
}) {
  const actions = [
    {label:"Add employee", run:addEmployee, mobile:true},
    {label:"Add section divider", run:addDivider},
    {label:"Manage codes", run:configure},
    {label:"Archived crew (" + archived + ")", run:showArchive},
    {label:"Import Excel (.xlsx)", run:importFile},
  ];
  return (
    <header className="crew-controls">
      <h1 className="crew-title text-lg @[46rem]/crew:text-xl font-bold tracking-tight">Crew Schedule</h1>
      <input type="search" className="crew-search input input-sm bg-base-100 w-full min-w-0 text-sm shadow-none"
        aria-label="Find an employee" placeholder="Find crew" value={search} onChange={e => onSearch(e.target.value)}/>
      <button type="button" className="crew-add btn btn-sm btn-primary hidden @[46rem]/crew:inline-flex shadow-none" onClick={addEmployee}>
        <span aria-hidden="true">+</span> Add employee
      </button>
      <div className="crew-manage">
        <Menu name="manage" label="Manage">{close => <>
          {actions.map(action => <button key={action.label} type="button"
            className={`btn btn-ghost btn-sm justify-start w-full font-medium ${action.mobile ? "@[46rem]/crew:hidden" : ""}`}
            onClick={() => { close(); action.run(); }}>{action.label}</button>)}
          <details className="border-t border-base-300 mt-1 px-3 py-2 text-xs">
            <summary className="cursor-pointer font-semibold">How to use the schedule</summary>
            <p className="mt-2 leading-relaxed">Select a day to set its code or add a note. Select a name to see that employee’s history.</p>
            <p className="mt-2 leading-relaxed">Drag the timeline to move through dates. Drag a name to reorder the crew. Use Codes to highlight days or paint several at once.</p>
          </details>
        </>}</Menu>
      </div>
      {view === "grid" && <div className="crew-dates flex items-center gap-1.5">
        <div className="join">
          <button type="button" className="btn btn-sm join-item bg-base-100 border-base-300 shadow-none px-2" aria-label="Previous week" title="Previous week" disabled={loading} onClick={() => onStep(-1)}>
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" stroke="currentColor" strokeWidth="1.7" fill="none"><path d="M9 2 4 7l5 5"/></svg>
          </button>
          <button type="button" className="btn btn-sm join-item bg-base-100 border-base-300 shadow-none" onClick={onToday} disabled={loading}>Today</button>
          <button type="button" className="btn btn-sm join-item bg-base-100 border-base-300 shadow-none px-2" aria-label="Next week" title="Next week" disabled={loading} onClick={() => onStep(1)}>
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" stroke="currentColor" strokeWidth="1.7" fill="none"><path d="m5 2 5 5-5 5"/></svg>
          </button>
        </div>
        <select className="select select-sm text-sm font-semibold bg-transparent border-transparent shadow-none w-41 max-sm:w-38 hover:bg-base-100"
          aria-label="Jump to month" value={month} disabled={loading} onChange={e => onMonth(e.target.value)}>
          <option value="earlier">Earlier months…</option>
          {months.map(key => <option key={key} value={key}>{formatMonthLabel(key)}</option>)}
          <option value="later">Later months…</option>
        </select>
        {loading && <span role="status" aria-label="Loading dates" className="loading loading-spinner loading-xs"/>}
      </div>}
      <div className="crew-codes flex items-center gap-1">
        <Menu name="codes" active={!!tool} label={tool ? (tool.mode === "paint" ? "Painting " : "Show ") + tool.code :
          <span>Codes<span className="hidden @[46rem]/crew:inline"> &amp; paint</span></span>}>
          {close => <CodePicker codes={codes} tool={tool} choose={value => { onTool(value); close(); }}/>}
        </Menu>
        {tool && <button className="btn btn-sm btn-ghost px-1" type="button" aria-label={tool.mode === "paint" ? "Stop painting" : "Clear highlight"} onClick={() => onTool(null)}>✕</button>}
      </div>
      <div className="crew-switch flex items-center bg-base-300/60 rounded-lg p-0.5" role="group" aria-label="Schedule view">
        {(["grid","week"] as const).map(mode =>
          <button key={mode} aria-pressed={view === mode} type="button" onClick={() => { if (mode !== view) onView(mode); }}
            className="btn btn-xs h-7 btn-ghost text-xs font-medium text-base-content/70 aria-pressed:bg-base-100 aria-pressed:text-base-content aria-pressed:shadow-sm">
            {mode === "grid" ? "Timeline" : "Week"}{mode === "week" && <span className="hidden @[46rem]/crew:inline -ml-1">cards</span>}
          </button>)}
      </div>
    </header>
  );
}
