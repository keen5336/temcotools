"use client";

import { useRouter } from "next/navigation";
import { flushSync } from "react-dom";
import { useEffect, useRef, useState } from "react";
import { useExperience } from "@/components/ExperienceProvider";
import ScannerCapture, { type ScannerFeedback } from "@/components/scanner/ScannerCapture";
import { identifyPart, type Bin, type PartLine } from "@/lib/parts-core";
import type { PartsBoard, PartsInput } from "@/lib/parts";
import PartsPrint from "./PartsPrint";

type Selection = { line: PartLine; method: PartsInput["method"]; route: string; amendmentCount: number };
type Report = Pick<PartsBoard, "id" | "dispatchDate" | "title" | "manifestRevision">;
const short = (l: PartLine) => l.confirmation && l.confirmation.placed < l.expected;
const status = (bin: Bin) => bin.done === bin.lines.length
  ? bin.shortages ? "Complete with shortage" : "Complete"
  : bin.done ? "In progress" : "To pack";
const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-US", {hour:"numeric", minute:"2-digit", timeZone:"America/Chicago"});

function Confirm({ selection: { line, route }, close, save, busy, error }: {
  selection: Selection; close: () => void; save: (placed: number | null, note: string) => void;
  busy: boolean; error: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [shortage, setShortage] = useState(false);
  const [count, setCount] = useState("");
  const [note, setNote] = useState("");
  const { confirmation: confirmed, expected, previous } = line;
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} aria-labelledby="part-heading" className="modal modal-bottom sm:modal-middle"
    onCancel={e => { e.preventDefault(); if (!busy) close(); }}>
    <div className="modal-box space-y-3">
      <div className="flex justify-between items-center">
        <h2 id="part-heading" className="text-2xl font-bold">{route} · {line.code}</h2>
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={close}>Close</button>
      </div>
      <p>{line.name} · SKU {line.sku}</p>
      {confirmed ? <>
        <p className="font-semibold">{short(line) ? "Complete with shortage" : "Already confirmed"} · {confirmed.placed} of {expected}</p>
        <p className="break-words">{confirmed.by} · {clock(confirmed.at)} CT {confirmed.note && "· " + confirmed.note}</p>
        <button className="btn btn-outline w-full" disabled={busy} onClick={() => save(null, "")}>Undo confirmation</button>
      </> : shortage ? <form className="space-y-3" onSubmit={e => {
        e.preventDefault();
        if (count && note.trim()) save(Number(count), note.trim());
      }}>
        <label className="block font-semibold">Actually in {route} bin · need {expected}
          <input className="input input-bordered w-full mt-1" type="number" inputMode="numeric" required min={0}
            max={expected - 1} step={1} value={count} onChange={e => setCount(e.target.value)} /></label>
        <label className="block font-semibold">Reason for shortage
          <textarea className="textarea w-full mt-1" required maxLength={500} value={note}
            onChange={e => setNote(e.target.value)} /></label>
        <button className="btn btn-warning w-full min-h-12" disabled={busy || !note.trim() || !count}>Complete with shortage</button>
        <button type="button" className="btn btn-ghost w-full" disabled={busy} onClick={() => setShortage(false)}>Back</button>
      </form> : <>
        <div className="rounded-2xl bg-primary/10 text-center py-5 space-y-2">
          <p className="text-7xl font-bold tabular-nums">{expected}</p>
          <p className="font-semibold">{expected ? "Total needed in " + route + " bin" : "Remove this part from " + route}</p>
        </div>
        {previous !== null && <p className="alert alert-warning">Final changed. Previously packed {previous}. Verify the new total.</p>}
        <button className="btn btn-primary w-full min-h-14 text-base" disabled={busy}
          onClick={() => save(expected, "")}>{expected ? "Confirm " + expected + " in bin" : "Confirm removed"}</button>
        {expected > 0 && <button className="btn btn-outline w-full min-h-12" disabled={busy}
          onClick={() => setShortage(true)}>Report shortage</button>}
      </>}
      {error && <p role="alert" className="text-error">{error}</p>}
    </div>
  </dialog>;
}

