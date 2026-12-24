"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { directMatch, findScanChoices, labelTokens, normalized, shippingIdentifier, type CaptureSource, type ScanChoice, type ScanTarget } from "@/lib/scan-match";
import { createPortal } from "react-dom";
import type { OcrMode } from "@/lib/ocr-frame";
import { labelReader } from "./label-reader";
import ScannerMenu from "./ScannerMenu";
import LabelEditor from "./LabelEditor";
import CameraCapture from "./CameraCapture";
import { useCaptureDebug } from "./useCaptureDebug";

export type ScannerCaptureSource = CaptureSource;
export interface ScannerFeedback {
  tone: "success" | "warning" | "error" | "info";
  title: string;
  detail?: string;
  value?: string;
}

interface ScannerCaptureProps {
  title: string;
  description: string;
  onScan: (value: string, source: CaptureSource, itemId?: string) => void | Promise<void>;
  targets?: ScanTarget[];
  // Read-only lookup displays a unique result itself. Scans that write
  // records still require the operator to confirm camera choices.
  lookupLabel?: (values: string[], signal: AbortSignal) => Promise<ScanChoice[]>;
  enabled?: boolean;
  disabledReason?: string;
  autoActivate?: boolean;
  startLabel?: string;
  manualPlaceholder?: string;
  count?: number;
  countLabel?: string;
  feedback?: ScannerFeedback | null;
  result?: React.ReactNode;
  controls?: React.ReactNode;
  onExit?: () => void;
  onFinish?: () => void;
  action?: string;
}

type Reading = { value: string; source: CaptureSource; itemId?: string };
type Review = { source: CaptureSource; choices: ScanChoice[]; values: string[]; text?: string; photo?: HTMLCanvasElement; barcodeOnly?: boolean };
const areaKey = "temco.camera.area";
const ocrKey = "temco.camera.ocr";
function savedOcr(): OcrMode {
  try { return localStorage.getItem(ocrKey) === "remote" ? "remote" : "local"; }
  catch { return "local"; }
}
const modes = ["scanner", "manual", "camera"] as const;
const names = { scanner: "Scanner", manual: "Manual", camera: "Camera OCR" };
const tones = { success: "border-emerald-500 bg-emerald-950", warning: "border-amber-400 bg-amber-950",
  error: "border-rose-400 bg-rose-950", info: "border-sky-500 bg-sky-950" };

async function readBarcodeText(engine: ReturnType<typeof labelReader>, image: HTMLCanvasElement, singleLine: boolean) {
  const started = performance.now();
  let jpeg: Blob | undefined;
  const text = await engine.readText(image, singleLine, blob => { jpeg = blob; });
  return { text, jpeg, elapsedMs: Math.round(performance.now() - started) };
}

