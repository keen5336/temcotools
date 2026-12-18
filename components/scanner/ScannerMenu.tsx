"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";

type Props = {
  label: string;
  icon: ReactNode;
  open: boolean;
  setOpen: (next: boolean) => void;
  disabled?: boolean;
  camera?: boolean;
  children: ReactNode;
};

// Both menus float over the scanner. Dismissing a menu must never trip the shutter.
export default function ScannerMenu({ label, icon, open, setOpen, disabled, camera, children }: Props) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    panel.current?.focus({ preventScroll: true });
    const button = trigger.current;
    return () => button?.focus({ preventScroll: true });
  }, [open]);
  return <div className={camera ? "absolute right-2 top-2" : "relative"}
    onKeyDown={e => {
      if (open && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setOpen(false); }
    }}
    onBlur={e => { if (open && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
    <button ref={trigger} type="button" aria-label={label} aria-expanded={open} aria-controls={open ? id : undefined}
      disabled={disabled} onClick={() => setOpen(!open)}
      className={"relative grid size-11 place-items-center rounded-full text-white disabled:opacity-50 aria-expanded:z-30 aria-expanded:bg-sky-300 aria-expanded:text-slate-950 " +
        (camera ? "bg-slate-950/55 ring-1 ring-inset ring-white/25" : "hover:bg-slate-800")}>
      {icon}
    </button>
    {open && <>
      <div className="fixed inset-0 z-20" aria-hidden="true" onClick={() => setOpen(false)} />
      <div id={id} ref={panel} tabIndex={-1} role="group" aria-label={label}
        className={"absolute top-full right-0 mt-1 z-30 overflow-y-auto overscroll-contain rounded-2xl border border-slate-600 bg-slate-900 p-2 text-slate-100 shadow-2xl outline-none " +
          (camera ? "w-64 max-w-[calc(100vw-7rem)] max-h-[calc(100dvh-8rem)]" :
            "w-60 max-w-[calc(100vw-6rem)] max-h-[calc(100dvh-5rem)]")}>
        {children}
      </div>
    </>}
  </div>;
}
