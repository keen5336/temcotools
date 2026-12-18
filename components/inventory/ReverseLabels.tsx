"use client";

import { useEffect, useRef, useState } from "react";
import { useLabelConfiguration } from "@/components/labels/useLabelConfiguration";
import LabelRelayStatus from "@/components/labels/LabelRelayStatus";
import { Progress } from "@/components/workflow/Workflow";
import { sendLabel } from "@/lib/label-printing";
import type { WmsInventoryBoard } from "@/lib/wms-inventory";
import type { ReverseItem } from "@/lib/reverse-label";
import type { RelayConnection } from "@/lib/api-relay/types";

type Row = WmsInventoryBoard["items"][number];
const limit = 100;

export function useReverseLabels(refresh: () => void) {
  const [selection, select] = useState<Row[]>([]);
  const [opened, open] = useState<Row[]>([]);
  const has = (r: Row) => selection.some(s => s.lpn === r.lpn);
  function change(rows: Row[], checked: boolean) {
    select(current => {
      const next = new Map(current.map(r => [r.lpn, r]));
      for (const row of rows) {
        if (!checked) next.delete(row.lpn);
        else if (next.size < limit) next.set(row.lpn, row);
      }
      return [...next.values()];
    });
  }
  function checkbox(rows: Row[], label: string) {
    rows = rows.filter(row => !row.asnOnly);
    const checked = !!rows.length && rows.every(has);
    const exceeds = selection.length + rows.filter(r => !has(r)).length > limit;
    return <input type="checkbox" className="checkbox checkbox-primary checkbox-sm" aria-label={label}
      ref={node => { if (node) node.indeterminate = !checked && rows.some(has); }}
      checked={checked} disabled={!rows.length || (!checked && exceeds)}
      onChange={event => change(rows, event.target.checked)}/>;
  }
  return {
    checkbox, has,
    action: (row: Row) => row.asnOnly ? <span className="text-xs">Awaiting report</span> : <button className="btn btn-sm btn-outline whitespace-nowrap" onClick={() => open([row])}>
      {row.reverse?.state === "saved" ? "Print saved label" : row.reverse ? "View return" : "Reverse label"}
    </button>,
    note: (row: Row) => row.reverse && <div className="text-xs max-w-60 whitespace-normal mt-1">
      <strong>{row.reverse.message}</strong>
      {row.reverse.processedAt && <p>{row.reverse.reportNote || "Awaiting next WMS report"}</p>}
    </div>,
    bar: selection.length > 0 && <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 rounded-lg bg-base-200 border border-base-300 p-2">
      <strong className="text-sm mr-auto">{selection.length} of {limit} selected across pages</strong>
      <button className="btn btn-sm btn-ghost" onClick={() => select([])}>Clear</button>
      <button className="btn btn-primary btn-sm" onClick={() => open(selection)}>Reverse label ({selection.length})</button>
    </div>,
    dialog: opened.length > 0 && <ReverseLabels rows={opened} close={(changed, keep) => {
      open([]);
      if (changed) { change(opened.filter(r => !keep.includes(r.lpn)), false); refresh(); }
    }}/>,
  };
}