export default function ScannerCapture({
  title, description, onScan, targets, lookupLabel, action = "Use", enabled = true, disabledReason, autoActivate = false,
  startLabel = "Start scanning", manualPlaceholder = "Enter label ID", count = 0,
  countLabel = "captured", feedback, result, controls, onFinish, onExit,
}: ScannerCaptureProps) {
  const debug = useCaptureDebug();
  const [active, setActive] = useState(autoActivate && enabled);
  const [mode, setMode] = useState<CaptureSource>("scanner");
  const [singleLine, setSingleLine] = useState(false);
  const [ocr, setOcr] = useState<OcrMode>(savedOcr);
  const [settings, setSettings] = useState(false);
  const [stored, setStored] = useState(true);
  const [readingText, setReadingText] = useState(false);
  const [paused, setPaused] = useState(false);
  const [manual, setManual] = useState("");
  const [buffer, setBuffer] = useState("");
  const [review, setReview] = useState<Review | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [visibleChoices, setVisibleChoices] = useState(20);
  const [completed, setCompleted] = useState(false);
  const [error, setError] = useState("");
  const [processing, setProcessing] = useState(false);
  const [queued, setQueued] = useState(0);
  const queue = useRef<Reading[]>([]);
  const saving = useRef(false);
  const deciding = useRef(false);
  const keys = useRef("");
  const field = useRef<HTMLInputElement>(null);
  const reader = useRef<ReturnType<typeof labelReader> | null>(null);
  const acquire = useCallback(() => {
    if (reader.current?.mode !== ocr) {
      reader.current?.stop();
      reader.current = labelReader(ocr);
    }
    return reader.current;
  }, [ocr]);
  const release = useCallback((engine: ReturnType<typeof labelReader>) => {
    if (reader.current === engine) {
      engine.stop();
      reader.current = null;
    }
  }, []);
  useEffect(() => {
    if (active && enabled && !paused && mode === "camera") {
      return () => {
        reader.current?.stop();
        reader.current = null;
      };
    }
  }, [active, enabled, paused, mode]);
  const submit = useRef(onScan);
  useEffect(() => { submit.current = onScan; }, [onScan]);
  useEffect(() => {
    if (!active) return;
    const restore = requestAnimationFrame(() => {
      try {
        const saved = localStorage.getItem("temco.capture");
        setMode(modes.find(m => m === saved) || "scanner");
        setOcr(savedOcr());
        setSingleLine(localStorage.getItem(areaKey) === "line");
      } catch { /* Storage is optional. */ }
    });
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    (document.activeElement as HTMLElement | null)?.blur();
    function hide() {
      keys.current = ""; setBuffer("");
      setSettings(false); setPaused(true);
    }
    function visibility() { if (document.hidden) hide(); }
    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      cancelAnimationFrame(restore);
      document.body.style.overflow = previous;
      window.removeEventListener("pagehide", hide);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [active]);

  function reset() {
    setEditing(null);
    setVisibleChoices(20);
    keys.current = ""; setBuffer(""); setReview(null); deciding.current = false;
    setCompleted(false); setError(""); setManual("");
  }
  function switchMode(next: CaptureSource) {
    setSettings(false);
    if (mode !== next) { reset(); setPaused(false); setMode(next); }
    try { localStorage.setItem("temco.capture", next); } catch { /* optional */ }
  }
  useEffect(() => {
    if (active && !paused && !settings && !review && mode === "manual") field.current?.focus();
  }, [mode, active, paused, review, settings]);

  const enqueue = useCallback(async (reading: Reading) => {
    queue.current.push(reading);
    setQueued(queue.current.length);
    if (saving.current) return;
    saving.current = true;
    setProcessing(true);
    while (queue.current.length) {
      const next = queue.current.shift()!;
      setQueued(queue.current.length);
      setError("");
      try {
        await submit.current(next.value, next.source, next.itemId);
        navigator.vibrate?.(40);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not save this scan.");
      }
    }
    saving.current = false;
    setProcessing(false);
  }, []);

  const readValue = useCallback((raw: string, source: "scanner" | "manual") => {
    const value = raw.trim();
    if (!value || deciding.current || !enabled) return;
    const choices = findScanChoices(targets || [], [value]);
    if (choices.length && !directMatch(choices, value)) {
      deciding.current = true;
      setReview({ source, choices, values: [value] });
    } else {
      void enqueue({ source, value: choices[0]?.value ?? value, itemId: choices[0]?.id });
    }
  }, [targets, enabled, enqueue]);

  useEffect(() => {
    if (!active || mode !== "scanner" || settings || paused || !enabled) return;
    function keydown(event: KeyboardEvent) {
      if (event.target instanceof Element && event.target.closest("dialog[open]")) { clear(); return; }
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      if (!["Enter", "Escape", "Backspace"].includes(event.key) && event.key.length !== 1) return;
      event.preventDefault(); event.stopPropagation();
      if (deciding.current) return;
      if (event.key === "Enter" || event.key === "Escape") {
        const value = keys.current;
        keys.current = ""; setBuffer("");
        if (event.key === "Enter") readValue(value, "scanner");
        return;
      }
      keys.current = event.key === "Backspace" ? keys.current.slice(0, -1) : keys.current + event.key;
      setBuffer(keys.current);
    }
    function clear() { keys.current = ""; setBuffer(""); }
    window.addEventListener("keydown", keydown, true);
    window.addEventListener("blur", clear);
    return () => { window.removeEventListener("keydown", keydown, true); window.removeEventListener("blur", clear); };
  }, [active, mode, paused, enabled, readValue, settings]);

  async function cameraRead(text: string, codes: string[], signal: AbortSignal, photo: HTMLCanvasElement, barcodeOnly = false) {
    const values = labelTokens(text, codes, singleLine, targets);
    if (lookupLabel) {
      // A known LPN barcode is enough. For any other barcode, include the
      // printed identifiers in the same lookup automatically.
      if (barcodeOnly && !codes.some(code => shippingIdentifier(normalized(code)) === "LPN")) return false;
      const choices = await lookupLabel(values, signal);
      if (signal.aborted) return true;
      if (choices.length === 1) {
        reset();
        setCompleted(true);
        return true;
      }
      if (barcodeOnly) return false;
      deciding.current = true;
      setReview({ source: "camera", choices, values, text, photo });
      return true;
    }
    return reviewCapture(text, codes, values, photo, barcodeOnly);
  }
  function reviewCapture(text: string, codes: string[], values: string[], photo: HTMLCanvasElement, barcodeOnly = false) {
    const choices = findScanChoices(targets || [], values);
    // Skip OCR for a known unit barcode. A random carton SKU should
    // still let us read the serial or LPN printed alongside it.
    if (barcodeOnly && targets && !choices.some(c => c.kind !== "Row" &&
        codes.some(code => code.toUpperCase() === c.value.toUpperCase()))) return false;
    deciding.current = true;
    setReview({ source: "camera", choices, values, text, photo, barcodeOnly });
    return true;
  }
  async function readPrintedText() {
    if (!review?.barcodeOnly || !review.photo || readingText) return;
    const engine = acquire();
    setReadingText(true);
    setError("");
    try {
      const { text, jpeg, elapsedMs } = await readBarcodeText(engine, review.photo, singleLine);
      if (reader.current === engine && debug.save) await debug.save({
        image: review.photo, jpeg, mode: ocr, focus: singleLine ? "line" : "whole", capture: "printed text",
        source: "barcode frame", result: text, elapsedMs,
      });
      if (reader.current === engine) {
        reviewCapture(text, review.values, labelTokens(text, review.values, singleLine, targets), review.photo);
      }
    } catch (e) {
      if (reader.current === engine) {
        release(engine);
        setError(e instanceof Error ? e.message : "Could not read this frame.");
      }
    } finally { setReadingText(false); }
  }
  async function correctLabel(value: string, signal: AbortSignal) {
    if (!review || !enabled) return;
    if (!lookupLabel) {
      reset();
      setCompleted(true);
      readValue(value, "manual");
      return;
    }
    const choices = await lookupLabel([value], signal);
    if (signal.aborted) return;
    if (!choices.length) return "No match. Check the ID and try again.";
    if (choices.length === 1) {
      reset();
      setCompleted(true);
    } else {
      setEditing(null);
      setReview({ ...review, choices, values: [value] });
    }
  }
  function saveCamera(next: OcrMode, line: boolean) {
    setOcr(next);
    setSingleLine(line);
    try {
      localStorage.setItem(ocrKey, next);
      localStorage.setItem(areaKey, line ? "line" : "whole");
      setStored(true);
    }
    catch { setStored(false); }
  }
  function confirm(value: string, id?: string) {
    if (!review || !deciding.current || saving.current || readingText || !enabled) return;
    const source = review.source;
    reset(); setCompleted(source === "camera");
    void enqueue({ value, source, itemId: id });
  }
  if (!active) return <section className="rounded-2xl border border-base-300 bg-base-100 p-4 space-y-2">
    <h3 className="font-bold">{title}</h3>
    <p className="text-sm">{enabled ? description : disabledReason}</p>
    <button type="button" className="btn btn-primary w-full" disabled={!enabled}
      onClick={() => { reset(); setSettings(false); setOcr(savedOcr()); setActive(true); setPaused(false); }}>{startLabel}</button>
  </section>;

  const locked = processing || readingText || debug.busy || !enabled;
  const camera = mode === "camera";
  const shownCount = lookupLabel && review ? review.choices.length : count;
  if (typeof document === "undefined") return null;
  if (enabled && !paused && editing !== null && review?.photo) {
    return createPortal(<div className="fixed inset-0 z-[120] bg-slate-950 text-slate-100" data-testid="scanner-mode">
      <LabelEditor photo={review.photo} original={editing} action={action} placeholder={manualPlaceholder}
        cancel={() => setEditing(null)} submit={correctLabel}/>
    </div>, document.body);
  }
  // Keep the scanner out of cards and tables with inherited sizing, clipping or transforms.
  return createPortal(<div className="fixed inset-0 z-[120] h-[100dvh] text-base bg-slate-950 text-slate-100 overflow-y-auto" data-testid="scanner-mode">
    <div className={"flex flex-col gap-1 h-full min-h-[240px] max-w-2xl mx-auto px-2 pt-[max(0.25rem,env(safe-area-inset-top))] pb-[max(0.25rem,env(safe-area-inset-bottom))] pl-[max(0.5rem,env(safe-area-inset-left))] pr-[max(0.5rem,env(safe-area-inset-right))] " +
      (camera && !review && !completed ? "landscape:max-w-5xl" : "")}>
      <header className="flex gap-2 items-center">
        <button type="button" className="btn btn-sm btn-ghost px-2" disabled={processing} onClick={() => { debug.stop(); reset(); setActive(false); onExit?.(); }}>← Exit</button>
        <div className="min-w-0 flex-1 text-center">
          <h1 className="font-bold truncate">{title}</h1>
          <p className="text-xs text-slate-300">{shownCount} {lookupLabel && shownCount === 1 ? "result" : countLabel}</p>
        </div>
        <ScannerMenu label="Scanner settings" open={settings} disabled={locked} setOpen={next => {
          keys.current = ""; setBuffer(""); setSettings(next);
        }} icon={<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M3 6h4m4 0h10M3 12h10m4 0h4M3 18h5m4 0h9"/>
            <circle cx="9" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="10" cy="18" r="2"/>
          </svg>}>
          <div role="group" aria-label="Input mode" className="space-y-1">
            {modes.map(m => <button key={m} type="button" aria-pressed={mode === m} disabled={locked}
              className="flex w-full items-center justify-between min-h-12 rounded-xl px-3 font-semibold hover:bg-slate-800 aria-pressed:bg-sky-300 aria-pressed:text-slate-950"
              onClick={() => switchMode(m)}>{names[m]}{mode === m && <span aria-hidden="true">✓</span>}</button>)}
          </div>
          {debug.controls && <details className="mt-2 border-t border-slate-700 text-sm">
            <summary className="cursor-pointer p-3 text-slate-300">Dev diagnostics</summary>
            {debug.controls}
          </details>}
        </ScannerMenu>
        <button className="btn btn-sm btn-ghost text-sky-300" disabled={processing || settings}
          onClick={() => { keys.current = ""; setBuffer(""); setPaused(!paused); }}>{paused ? "Resume" : "Pause"}</button>
      </header>

      {onFinish && !review && !settings && <div className="flex gap-1 justify-between items-center text-xs text-slate-300">
        <span>Exit keeps the count open</span>
        <button type="button" className="btn btn-sm bg-sky-300 text-slate-950 border-0" disabled={locked || queued > 0}
          onClick={() => { debug.stop(); reset(); setActive(false); onExit?.(); onFinish(); }}>Finish scanning</button>
      </div>}
      {debug.banner}
      {!enabled ? <p role="status">{disabledReason}</p> : paused ? <div className="flex-1 grid place-items-center"><button className="btn btn-success btn-lg" onClick={() => setPaused(false)}>Resume {names[mode]}</button></div> :
      review ? <>
        <section className="overflow-y-auto flex-1 space-y-2 min-h-0" aria-live="polite">
          {review.barcodeOnly && <div className="flex flex-wrap gap-2 justify-between items-center">
            <p className="text-sm text-sky-300">Barcode detected</p>
            <button type="button" className="btn btn-sm" disabled={locked} onClick={readPrintedText}>
              {readingText ? "Reading…" : "Read printed text"}
            </button>
          </div>}
          {error && <p role="alert" className="text-amber-300">{error}</p>}
          {camera && !lookupLabel && review.text && !!review.choices.length && !!review.values.length &&
            <p className="text-sky-200 text-sm break-words">Read from label · {review.values.slice(0, 5).join(" · ")}</p>}
          <h2 className="font-bold text-lg">{camera && !review.values.length ? "No readable ID" :
            review.choices.length > 1 ? "Which unit is this?" :
            review.choices.length ? "Check the unit" : targets || lookupLabel ? "No matching unit" : "Choose the value to use"}</h2>
          {camera && review.choices.length > 0 && review.choices.every(c => c.evidence.every(e => e.startsWith("SKU "))) &&
            <p className="text-amber-300 text-sm">Only the model matched. Check the unit or read its serial number.</p>}
          {review.choices.slice(0, visibleChoices).map(c => <button key={c.id} disabled={locked} onClick={() => confirm(c.value, c.id)}
            className="block text-left w-full p-3 rounded-xl border border-slate-600 bg-slate-900 break-words">
            <span className="text-xs text-sky-300">{c.evidence.join(" · ")}</span>
            <strong className="block text-lg">{c.kind} {c.value}</strong>
            <span className="block">{[c.sku, c.order, c.location].filter(Boolean).join(" · ")}</span>
            {c.serial && <span className="block text-sm">S/N {c.serial}</span>}
            <span className="block text-sm text-slate-300">{c.detail}</span>
            <span className="block mt-2 font-semibold text-emerald-300">{action} this {c.kind === "Request" ? "request" : "unit"} →</span>
          </button>)}
          {review.choices.length > visibleChoices && <button type="button" className="btn btn-outline w-full"
            onClick={() => setVisibleChoices(n => n + 20)}>Show more matches</button>}
          {!review.choices.length && !review.values.length && <>
            <p>Check the photo and type the ID, or try again with at least 6 letters or digits in view.</p>
            <button type="button" className="btn w-full" disabled={locked} onClick={() => setEditing("")}>Edit manually</button>
          </>}
          {!review.choices.length && review.values.map(v => <div key={v} className="flex gap-2">
            {!targets && !lookupLabel && <button disabled={locked} className="btn min-w-0 flex-1 h-auto min-h-12 break-all text-base"
              onClick={() => confirm(v)}>{action} {v}</button>}
            {(lookupLabel || targets || review.text) && <button disabled={locked} aria-label={`Edit ${v}`}
              className={"btn min-h-12 h-auto break-all " + (targets || lookupLabel ? "w-full text-base" : "")}
              onClick={() => setEditing(v)}>Edit{targets || lookupLabel ? " " + v : ""}</button>}
          </div>)}
          {review.text && (!lookupLabel || !review.choices.length) && <details><summary className="cursor-pointer text-sm p-2">Text on label</summary>
            <p className="text-sm whitespace-pre-wrap break-all">{review.text}</p></details>}
        </section>
        <button type="button" className="btn btn-lg btn-outline w-full" disabled={locked} onClick={reset}>{camera ? "Read again" : "Cancel"}</button>
      </> : camera && !completed ? <CameraCapture saveSample={debug.save} ocr={ocr} acquire={acquire} release={release} onRead={cameraRead} lookup={!!lookupLabel}
        singleLine={singleLine} stored={stored} chooseOcr={next => saveCamera(next, singleLine)} chooseArea={line => saveCamera(ocr, line)}/> :
      <>
        {mode === "manual" && <form className="flex gap-2" onSubmit={e => {
          e.preventDefault(); if (!locked) { readValue(manual, "manual"); setManual(""); field.current?.focus(); }
        }}>
          <input type="text" inputMode="text" autoComplete="off" autoCorrect="off" spellCheck={false} ref={field} value={manual}
            onChange={e => setManual(e.target.value)} placeholder={manualPlaceholder} aria-label={manualPlaceholder}
            className="input input-lg flex-1 min-w-0 text-base-content" />
          <button className="btn btn-success btn-lg" disabled={locked || !manual.trim()}>{action}</button>
        </form>}
        <div className="flex-1 min-h-0 overflow-y-auto space-y-2">
          <section role="status" className={"p-3 rounded-xl border break-words " + tones[error ? "error" : feedback?.tone || "info"]}>
            <p className="font-bold">{processing ? "Saving…" + (queued ? " · " + queued + " queued" : "") : error || feedback?.title || (mode === "manual" ? "Enter a label ID" : "Ready for scanner")}</p>
            {!error && <p className="text-xl font-bold break-all">{buffer || feedback?.value}</p>}
            {!error && <p className="text-sm">{feedback?.detail || (!feedback && description)}</p>}
          </section>
          {!error && result && <section className="p-3 bg-slate-900 rounded-xl">{result}</section>}
        </div>
        {camera && <button className="btn btn-success btn-lg w-full" disabled={locked} onClick={reset}>Next label</button>}
      </>}
      {controls && !review && !paused && (!camera || completed) && <footer className="shrink-0 px-1">{controls}</footer>}
    </div>
  </div>, document.body);
}