function Checklist({ bin, pick, back }: { bin: Bin; pick: (line: PartLine) => void; back: () => void }) {
  return <div className="space-y-2">
    <div className="flex items-center justify-between gap-2 text-sm font-semibold">
      <span>{bin.lane || "No lane"} · {status(bin)}</span><span>{bin.done}/{bin.lines.length}</span>
    </div>
    <progress className="progress progress-success block w-full" aria-label="Parts checked" max={bin.lines.length} value={bin.done} />
    {bin.done === bin.lines.length && <button onClick={back} className="btn btn-success w-full">Back to routes</button>}
    {[...bin.lines].sort((a,b) => Number(!!a.confirmation) - Number(!!b.confirmation)).map(l =>
      <button key={l.code} type="button" onClick={() => pick(l)}
        className={"flex w-full items-center text-left rounded-xl border p-3 gap-2 " +
          (short(l) ? "border-warning bg-warning/10" : l.confirmation ? "border-success/50 bg-success/10" : "border-current/25")}>
        <span className="flex-1 min-w-0"><b className="font-mono text-lg">{l.code}</b>
          <span className="ml-2 opacity-75 text-xs">{l.sku}</span>
          <span className="block text-sm">{l.name}</span>
          {l.confirmation ? <span className="block text-xs mt-1 break-words">
            {short(l) ? "Short " + (l.expected - l.confirmation.placed) : "✓ Confirmed"} · {l.confirmation.by} · {clock(l.confirmation.at)}
            {l.confirmation.note && " · " + l.confirmation.note}</span>
            : l.previous !== null && <b className="block text-sm">Recheck · previously {l.previous}</b>}
        </span>
        <b className="text-xl tabular-nums">{short(l) && l.confirmation!.placed + "/"}{l.expected || "Remove"}</b>
      </button>)}
  </div>;
}

