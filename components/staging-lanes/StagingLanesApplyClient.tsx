"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { buildLiveStagingPlan, applyStagingPlanToWms } from "@/lib/staging-lanes";
import type { StagingAssignmentRow } from "@/lib/staging-lanes-core";
import type { stagingReadiness } from "@/lib/staging-review";
import ManifestGuide from "./ManifestGuide";
import WarehouseReview from "./WarehouseReview";
import { DispatchDate, notifyRelay, Progress, SignInPrompt, WorkflowFrame, type RelayWindow } from "@/components/workflow/Workflow";

type Plan = Awaited<ReturnType<typeof buildLiveStagingPlan>>;
type Receipt = Awaited<ReturnType<typeof applyStagingPlanToWms>>;
type Manifest = ReturnType<typeof stagingReadiness>;
const steps = ["Dispatch date", "Manifest", "Review lanes", "WMS result"];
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

async function applyReviewedPlan(plan: Plan, onProgress: (message: string) => void): Promise<Receipt> {
  // Allow for a queued relay request and a slow WMS call, but bound each wait independently.
  const controller = new AbortController();
  const timeout = () => window.setTimeout(() => controller.abort(), relayWaitMs);
  let timer = timeout();
  const { dispatchDate, connectionId, reviewId } = plan;
  try {
    const res = await fetch("/api/staging-lanes/apply", {
      method: "POST", signal: controller.signal,
      headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" },
      body: JSON.stringify({ dispatchDate, connectionId, reviewId, edits: plan.edits }),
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
  const [step, setStep] = useState(0);
  const [manifest, setManifest] = useState<Manifest | undefined>();
  const [tutorialOpen, setTutorialOpen] = useState(false);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [baseline, setBaseline] = useState<Plan | null>(null);
  const [history, setHistory] = useState<StagingAssignmentRow[][]>([]);
  const draft = history.at(-1);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const pending = useRef(false);
  const scroll = useRef<HTMLDivElement>(null);
  const connectionId = relay?.connectionId;
  const rulesUrl = "/tools/staging-lanes?view=rules&date=" + encodeURIComponent(date);

  function changeDate() {
    setStep(0);
    setTutorialOpen(false);
    setManifest(undefined);
    setPlan(null);
    setHistory([]);
    setError("");
    setResult("");
    scroll.current?.scrollTo(0, 0);
  }

  const check = useCallback(async () => {
    if (!date || pending.current) return;
    pending.current = true;
    setStep(1);
    setPlan(null);
    setHistory([]);
    setError("");
    setResult("");
    setManifest(undefined);
    setBusy("Checking the latest manifest…");
    scroll.current?.scrollTo(0, 0);
    try {
      const data = await request<{manifest: Manifest}>("readiness?date=" + encodeURIComponent(date));
      setManifest(data.manifest);
      if (!data.manifest?.fresh) return;
      setStep(2);
      setBusy("Comparing the manifest with Warehouse Routes and the live WMS Dispatch Board…");
      const live = await request<Plan>("plan", { dispatchDate: date, connectionId: connectionId || undefined });
      if (live.dispatchDate !== date || !live.reviewId) throw new Error("Check the selected date again.");
      setBaseline(live);
      setPlan(live);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to check the staging plan.");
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
      void check();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [check]);

  useEffect(() => {
    if (step !== 1 || manifest === undefined || manifest?.fresh || busy || error) return;
    const onReturn = () => void check();
    window.addEventListener("focus", onReturn);
    return () => window.removeEventListener("focus", onReturn);
  }, [check, step, manifest, busy, error]);

  async function reviewMoves() {
    if (!baseline || !draft || pending.current) return;
    const edits = draft.flatMap(row => row.onManifest && row.targetLane &&
      baseline.plan.assignments.find(a => a.routeCode === row.routeCode)?.targetLane !== row.targetLane
      ? [{ routeCode: row.routeCode, lane: row.targetLane }] : []);
    pending.current = true;
    setError("");
    setBusy("Checking your moves against the latest plan…");
    try {
      const live = await request<Plan>("plan", {
        dispatchDate: date, connectionId: baseline.connectionId || undefined, edits,
      });
      if (live.manifest.id !== baseline.manifest.id || live.savedRevision !== baseline.savedRevision ||
          draft.some(a => a.onManifest && live.plan.assignments.find(b => b.routeCode === a.routeCode)?.targetLane !== a.targetLane)) {
        throw new Error("The manifest or lane plan changed. Refresh the plan to start again.");
      }
      setPlan(live);
      setHistory([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to review these moves.");
    } finally {
      pending.current = false;
      setBusy("");
      scroll.current?.scrollTo(0, 0);
    }
  }

  async function approve() {
    if (pending.current || draft || !plan || plan.plan.warnings.length) return;
    pending.current = true;
    setBusy("Rechecking the reviewed plan…");
    setStep(3);
    setError("");
    scroll.current?.scrollTo(0, 0);
    try {
      const response = await applyReviewedPlan(plan, setBusy);
      const failure = response.results.find(item => !item.ok);
      if (response.verificationError) {
        const reason = failure ? "Stopped at " + failure.routeNumber + ". " + failure.error : "";
        throw new Error([reason, response.verificationError].filter(Boolean).join(" "));
      }
      setPlan({...plan, board: response.board, issues: response.issues});
      if (!response.verified) {
        setResult("Plan saved · " + response.appliedCount + " WMS edits. Dispatch Board verification is incomplete. Check publication, then refresh.");
        return;
      }
      const summary = "Verified " + plan.plan.summary.activeManifestRoutes + " manifest routes in Warehouse Routes and on the Dispatch Board for " + date + ".";
      setResult(summary);
      setStep(4);
      notifyRelay(relay, { type: "temco-staging-lanes-applied", date, ok: true, summary, appliedCount: response.appliedCount, failedCount: 0 });
    } catch (err) {
      setPlan(null);
      setStep(3);
      setError((err instanceof Error ? err.message : "Unable to confirm the update.") + " Checking again only reads WMS. It won’t send edits.");
    } finally {
      pending.current = false;
      setBusy("");
    }
  }

  const changes = plan?.plan.wmsOperations.filter(op => op.phase !== "clear_collision").length ?? 0;
  const matched = plan && !draft && !plan.needsSave && !plan.plan.warnings.length && !changes && !plan.issues.length;
  const progress = matched ? 4 : step;
  return (
    <WorkflowFrame action="staging" relay={relay} busy={!!busy} scroll={scroll}
      navigation={{ staging: changeDate, ...(!relay && { rules: () => router.push(rulesUrl) }) }}
      header={<Link className="tf-link tf-small" href="/tools/pick-waves">Pick Waves →</Link>}>
      <div className="tf-row sl-between">
        <h1>Set staging lanes</h1>
        {step > 0 && <button disabled={!!busy} onClick={changeDate}>{date} · Change date</button>}
      </div>
      <Progress steps={steps} current={progress}/>
      {!signedIn ? <SignInPrompt/> : step === 0 ? (
        <form className="tf-card" onSubmit={event => { event.preventDefault(); void check(); }}>
          <h2>What date are you setting lanes for?</h2>
          <p className="tf-muted">Choose the dispatch date. Load the manifest today and keep WMS connected. We’ll check the Dispatch Board automatically.</p>
          <DispatchDate value={date} today={today} tomorrow={tomorrow} onChange={setDate}/>
          <div><button className="tf-primary" type="submit" disabled={!date}>Check manifest →</button></div>
        </form>
      ) : (
        <>
          {manifest?.fresh && (
            <div className="tf-notice tf-good tf-row sl-between">
              <span>✓ Manifest loaded today · Revision {plan?.manifest.revision ?? manifest.revision} · {plan?.manifest.routeCount ?? manifest.routeCount} routes</span>
              <button
                type="button"
                aria-expanded={tutorialOpen}
                aria-controls={tutorialOpen ? "manifest-tutorial" : undefined}
                onClick={() => setTutorialOpen(open => !open)}
              >
                {tutorialOpen ? "Hide tutorial" : "View tutorial"}
              </button>
            </div>
          )}
          {busy && <p className="tf-notice" role="status">{busy}</p>}
          {error && <p role="alert" className="tf-notice tf-error">{error}</p>}
          {step === 1 && manifest !== undefined && !manifest?.fresh && (
            <p className="tf-notice" role="status">{manifest
              ? "This manifest was last loaded on " + new Date(manifest.loadedAt).toLocaleDateString("en-US", {timeZone:"America/Chicago"}) + ". Load it again today."
              : "No manifest has been loaded for this dispatch date."}</p>
          )}
          {manifest !== undefined && (!manifest?.fresh || tutorialOpen) && (
            <div id="manifest-tutorial"><ManifestGuide date={date}/></div>
          )}
          {!busy && !plan && <div><button className="tf-primary" onClick={check}>Check again</button></div>}
          {plan && <>
            {plan.previewOnly && <p className="tf-notice">Dev Copy · Preview only. No WMS changes can be sent.</p>}
            {!plan.plan.assignments.some(a => a.onManifest && a.distanceKm !== null) &&
              <p className="tf-muted">No distances on this manifest. Reload the report in Route Planner when distances are available.</p>}
            {plan.board.matches.map(m => <p key={m.truck} className="tf-notice">{m.truck} → <strong>{m.code}</strong> · {m.count} matching orders on the WMS Dispatch Board</p>)}
            {!draft && !busy && progress !== 4 && plan.issues.length > 0 && <div className="tf-notice" role="status">
              <details open={!!result || !changes || plan.issues.length <= 3}>
                <summary>Dispatch Board · {plan.issues.length} checks outstanding · View details</summary>
                {plan.issues.map(issue => <p key={issue}>{issue}</p>)}
              </details>
              {!!plan.plan.pending && <p>{plan.plan.pending} pending · Only confirmed SH routes can be updated. Recheck after publishing routes in WMS.</p>}
            </div>}
            {!draft && plan.plan.warnings.length > 0 && <div className="tf-notice" role="alert"><strong>Resolve these issues before approval</strong>
              {plan.plan.warnings.map(warning => <p key={warning}>{warning}</p>)}</div>}
            {(matched || result) && <div className={progress === 4 ? "tf-notice tf-good" : "tf-notice"} role="status">{result || "All manifest lanes match Warehouse Routes and the Dispatch Board."}</div>}
            <WarehouseReview key={result || plan.reviewId} plan={plan.plan} lanes={plan.lanes} applied={!!result} board={plan.board.lanes}
              busy={!!busy} draft={draft} onMove={rows => { setHistory(h => [...h, rows]); setError(""); }}
              onUndo={() => { setHistory(h => h.slice(0, -1)); setError(""); }}
              onReset={draft || (plan.edits.length && !result) ? () => {
                setPlan(baseline); setHistory([]); setError("");
              } : undefined}
              onReview={reviewMoves}/>
            <div className="tf-row sl-between">
              <a className="tf-link" href={rulesUrl} target="_blank" rel="noopener noreferrer">Lane rules &amp; locks ↗</a>
              <div className="tf-row">
                <button disabled={!!busy} onClick={check}>{result && progress === 4 ? "Adjust lanes" : "Refresh plan"}</button>
                {draft ? <button className="tf-primary" disabled={!!busy} onClick={reviewMoves}>Review changes</button>
                  : progress === 4 ? <button className="tf-primary" onClick={relay ? () => window.close() : changeDate}>Done</button>
                  : !plan.previewOnly && !result && !!(changes || plan.needsSave) && !plan.plan.warnings.length && <button className="tf-primary" disabled={!!busy} onClick={approve}>
                    {busy ? "Checking WMS…" : !changes ? "Save plan in TemcoTools" : "Approve & apply to WMS (" + changes + ")"}</button>}
              </div>
            </div>
          </>}
        </>
      )}
    </WorkflowFrame>
  );
}
