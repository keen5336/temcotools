"use client";

import { useEffect, useRef, useState } from "react";
import type { FinalsBoardData } from "@/lib/finals-board-data";
import type { RecoveryReview } from "@/lib/finals-recovery";

type Choice = RecoveryReview & { selected: string[]; lane: string };
type Progress = { total: number; checked: number; current: string; amendments: number };

function prepare(reviews: RecoveryReview[]): Choice[] {
  const occurrences = new Map<string, number>();
  for (const row of reviews) for (const { lpn } of row.candidates) {
    occurrences.set(lpn, (occurrences.get(lpn) ?? 0) + 1);
  }
  return reviews.map(row => ({
    ...row,
    lane: row.lanes.length === 1 ? row.lanes[0] : "",
    selected: row.candidates.length <= row.remaining
      ? row.candidates.filter(c => occurrences.get(c.lpn) === 1).map(c => c.lpn) : [],
  }));
}

export function BulkRecoverLabels({ board, connectionId, disabled, saved }: {
  board: FinalsBoardData; connectionId?: string; disabled: boolean; saved: (message: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const stop = useRef(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [stopping, setStopping] = useState(false);
  const [saving, setSaving] = useState(false);
  const [rows, setRows] = useState<Choice[]>([]);
  const [issues, setIssues] = useState<string[]>([]);
  const [error, setError] = useState("");
  const running = !!progress?.current;
  const stale = board.archived || (progress && board.amendments !== progress.amendments);
  const selected = new Set(rows.flatMap(row => row.selected));
  const chosen = rows.filter(row => row.selected.length);
  const needsLane = chosen.filter(row => !row.lane).length;
  const ready = chosen.length > 0 && !needsLane;
  const endpoint = "/api/finals/" + encodeURIComponent(board.id) + "/recover";
  useEffect(() => () => { stop.current = true; }, []);
  useEffect(() => { if (stale) stop.current = true; }, [stale]);

  async function start() {
    if (!connectionId || running || saving) return;
    const orders = new Map<string, string>();
    const skipped: string[] = [];
    for (const route of board.routes) for (const line of route.lines) {
      if (line.item || line.check?.finalizedAt) continue;
      const order = line.order.trim().toUpperCase();
      if (!order || !line.manifestSku.trim() || !line.manifestItemId) {
        skipped.push(route.route + " · Stop " + line.stop + " · Missing order number or SKU");
      } else if (!orders.has(order)) orders.set(order, line.manifestItemId);
    }
    stop.current = false;
    setStopping(false);
    setError("");
    setIssues(skipped);
    setRows([]);
    dialog.current?.showModal();
    const run = { total: orders.size, amendments: board.amendments };
    let checked = 0;
    // Keep one order in flight. Each request has its own relay timeout.
    for (const [order, manifestItemId] of orders) {
      if (checked) await new Promise(resolve => setTimeout(resolve, 300));
      if (stop.current) break;
      setProgress({ ...run, checked, current: order });
      try {
        const res = await fetch(endpoint, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "lookupOrder", manifestItemId, connectionId, amendments: run.amendments }),
        });
        if ([401, 403, 412, 429, 503].includes(res.status)) stop.current = true;
        const data = await res.json();
        if (!res.ok || !data.ok) {
          throw new Error(data.error || "Could not check this order.");
        }
        const choices = prepare(data.reviews);
        setRows(prev => [...prev, ...choices]);
      } catch (err) {
        const message = err instanceof Error && !(err instanceof SyntaxError) ? err.message : "Order lookup failed.";
        setIssues(prev => [...prev, order + " · " + message]);
        if (err instanceof TypeError) stop.current = true;
      }
      checked++;
    }
    setProgress({ ...run, checked, current: "" });
  }

  async function approve() {
    if (saving || running || stale || !ready) return;
    setSaving(true);
    setError("");
    try {
      const res = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approveBatch",
          selections: chosen.map(row => ({ reviewId: row.reviewId, lane: row.lane, lpns: row.selected })) }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error || "Refresh the board and check the missing lines again.");
        return;
      }
      dialog.current?.close();
      saved("Amendment " + data.result.amendmentNumber + " · Added " + data.result.added +
        (data.result.added === 1 ? " LPN" : " LPNs") + " to Inventory and this Final. Ready to scan.");
    } catch {
      setError("Could not confirm the save. Close and refresh the board before trying again.");
    } finally {
      setSaving(false);
    }
  }

  function toggle(row: Choice, lpn: string) {
    setRows(prev => prev.map(r => r === row ? { ...r, selected: r.selected.includes(lpn)
      ? r.selected.filter(v => v !== lpn) : [...r.selected, lpn] } : r));
  }

  return <>
    {!connectionId && <a className="tf-text-link" href="/configuration" target="_blank" rel="noopener noreferrer">Connect WMS ↗</a>}
    <button className="tf-primary tf-small" disabled={!connectionId || running || saving || disabled}
      onClick={() => void start()}>Look up all missing LPNs</button>
    <dialog ref={dialog} className="fb-recover fb-bulk" aria-labelledby="bulk-title" onCancel={e => {
      if (running || saving) e.preventDefault();
    }}>
      <div className="fb-review">
        <header>
          <h2 id="bulk-title">Missing LPNs · {board.dispatchDate}</h2>
          <p role="status">{progress?.checked ?? 0} of {progress?.total ?? 0} orders checked
            {running ? " · Checking " + progress?.current : progress && progress.checked < progress.total ? " · Stopped early" : ""}</p>
          <progress max={progress?.total || 1} value={progress?.checked ?? 0} aria-label="Orders checked"/>
        </header>
        {stale && <p className="tf-notice tf-error" role="alert">This Final changed. Close this review and check the board again.</p>}
        {!running && <p className="tf-muted">Review the labels and lanes below. Saving adds one amendment. Lines without a match stay on the board.</p>}
        <div className="fb-results">
          {issues.map((issue, i) => <p key={i} className="tf-notice">{issue}</p>)}
          {rows.map(row => <section key={row.manifestItemId}>
            <div className="tf-row sl-between">
              <strong>{row.route} · Stop {row.stop} · {row.order}</strong>
              <span>{row.remaining} needed</span>
            </div>
            <p className="tf-muted">{row.sku} · {row.description}</p>
            {!row.candidates.length ? <p className="fb-warning">{row.excluded ? "Already included or conflicts with inventory" : "No WMS match"}</p> : <>
              <div className="fb-choices">{row.candidates.map(c => {
                const checked = row.selected.includes(c.lpn);
                const taken = !checked && selected.has(c.lpn);
                return <label key={c.lpn}>
                  <input type="checkbox" checked={checked} disabled={saving || taken || (!checked && row.selected.length >= row.remaining)}
                    onChange={() => toggle(row, c.lpn)}/>
                  <span><strong>{c.lpn}</strong> · {c.status}
                    <span className="tf-muted">{taken ? "Selected on another line" : c.trackingNumber}</span>
                  </span>
                </label>;
              })}</div>
              <label className="tf-row">Lane {row.lanes.length === 1 ? row.lane :
                <select value={row.lane} disabled={saving} onChange={e => {
                  const lane = e.target.value;
                  setRows(prev => prev.map(other => other.route === row.route && other.lanes.length > 1
                    && (!lane || other.lanes.includes(lane)) ? { ...other, lane } : other));
                }}>
                  <option value="">Choose lane</option>
                  {row.lanes.map(l => <option key={l}>{l}</option>)}
                </select>}
              </label>
            </>}
          </section>)}
        </div>
        {error && <div role="alert" className="tf-notice tf-error">{error}</div>}
        <footer className="tf-row sl-between">
          <strong>{selected.size} selected{needsLane > 0 && " · Choose lanes for " + needsLane}</strong>
          {running ? <button disabled={stopping} onClick={() => { stop.current = true; setStopping(true); }}>
            {stopping ? "Stopping…" : "Stop after this order"}</button> :
            <div className="tf-row">
              <button disabled={saving} onClick={() => dialog.current?.close()}>Close</button>
              <button className="tf-primary" disabled={!ready || !!stale || saving} onClick={() => void approve()}>
                {saving ? "Saving…" : "Save to Inventory & Final"}</button>
            </div>}
        </footer>
      </div>
    </dialog>
  </>;
}