async function post(input: object) {
  const response = await fetch("/api/wms-inventory/reverse-label", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not confirm the result. Check WMS.");
  return result;
}

function ReverseLabels({ rows, close }: { rows: Row[]; close: (changed: boolean, keep: string[]) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const working = useRef(false);
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [paused, setPaused] = useState(false);
  const [items, setItems] = useState<ReverseItem[]>(() => rows.map(row => ({
    lpn: row.lpn, orderNumber: row.orderNumber, sku: row.sku, priorStatus: row.status,
    state: "selected", message: row.status, ...row.reverse,
  })));
  const [connectionId, setConnectionId] = useState("");
  const [skip, setSkip] = useState<string[]>([]);
  const [sent, setSent] = useState<string[]>([]);
  const [generated, setGenerated] = useState<string[]>([]);
  const [checkPrinter, setCheckPrinter] = useState<string[]>([]);
  const labels = useLabelConfiguration("reverse");
  const selected = items.filter(item => item.state === "selected");
  const review = items.filter(item => item.state === "review");
  const approved = review.filter(item => !skip.includes(item.lpn));
  const ready = items.filter(item => item.state === "ready");
  const saved = items.filter(item => item.state === "saved");
  const batch = saved.filter(item => generated.includes(item.lpn) && !sent.includes(item.lpn));
  const previous = saved.filter(item => !generated.includes(item.lpn) && !sent.includes(item.lpn) && !checkPrinter.includes(item.lpn));
  const exceptions = items.length - selected.length - review.length - ready.length - saved.length;
  const step = selected.length ? 0 : review.length || (!ready.length && !saved.length) ? 1 : ready.length ? 2 : 3;
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  async function run(action: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setError("");
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not confirm the result. Check WMS."); }
    finally { setBusy(""); working.current = false; }
  }
  async function connect() {
    const status = await fetch("/api/api-relay/status", { method: "POST", body: "{}",
      headers: { "Content-Type": "application/json" } });
    const connections: RelayConnection[] = (await status.json()).connections ?? [];
    const active = connections.find(c => c.relayId === "wms" && c.ready && !c.sleeping);
    if (!active) throw new Error("On a signed-in desktop WMS tab, run Connect Temco using the same account. Then try again.");
    setConnectionId(active.id);
    return active.id;
  }
  async function check() {
    setBusy("Checking inventory in WMS…");
    const result = await post({ action: "review", connectionId: await connect(), lpns: items.map(r => r.lpn) });
    setItems(result.items);
  }
  async function advance(action: "approve" | "generate", targets: ReverseItem[]) {
    setBusy("Connecting to WMS…");
    const connection = connectionId || await connect();
    if (action === "approve") setItems(current => current.map(i => skip.includes(i.lpn)
      ? { ...i, state: "skipped", message: "Skipped by operator" } : i));
    for (const [index, target] of targets.entries()) {
      setBusy((action === "approve" ? "Processing " : "Generating label ") + (index + 1) + " of " + targets.length + " · " + target.lpn);
      setChanged(true);
      try {
        const { item }: { item: ReverseItem } = await post({ action, connectionId: connection, id: target.id,
          ...(action === "approve" && { approved: true }) });
        setItems(current => current.map(row => row.lpn === item.lpn ? item : row));
        if (item.state === "uncertain") throw new Error(item.message);
        if (item.state === "saved") setGenerated(current => [...current, item.lpn]);
      } catch (e) {
        setPaused(true);
        throw new Error("Stopped at " + target.lpn + ". " + (e instanceof Error ? e.message : "") +
          " Check WMS and reopen the selection before continuing. Remaining units were skipped.");
      }
    }
  }
  async function print(targets: ReverseItem[]) {
    if (!labels.printer) return;
    for (const [index, item] of targets.entries()) {
      setBusy("Sending " + (index + 1) + " of " + targets.length + " · " + item.lpn);
      const result = await post({ action: "label", id: item.id });
      if (result.lpn !== item.lpn || !result.zpl) throw new Error("Label identity changed. Reopen this item.");
      try {
        await sendLabel(labels.printer, result.zpl, labels.relayEnabled);
        setSent(current => [...current, item.lpn]);
      } catch {
        setGenerated(current => current.filter(lpn => lpn !== item.lpn));
        setCheckPrinter(current => [...current, item.lpn]);
        throw new Error("Check the printer for " + item.lpn + " before sending it again. Printing stopped.");
      }
    }
  }
  const dismiss = () => { if (!working.current) close(changed, paused ? rows.map(r => r.lpn) : []); };
  return <dialog ref={dialog} className="temco-flow" aria-labelledby="reverse-title"
    onCancel={event => { event.preventDefault(); dismiss(); }}>
    <div className="flex h-full flex-col">
      <header className="tf-top"><span className="tf-caption">Inventory Manager / Reverse labeling</span>
        <button disabled={!!busy} onClick={dismiss}>Close ×</button></header>
      <div className="tf-body grow"><div className="tf-inner">
        <Progress steps={["Check WMS", "Approve returns", "Generate labels", "Print"]} current={step}/>
        <div><h1 id="reverse-title">{["Check selected units", "Review WMS matches", "Generate reverse labels", "Print saved labels"][step]}</h1>
          <p className="tf-muted">{items.length} selected · {review.length} eligible · {ready.length} processed and awaiting labels · {saved.length} saved · {exceptions} skipped or held</p>
        </div>
        <section className="tf-card">
          {step === 0 && <p>TemcoTools builds the workbook for Shakopee using today’s date, the order, SKU and LPN. Check WMS first, then approve the matched units.</p>}
          {step === 1 && (review.length ? <p className="tf-notice">Approval changes WMS inventory for the checked units. This review expires after 15 minutes. WMS uses the reason “Delivered” and Home Depot for both return references. Customer delivery and physical removal remain separate.</p>
            : <p className="tf-notice">No units are eligible for processing. Check each result below.</p>)}
          {step === 2 && <p>WMS will mark these labels printed. TemcoTools saves the 203 dpi labels before you send them to a printer.</p>}
          {saved.length > 0 && <>
            <div className="tf-row">
              <label>Printer <select className="select bg-base-100 w-auto max-w-full" value={labels.printerId}
                disabled={!!busy || labels.loading} onChange={e => labels.setPrinterId(e.target.value)}>
                {!labels.printers.length && <option value="">No printer configured</option>}
                {labels.printers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select></label>
              <label><input type="checkbox" checked={labels.relayEnabled} disabled={!!busy}
                onChange={e => labels.setRelayEnabled(e.target.checked)}/> Use label relay</label>
              {labels.relayEnabled && <LabelRelayStatus printerId={labels.printerId}/>}
            </div>
            {labels.error && <p role="alert">{labels.error}</p>}
            <p className="tf-muted">Print a saved label again without repeating the return. Check each printed barcode before applying it to the unit.</p>
          </>}
          {sent.length > 0 && <p role="status" className="tf-notice tf-good">{sent.length} label{sent.length === 1 ? "" : "s"} sent. Check the printer for output.</p>}
          <div className="divide-y divide-base-300">
            {items.map(item => <article key={item.lpn} className="flex flex-wrap items-center gap-3 py-3">
              {item.state === "review" && <input type="checkbox" aria-label={"Approve " + item.lpn}
                disabled={!!busy || paused} checked={!skip.includes(item.lpn)}
                onChange={e => setSkip(e.target.checked ? skip.filter(v => v !== item.lpn) : [...skip, item.lpn])}/>}
              <div className="flex-1 min-w-44 break-words"><strong className="font-mono">{item.lpn}</strong>
                <p className="tf-muted">Order {item.orderNumber || "—"} · SKU {item.sku || "—"} · {item.priorStatus}</p>
                {item.processedAt && <p className="tf-muted">{new Date(item.processedAt).toLocaleString()} · {item.reportNote || "Awaiting next WMS report"}</p>}
              </div>
              {item.state !== "selected" && <strong className={["saved","ready","review"].includes(item.state) ? "text-success" : "text-base-content"}>
                {sent.includes(item.lpn) ? "Sent to printer" : item.message}
              </strong>}
              {item.state === "saved" && <button disabled={!labels.printer || !!busy}
                onClick={() => void run(() => print([item]))}>{sent.includes(item.lpn) ? "Print again" : "Print label"}</button>}
            </article>)}
          </div>
        </section>
      </div></div>
      <footer className="tf-top flex-wrap" aria-live="polite">
        {error && <p className="tf-notice tf-error" role="alert">{error}</p>}
        {busy ? <p role="status">{busy}</p> : <div className="tf-row ml-auto">
          <button onClick={dismiss}>{changed || sent.length ? "Done" : "Back to inventory"}</button>
          {!paused && step === 0 && <button className="tf-primary" onClick={() => void run(check)}>Check in WMS</button>}
          {!paused && step === 1 && review.length > 0 && <button className="tf-primary" disabled={!approved.length}
            onClick={() => void run(() => advance("approve", approved))}>Approve {approved.length} in WMS</button>}
          {!paused && step === 2 && <button className="tf-primary"
            onClick={() => void run(() => advance("generate", ready))}>Generate {ready.length} in WMS</button>}
          {previous.length > 1 && <button disabled={!labels.printer} onClick={() => void run(() => print(previous))}>
            Print {previous.length} previously saved
          </button>}
          {batch.length > 0 && <button disabled={!labels.printer} className="tf-primary"
            onClick={() => void run(() => print(batch))}>Print {batch.length} new</button>}
        </div>}
      </footer>
    </div>
  </dialog>;
}
