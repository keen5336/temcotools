"use client";

import { useRef, useState } from "react";
import type { BoardLine } from "@/lib/finals-board";
import type { RecoveryReview } from "@/lib/finals-recovery";

export function RecoverLabels({ id, line, connectionId, disabled, saved }: {
  id: string; line: Pick<BoardLine, "manifestItemId" | "order" | "manifestSku" | "description" | "stop">; connectionId?: string; disabled: boolean; saved: (message: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [review, setReview] = useState<RecoveryReview | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [lane, setLane] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(action: "lookup" | "approve") {
    if (busy) return;
    setBusy(true);
    setError("");
    if (action === "lookup") {
      setReview(null);
      dialog.current?.showModal();
    }
    try {
      const res = await fetch("/api/finals/" + encodeURIComponent(id) + "/recover", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action === "lookup" ? { action, connectionId, manifestItemId: line.manifestItemId }
          : { action, reviewId: review?.reviewId, lane, lpns: selected }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Check the board and try again.");
      if (action === "lookup") {
        const options: RecoveryReview = data.review;
        setReview(options);
        setLane(options.lanes.length === 1 ? options.lanes[0] : "");
        setSelected(options.candidates.length <= options.remaining ? options.candidates.map(c => c.lpn) : []);
      } else {
        dialog.current?.close();
        const { added, amendmentNumber, lane } = data.result;
        saved("Amendment " + amendmentNumber + " · Added " + added + (added === 1 ? " LPN" : " LPNs") +
          " to " + lane + " for " + line.order + ". Ready to scan.");
      }
    } catch (err) {
      setError(err instanceof Error && !(err instanceof TypeError || err instanceof SyntaxError) ? err.message :
        "Could not confirm the result. Refresh the board before trying again.");
      setReview(null);
    } finally {
      setBusy(false);
    }
  }

  if (!line.order || !line.manifestSku) return <>Order and SKU required</>;
  return <>
    <button className="tf-small btn btn-sm btn-outline" disabled={busy || disabled || !connectionId} onClick={() => void submit("lookup")}>Look up in WMS</button>
    <dialog ref={dialog} className="fb-recover m-auto max-h-[90dvh] w-[min(94vw,34rem)] rounded-xl bg-base-100 text-base-content backdrop:bg-black/60" aria-label="Review missing LPNs" onCancel={e => { if (busy) e.preventDefault(); }}>
      <div className="fb-review p-4 space-y-3">
        <div>
          <div className="tf-muted">WMS Order Inquiry · Stop {line.stop}</div>
          <h2>Order {line.order}</h2>
          <p>SKU {line.manifestSku} · {line.description}</p>
        </div>
        {busy && <p role="status">{review ? "Saving your selection…" : "Checking this order in WMS…"}</p>}
        {error && <p role="alert" className="tf-notice tf-error">{error}</p>}
        {review && (!review.candidates.length ? <p className="tf-notice">
          No matching LPNs to add for this order and SKU. Check WMS or try again after the ASN arrives. Nothing was added.
        </p> : <>
          <p>Choose up to {review.remaining} {review.remaining === 1 ? "label" : "labels"} for this line.</p>
          <div className="fb-choices grid gap-3">
            {review.candidates.map(c => <label className="flex items-center gap-2" key={c.lpn}>
              <input type="checkbox" checked={selected.includes(c.lpn)} disabled={busy || (!selected.includes(c.lpn) && selected.length >= review.remaining)}
                onChange={e => setSelected(e.target.checked ? [...selected, c.lpn] : selected.filter(v => v !== c.lpn))}/>
              <span><strong>{c.lpn}</strong> · {c.status}
                <span className="tf-muted">{[c.description, c.trackingNumber].filter(Boolean).join(" · ")}</span>
              </span>
            </label>)}
          </div>
          <label className="tf-row"><strong>Staging lane</strong>
            {review.lanes.length === 1 ? lane : <select value={lane} disabled={busy} onChange={e => setLane(e.target.value)}>
              <option value="">Choose a lane</option>
              {review.lanes.map(l => <option key={l}>{l}</option>)}
            </select>}
          </label>
          <p className="tf-muted">This adds the selected LPNs to this Final as an amendment. Inventory tracks new labels separately until they appear in the LPN report. You still need to scan them in lane.</p>
        </>)}
        {!!review?.excluded && <p className="tf-muted">{review.excluded} already on this Final or in conflict with saved inventory.</p>}
        <div className="tf-row sl-between flex gap-2 flex-wrap">
          <button className="btn btn-sm" disabled={busy} onClick={() => dialog.current?.close()}>Close</button>
          {review?.reviewId && <button className="tf-primary btn btn-primary btn-sm" disabled={busy || !selected.length || !lane}
            onClick={() => void submit("approve")}>Save to Inventory &amp; Final</button>}
        </div>
      </div>
    </dialog>
  </>;
}