export default function Parts({ initial, reports }: { initial: PartsBoard | null; reports: Report[] }) {
  const router = useRouter();
  const { mobile } = useExperience();
  const [board, setBoard] = useState(initial);
  const [route, setRoute] = useState("");
  const [selection, setSelection] = useState<Selection | null>(null);
  const [feedback, setFeedback] = useState<ScannerFeedback | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [print, setPrint] = useState<"routes" | "shelves">("routes");
  const id = board?.id;
  useEffect(() => {
    if (!id || selection || busy || stale) return;
    const controller = new AbortController();
    async function refresh() {
      if (document.hidden) return;
      try {
        const response = await fetch("/api/parts?id=" + encodeURIComponent(id!), {cache:"no-store", signal:controller.signal});
        if (!response.ok) throw Error();
        const next = await response.json();
        if (!controller.signal.aborted) { setBoard(next); setError(""); }
      } catch {
        if (!controller.signal.aborted) setError("Could not refresh. Showing the last saved list.");
      }
    }
    const interval = setInterval(refresh, 15000);
    window.addEventListener("focus", refresh);
    return () => { controller.abort(); clearInterval(interval); window.removeEventListener("focus", refresh); };
  }, [id, selection, busy, stale]);

  const bin = board?.bins.find(b => b.route === route);
  function back() { setRoute(""); setFeedback(null); }
  function pick(line: PartLine, method: Selection["method"] = "tap") {
    if (selection || busy || !board || stale) return;
    setError("");
    setSelection({ line, route, method, amendmentCount: board.amendmentCount });
  }
  async function save(placed: number | null, note: string) {
    if (!selection || !board || busy || stale) return;
    const { line, method, route, amendmentCount } = selection;
    const input: PartsInput = { id: board.id, route, code: line.code, expected: line.expected,
      version: line.version, method, placed, note, amendmentCount };
    setBusy(true);
    try {
      const response = await fetch("/api/parts", {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(input)});
      const next = await response.json();
      if (!response.ok) throw Error(next.error);
      setBoard(next);
      const shortage = placed !== null && placed < line.expected;
      setFeedback({ tone: shortage ? "warning" : "success", title: line.code + (placed === null ? " reopened" :
        shortage ? " · Short " + (line.expected - placed) : placed ? " · Confirmed " + placed : " removed") });
      setSelection(null);
    } catch (e) {
      setStale(true);
      setError(e instanceof Error ? e.message : "Could not verify this update.");
    } finally { setBusy(false); }
  }
  const list = bin && <Checklist bin={bin} pick={pick} back={back}/>;
  return <>
    <main className="max-w-5xl mx-auto p-4 space-y-4 print:hidden">
      <div className="flex flex-wrap justify-between items-center gap-3">
        <h1 className="font-bold text-2xl">{bin ? "Parts · " + route : "Parts"}</h1>
        {bin ? <button className="btn btn-outline" onClick={back}>All routes</button> :
          reports.length > 0 && <select value={board?.id ?? ""} aria-label="Choose a Final" className="select w-full sm:w-96"
            onChange={e => router.push("/tools/parts?id=" + encodeURIComponent(e.target.value))}>
            {!board && <option value="" disabled>Choose a Final</option>}
            {reports.map(r => <option key={r.id} value={r.id}>{r.dispatchDate} · {r.title} · Rev {r.manifestRevision}</option>)}
          </select>}
      </div>
      {error && <div role="alert" className="alert alert-warning">{error}
        <button className="btn btn-sm" onClick={() => location.reload()}>Reload Parts</button></div>}
      {!board ? <p>{reports.length ? "Select an active Final to see its bins." : "Route bins appear when a Final is generated."}</p> : <>
        {board.warnings.length > 0 && <div className="alert alert-warning">Check these codes on the manifest before releasing bins. Excluded from totals · {board.warnings.join(", ")}</div>}
        {bin ? <div className="max-w-lg mx-auto">
          {mobile && !stale ? <ScannerCapture autoActivate title={route + " bin"} description="Scan a bin barcode or tap a part below."
            count={bin.done} countLabel={"of " + bin.lines.length + " checked"} enabled={!selection}
            onExit={back} feedback={error ? { tone:"warning",title:error } : feedback}
            manualPlaceholder="M code or SKU" action="Find" result={list}
            onScan={(value, source) => {
              const part = identifyPart(value);
              const line = bin.lines.find(l => l.code === part?.code);
              if (line) pick(line, source);
              else setFeedback({tone:"warning", title:part ? part.code + " isn't needed for " + route : "Unknown part", value});
            }}/> : list}
        </div> : <>
          <section className="rounded-2xl p-4 bg-base-200 space-y-3">
            <div className="flex justify-between items-center gap-2">
              <b>{board.complete} of {board.bins.length} bins complete</b>
              <a className="link text-sm" href={"/tools/finals/"+encodeURIComponent(board.id)}>Open Final</a>
            </div>
            <progress aria-label="Completed bins" className="progress progress-success block w-full" value={board.complete} max={board.bins.length || 1}/>
            {board.shortages > 0 && <p className="font-semibold">{board.shortages} {board.shortages === 1 ? "part line" : "part lines"} short</p>}
          </section>
          {!mobile && <div className="flex flex-wrap gap-2">
            <button className="btn btn-outline" disabled={!board.bins.length} onClick={() => { flushSync(() => setPrint("routes")); window.print(); }}>Print route sheets</button>
            <button className="btn btn-outline" onClick={() => { flushSync(() => setPrint("shelves")); window.print(); }}>Print bin barcodes</button>
          </div>}
          {!board.bins.length && <p>No route parts listed for this Final.</p>}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {board.bins.map(b => <button key={b.route} className="rounded-2xl border border-base-300 hover:border-primary bg-base-100 p-4 text-left space-y-2"
              onClick={() => setRoute(b.route)}>
              <span className="flex justify-between gap-2 items-center">
                <b className="font-mono text-xl">{b.route}</b><b className="font-mono text-sm">{b.lane || "No lane"}</b></span>
              <span className="block text-sm truncate opacity-75">{b.driver || "Driver unassigned"}</span>
              <progress className="progress progress-success block w-full" value={b.done} max={b.lines.length}/>
              <span className="flex justify-between gap-2 text-sm"><b>{status(b)}</b>{b.done}/{b.lines.length}</span>
              {!!b.shortages && <span className="block badge badge-warning">{b.shortages} short</span>}
            </button>)}
          </div>
          {board.shortages > 0 && <section className="space-y-2">
            <h2 className="text-lg font-bold">Shortages</h2>
            {board.bins.flatMap(b => b.lines.filter(short).map(l =>
              <button className="block w-full text-left border-l-4 border-warning p-3 bg-base-200 rounded-lg break-words"
                key={b.route+l.code} onClick={() => setRoute(b.route)}>
                <b>{b.route} · {l.code} · {l.confirmation!.placed} of {l.expected} packed</b>
                <span className="block">{l.confirmation!.note} · {l.confirmation!.by}</span>
              </button>))}
          </section>}
        </>}
      </>}
    </main>
    {selection && !stale && <Confirm selection={selection} close={() => setSelection(null)} save={save} busy={busy} error={error}/>}
    {!mobile && board && <PartsPrint board={board} mode={print} />}
  </>;
}
