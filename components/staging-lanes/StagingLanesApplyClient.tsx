"use client";

import { clearBoard, layoutChanges, type LaneMove } from "@/lib/staging-editor";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { buildLiveStagingPlan, applyStagingPlanToWms } from "@/lib/staging-lanes";
import type { StagingAssignmentRow } from "@/lib/staging-lanes-core";

import ManifestGuide from "./ManifestGuide";
import WarehouseReview from "./WarehouseReview";
import { DispatchDate, notifyRelay, SignInPrompt, WorkflowFrame, type RelayWindow } from "@/components/workflow/Workflow";

type Plan = Awaited<ReturnType<typeof buildLiveStagingPlan>>;
type Receipt = Awaited<ReturnType<typeof applyStagingPlanToWms>>;
// A relay call can spend 60 seconds queued before its 30-second WMS timeout starts.
const relayWaitMs = 105_000;

async function request<T>(path: string, body?: object, method = "POST"): Promise<T> {
  const init: RequestInit = body
    ? { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
    : { cache: "no-store" };
  const res = await fetch("/api/staging-lanes/" + path, { ...init, signal: AbortSignal.timeout(path === "plan" ? 5 * relayWaitMs : relayWaitMs) });
  const data = await res.json() as T & { ok?: boolean; error?: string };
  if (!res.ok || !data.ok) throw new Error(data.error || "Unable to reach Temco. Check your connection.");
  return data;
}

async function applyReviewedPlan(plan: Plan, layout: LaneMove[], onProgress: (message: string) => void): Promise<Receipt> {
  // Allow for a queued relay request and a slow WMS call, but bound each wait independently.
  const controller = new AbortController();
  const timeout = () => window.setTimeout(() => controller.abort(), relayWaitMs);
  let timer = timeout();
  const { dispatchDate, connectionId, reviewId } = plan;
  try {
    const res = await fetch("/api/staging-lanes/apply", {
      method: "POST", signal: controller.signal,
      headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" },
      body: JSON.stringify({ dispatchDate, connectionId, reviewId, layout }),
    });
    if (!res.body) throw new Error("Temco did not return a result.");
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = "";
    while (true) {
      const { value, done } = await reader.read();
      const lines = (pending + (value ?? "")).split("\n");
      pending = done ? "" : lines.pop()!;
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (event.progress) {
          window.clearTimeout(timer);
          timer = timeout();
          onProgress(event.progress);
        } else if (res.ok && event.ok && event.dispatchDate === dispatchDate &&
          typeof event.verificationError === "string" && Array.isArray(event.results)) {
          return event;
        } else {
          throw new Error(event.error || "Temco could not confirm the update.");
        }
      }
      if (done) throw new Error("The connection closed before WMS verification finished.");
    }
  } catch (err) {
    if (controller.signal.aborted) throw new Error("Timed out waiting for WMS. The last edit may still have been saved.");
    if (err instanceof SyntaxError || err instanceof TypeError) throw new Error("Lost the connection before WMS could be verified.");
    throw err;
  } finally {
    window.clearTimeout(timer);
    controller.abort();
  }
}

