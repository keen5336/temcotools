"use client";

import { useLayoutEffect, useRef, useState } from "react";

type Props = {
  photo: HTMLCanvasElement;
  original: string;
  action: string;
  placeholder: string;
  cancel: () => void;
  submit: (value: string, signal: AbortSignal) => Promise<string | void>;
};

export default function LabelEditor({ photo, original, action, placeholder, cancel, submit }: Props) {
  const form = useRef<HTMLFormElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [value, setValue] = useState(original);
  const [zoomed, setZoomed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // The keyboard can move and shrink the visible area without resizing the page.
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const el = form.current!;
    function fit() {
      if (!viewport) return;
      el.style.top = viewport.offsetTop + "px";
      el.style.height = viewport.height + "px";
    }
    fit();
    viewport?.addEventListener("resize", fit);
    viewport?.addEventListener("scroll", fit);
    return () => {
      pending.current?.abort();
      viewport?.removeEventListener("resize", fit);
      viewport?.removeEventListener("scroll", fit);
    };
  }, []);

  // Reuse the original viewfinder crop. No extra encoding, storage or upload.
  useLayoutEffect(() => {
    const box = preview.current!;
    box.appendChild(photo);
    const size = () => {
      const scale = Math.min(box.clientWidth / photo.width, box.clientHeight / photo.height) * (zoomed ? 3 : 1);
      box.style.setProperty("--photo-width", photo.width * scale + "px");
      box.style.setProperty("--photo-height", photo.height * scale + "px");
      box.scrollLeft = (box.scrollWidth - box.clientWidth) / 2;
      box.scrollTop = (box.scrollHeight - box.clientHeight) / 2;
    };
    size();
    const observer = new ResizeObserver(size);
    observer.observe(box);
    return () => { observer.disconnect(); photo.remove(); };
  }, [photo, zoomed]);

  async function correct() {
    if (!value.trim() || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError("");
    try {
      const message = await submit(value.trim(), controller.signal);
      if (!controller.signal.aborted && message) setError(message);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "Try again.");
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <form ref={form} aria-label="Check label photo" onSubmit={e => { e.preventDefault(); void correct(); }}
    className="fixed inset-x-0 top-0 h-[100dvh] bg-slate-950 overflow-auto p-2 pt-[max(0.5rem,env(safe-area-inset-top))] pb-[max(0.5rem,env(safe-area-inset-bottom))]">
    <div className="mx-auto flex h-full min-h-40 max-w-3xl flex-col gap-2 landscape:flex-row">
      <div className="relative min-w-0 min-h-20 flex-1 rounded-xl bg-black">
        <div ref={preview} role="img" aria-label="Captured label" tabIndex={0}
          className="absolute inset-0 flex overflow-auto rounded-xl overscroll-contain [&_canvas]:w-[var(--photo-width)] [&_canvas]:h-[var(--photo-height)] [&_canvas]:m-auto [&_canvas]:max-w-none [&_canvas]:shrink-0" />
        <button type="button" aria-pressed={zoomed} onMouseDown={event => event.preventDefault()} onClick={() => setZoomed(!zoomed)}
          className="absolute right-1 top-1 flex items-center gap-1 rounded-full bg-slate-950/80 px-3 min-h-11 font-semibold text-sm">
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="10" cy="10" r="7"/><path d="m15 15 6 6M6 10h8"/>{!zoomed && <path d="M10 6v8"/>}
          </svg>{zoomed ? "Fit" : "Zoom"}
        </button>
      </div>
      <div className="flex flex-col justify-center gap-1 landscape:w-[44%]">
        <div className="flex gap-2 items-center">
          <button type="button" onClick={cancel} className="min-h-11 px-2 font-semibold text-sky-300">← Back</button>
          <p className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap text-right text-sm text-slate-300">
            {original ? <>Original <span className="font-mono text-base text-white select-text">{original}</span></> : "Enter the ID on the label"}
          </p>
        </div>
        <div className="flex gap-2">
          <input type="text" autoFocus autoComplete="off" autoCorrect="off" autoCapitalize="characters" spellCheck={false}
            aria-label="Label ID" value={value} maxLength={500} readOnly={busy} onChange={e => { setValue(e.target.value); setError(""); }}
            placeholder={placeholder} className="min-h-12 min-w-0 flex-1 rounded-lg bg-white text-slate-950 px-2 text-lg font-mono focus:outline-2 focus:outline-sky-300"/>
          <button className="btn btn-success min-h-12" disabled={!value.trim() || busy}>{busy ? "…" : action}</button>
        </div>
        {error && <p role="alert" className="text-sm text-amber-300">{error}</p>}
      </div>
    </div>
  </form>;
}
