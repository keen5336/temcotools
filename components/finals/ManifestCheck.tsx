"use client";

import { useRef, useState } from "react";
import type { FinalsItemLike } from "@/lib/finals-core";
import { centralTime, useFinalsInventory } from "./FinalsInventory";
import { RecoverLabels } from "./RecoverLabels";

export function ManifestCheck({ id, item, archived, compact, disabled, saved }: {
  id: string; item: FinalsItemLike; archived: boolean; compact?: boolean; disabled?: boolean; saved?: (message: string) => void;
}) {
  const check = item.manifestCheck!;
  const { connection } = useFinalsInventory();
  const dialog = useRef<HTMLDialogElement>(null);
  const [choice, setChoice] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const title = check.matched ? (check.pallet ? "Check pallet quantity" : "Partial LPN match") : "No LPN";
  const status = { open: title, found: "Verified manually", excluded: "Excluded", missing: "Missing · still open" }[check.state];
  const quantity = "Qty " + check.qty + " · " + check.matched + " matched LPN" + (check.matched === 1 ? "" : "s");
  const details = <>
    <div className="font-semibold">{item.routeCode} · Stop {item.stopNumber} · {item.customerOrderNumber}</div>
    <div>{item.sku} · {item.description}</div>
    <div className="font-semibold">{quantity}</div>
  </>;
  function finish(message: string) {
    dialog.current?.close();
    if (saved) saved(message);
    else window.location.reload();
  }
  async function submit() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/finals/" + encodeURIComponent(id) + "/recover", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "decide", manifestItemId: check.manifestItemId, version: check.version, choice, note }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Could not save the review.");
      finish("Manifest review saved for " + item.customerOrderNumber + ".");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Check the report before trying again.");
    } finally { setBusy(false); }
  }

  return <div className={compact ? "space-y-1" : "p-3 text-sm space-y-1 border-l-4 " + (item.finalizedAt ? "border-success" : "border-warning")}>
    {!compact && details}
    <strong>{status}</strong>
    {check.at && <div className="text-xs break-words">{item.manualNote} · {check.by} · {centralTime(check.at)}</div>}
    {!archived && <>
      <button type="button" disabled={disabled} className="btn btn-sm btn-outline tf-small ml-2"
        onClick={() => { setNote(""); setChoice(""); setError(""); dialog.current?.showModal(); }}>
        {item.finalizedAt ? "Review decision" : "Review item"}
      </button>
      <dialog ref={dialog} aria-label="Review manifest item" onCancel={e => { if (busy) e.preventDefault(); }}
        className="m-auto p-5 max-h-[90dvh] w-[min(94vw,30rem)] rounded-xl bg-base-100 text-base-content text-left whitespace-normal shadow-xl backdrop:bg-black/60">
        <div className="space-y-3 text-sm">
          <h3 className="text-lg font-bold">{status} · {item.lane}</h3>
          {details}
          {check.matched > 0 && <p>Verify all {check.qty} units, including any grouped on one pallet. Each matched LPN still needs its own check.</p>}
          {item.manualNote && <p>{item.manualNote} · {check.by}</p>}
          {!item.finalizedAt && !compact && (connection
            ? <RecoverLabels id={id} connectionId={connection.id} disabled={busy} saved={finish}
                line={{ order: item.customerOrderNumber, manifestSku: item.sku, stop: item.stopNumber,
                  description: item.description, manifestItemId: check.manifestItemId }}/>
            : <p>To recover an LPN, connect WMS and open this order on the Finals Board.</p>)}
          <label className="block font-semibold">Decision
            <select className="select select-bordered w-full mt-1" value={choice} disabled={busy} onChange={e => { setChoice(e.target.value); if (e.target.value === "reopen") setNote(""); }}>
              <option value="">Choose a decision</option>
              {!item.finalizedAt && <>
                <option value="found">Found · verified all {check.qty} in lane</option>
                <option value="missing">Missing · keep open for investigation</option>
                <option value="excluded">Exclude unresolved quantity with reason</option>
              </>}
              {check.state !== "open" && <option value="reopen">Reopen this check</option>}
            </select>
          </label>
          {choice && choice !== "reopen" && <label className="block font-semibold">Verification note or reason
            <textarea className="textarea textarea-bordered w-full mt-1" maxLength={300} value={note}
              onChange={e => setNote(e.target.value)} disabled={busy} required/>
          </label>}
          {error && <p role="alert" className="text-error">{error}</p>}
          <div className="flex gap-2 justify-end flex-wrap">
            <button type="button" className="btn" disabled={busy} onClick={() => dialog.current?.close()}>Cancel</button>
            <button type="button" className="btn btn-primary tf-primary" disabled={busy || !choice || (choice !== "reopen" && !note.trim())}
              onClick={() => void submit()}>{busy ? "Saving…" : "Save decision"}</button>
          </div>
        </div>
      </dialog>
    </>}
  </div>;
}