export default function StagingLanesApplyClient({
  autoCheck, initialDate, today, tomorrow, relay, signedIn,
}: {
  autoCheck: boolean; initialDate: string; today: string; tomorrow: string; relay?: RelayWindow; signedIn: boolean;
}) {
  const router = useRouter();
  const [date, setDate] = useState(initialDate);
  const [opened, setOpened] = useState(false);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [history, setHistory] = useState<{ rows: StagingAssignmentRow[]; warnings: string[] }[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const pending = useRef(false);
  const scroll = useRef<HTMLDivElement>(null);
  const connectionId = relay?.connectionId;
  const rulesUrl = "/tools/staging-lanes?view=rules&date=" + encodeURIComponent(date);
  const draft = history.at(-1);
  const rows = draft?.rows ?? plan?.plan.assignments ?? [];
  const changed = rows.filter(r => r.currentLane !== r.targetLane);
  const edits = changed.filter(r => r.wmsUid);
  const local = changed.length - edits.length;
  const localOnly = rows.filter(r => r.onManifest && !r.wmsUid && r.targetLane);
  const missing = rows.filter(r => r.onManifest && !r.targetLane);
  const byLane = new Map<string, StagingAssignmentRow[]>();
  for (const row of rows) {
    if (row.targetLane) byLane.set(row.targetLane, [...(byLane.get(row.targetLane) ?? []), row]);
  }
  const collisions = [...byLane].filter(([, occupants]) => occupants.length > 1);
  const dirty = !!changed.length && !receipt;
  const canClose = () => !dirty || window.confirm("Discard unsaved lane changes?");
  const issues = receipt?.issues ?? plan?.issues ?? [];
  const warnings = draft?.warnings ?? plan?.plan.warnings ?? [];

  function changeDate() {
    if (!canClose()) return;
    setOpened(false); setPlan(null); setHistory([]); setReceipt(null); setError("");
  }

  const load = useCallback(async () => {
    if (!date || pending.current) return;
    pending.current = true;
    setOpened(true);
    setBusy("Loading Warehouse Routes and checking the dispatch date…");
    setError(""); setPlan(null); setHistory([]); setReceipt(null);
    try {
      const live = await request<Plan>("plan", { dispatchDate: date, connectionId, layout: [] });
      if (live.dispatchDate !== date || !live.reviewId) throw new Error("Check the selected date again.");
      setPlan(live);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load WMS.");
    } finally {
      pending.current = false;
      setBusy("");
    }
  }, [date, connectionId]);

  const autoStart = useRef(autoCheck && signedIn);
  useEffect(() => {
    if (!autoStart.current) return;
    const timer = window.setTimeout(() => {
      autoStart.current = false;
      void load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  function editLayout(next: StagingAssignmentRow[]) {
    setHistory(h => [...h, {rows: next, warnings: []}]);
    setError("");
  }

  async function arrange() {
    if (!plan?.manifest || pending.current || receipt) return;
    pending.current = true;
    setBusy("Arranging manifest routes using your lane rules…");
    setError("");
    try {
      const proposal = await request<Plan>("plan", {
        dispatchDate: date, connectionId: plan.connectionId, layout: [], arrange: true,
      });
      if (proposal.reviewId !== plan.reviewId) throw new Error("The manifest, WMS or lane rules changed. Refresh before arranging.");
      setHistory(h => [...h, {rows: proposal.plan.assignments, warnings: proposal.plan.warnings}]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to arrange routes.");
    } finally {
      pending.current = false;
      setBusy("");
    }
  }

  async function save() {
    if (pending.current || !plan || receipt || plan.previewOnly || collisions.length || (!dirty && !plan.needsSave)) return;
    pending.current = true;
    setBusy("Rechecking WMS…"); setError("");
    scroll.current?.scrollTo(0, 0);
    try {
      const response = await applyReviewedPlan(plan, layoutChanges(rows), setBusy);
      if (response.verificationError) {
        const failure = response.results.find(item => !item.ok);
        throw new Error((failure ? "Stopped at " + failure.routeNumber + ". " + failure.error + " " : "") + response.verificationError);
      }
      setReceipt(response);
      if (response.verified) {
        const summary = response.manifest
          ? "Verified " + response.manifest.routeCount + " manifest routes in Warehouse Routes and on the Dispatch Board for " + date + "."
          : "Verified " + edits.length + " route changes in WMS for " + date + ".";
        notifyRelay(relay, {type:"temco-staging-lanes-applied", date, ok:true, summary,
          appliedCount: response.appliedCount, failedCount: response.failedCount});
      }
    } catch (err) {
      setPlan(null); setHistory([]);
      setError((err instanceof Error ? err.message : "Unable to confirm the update.") + " Reload WMS to see what was saved before making more changes.");
    } finally {
      pending.current = false;
      setBusy("");
    }
  }

  return (
    <WorkflowFrame action="staging" relay={relay} busy={!!busy} scroll={scroll} canClose={canClose}
      navigation={{ staging: changeDate, ...(!relay && { rules: () => { if (canClose()) router.push(rulesUrl); } }) }}>
      <div className="tf-row sl-between">
        <h1>Set staging lanes</h1>
        {opened && <div className="tf-row">
          <button disabled={!!busy} onClick={changeDate}>{date} · Change date</button>
          <button disabled={!!busy} onClick={() => { if (canClose()) void load(); }}>Refresh WMS</button>
        </div>}
      </div>
      {!signedIn ? <SignInPrompt/> : !opened ? (
        <form className="tf-card" onSubmit={event => { event.preventDefault(); void load(); }}>
          <h2>Which day are you staging?</h2>
          <p className="tf-muted">Keep WMS connected. We’ll load its current lanes and check for a manifest. You can move routes by hand either way.</p>
          <DispatchDate value={date} today={today} tomorrow={tomorrow} onChange={setDate}/>
          <div><button className="tf-primary" type="submit" disabled={!date}>Open lanes →</button></div>
        </form>
      ) : <>
        {busy && <p className="tf-notice" role="status">{busy}</p>}
        {error && <p role="alert" className="tf-notice tf-error">{error}</p>}
        {plan && <section className="tf-card sl-board">
          {plan.previewOnly && <p className="tf-notice">Dev Copy · Preview only. WMS writes are disabled.</p>}
          <div className="tf-row sl-between sl-toolbar">
            <div>
              <h2>{receipt ? "Saved layout" : dirty ? "Unsaved changes" : "Current WMS lanes"}</h2>
              <p className="tf-muted" role="status">{receipt
                ? (edits.length ? edits.length + " WMS routes updated" : "No WMS routes changed") + (receipt.manifest ? " · Layout saved in TemcoTools" : "")
                : dirty ? edits.length + " WMS changes · " + edits.filter(r => !r.targetLane).length + " clears" + (local ? " · " + local + " local only" : "")
                : draft ? "No changes to the current layout." : "Warehouse Routes · Saving changes the live WMS settings."}</p>
            </div>
            {receipt ? <div className="tf-row">
              <button onClick={load}>Edit lanes</button>
              <button className="tf-primary" onClick={relay ? () => window.close() : changeDate}>Done</button>
            </div> : <div className="tf-row">
              {draft && <button disabled={!!busy} onClick={() => { setHistory(h => h.slice(0,-1)); setError(""); }}>Undo</button>}
              {history.length > 1 && <button disabled={!!busy} onClick={() => { setHistory([]); setError(""); }}>Reset</button>}
              <button disabled={!!busy || !byLane.size} onClick={() => editLayout(clearBoard(rows))}
                title="Move all routes to Unassigned in this preview">Clear board</button>
              <button disabled={!!busy || !plan.manifest} onClick={arrange}>Auto-arrange</button>
              <button className="tf-primary" disabled={!!busy || plan.previewOnly || !!collisions.length || (!dirty && !plan.needsSave)}
                onClick={save}>{edits.length || (!dirty && !plan.needsSave) ? "Save to WMS" : local ? "Save local lanes only" : "Use current WMS lanes"}</button>
            </div>}
          </div>
          <details>
            <summary>{plan.manifest ? "Manifest loaded · " + plan.manifest.routeCount + " routes highlighted · Revision " + plan.manifest.revision
              : "Manual mode · Load a fresh manifest to auto-arrange"} · View tutorial</summary>
            <ManifestGuide date={date}/>
            <p>After loading the manifest, select Refresh WMS.</p>
          </details>
          {receipt && <p className={"tf-notice" + (receipt.verified ? " tf-good" : "")} role="status">
            {receipt.verified ? "Verified in Warehouse Routes and on the Dispatch Board." : "Dispatch Board verification is incomplete. Check the details below, then refresh WMS."}
          </p>}
          {!receipt && !!collisions.length && <div role="alert" className="tf-notice tf-error tf-row sl-conflicts">
            <strong>Move extra routes to an empty lane or Unassigned before saving.</strong>
            {collisions.map(([lane, occupants]) => <span key={lane}>
              <b>{lane.replace(/^STG-/, "")}</b> {occupants.map(r => r.routeCode).join(" + ")}
            </span>)}
          </div>}
          {!receipt && !!missing.length && <p className="tf-notice">{missing.length} manifest {missing.length === 1 ? "route needs" : "routes need"} a lane before the audit or Finals.</p>}
          {!receipt && !!localOnly.length && <p className="tf-notice">No WMS route match for {localOnly.map(r => r.routeCode).join(", ")}. These lanes stay in TemcoTools. Refresh after publication.</p>}
          {dirty && <details><summary>View {changed.length} {changed.length === 1 ? "change" : "changes"} before saving</summary>
            {changed.map(r => <p key={r.routeCode}>{r.routeCode} · {r.currentLane || "Unassigned"} → {r.targetLane || "Unassigned"}{!r.wmsUid && " · Local only"}</p>)}
            <p>Check freight and labels at the old lanes. WMS temporarily clears occupied lanes during swaps.</p>
          </details>}
          {!receipt && !!warnings.length && !collisions.length && <div className="tf-notice">{warnings.map(w => <p key={w}>{w}</p>)}</div>}
          <WarehouseReview key={plan.reviewId + "-" + !!receipt} lanes={plan.lanes} rows={rows} byLane={byLane} busy={!!busy || !!receipt}
            onMove={editLayout}/>
          {!!issues.length && <details open={!!receipt}>
            <summary>Dispatch Board · {issues.length} checks outstanding{dirty && " before changes"}</summary>
            {issues.map(issue => <p key={issue}>{issue}</p>)}
          </details>}
          {!!plan.plan.removed.length && <details><summary>Check freight for {plan.plan.removed.length} removed routes</summary>
            {plan.plan.removed.map(r => <p key={r.routeId}>{r.routeCode} · {r.lane}</p>)}
          </details>}
          <div className="tf-row sl-between">
            <span className="tf-muted">Auto-arrange uses the lane rules. Manual moves leave the rules unchanged.</span>
            <a className="tf-link" href={rulesUrl} target="_blank" rel="noopener noreferrer">Lane rules ↗</a>
          </div>
        </section>}
      </>}
    </WorkflowFrame>
  );
}
