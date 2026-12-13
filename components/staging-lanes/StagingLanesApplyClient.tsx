"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { buildLiveStagingPlan, applyStagingPlanToWms } from "@/lib/staging-lanes";
import type { stagingReadiness } from "@/lib/staging-review";
import ManifestGuide from "./ManifestGuide";
import WarehouseReview from "./WarehouseReview";
import "@/scripts/api-relay/workflow.css";
import "./staging-workflow.css";

type Plan = Awaited<ReturnType<typeof buildLiveStagingPlan>>;
type Receipt = Awaited<ReturnType<typeof applyStagingPlanToWms>>;
type Manifest = ReturnType<typeof stagingReadiness>;
const steps = ["Dispatch date", "Manifest", "Review lanes", "WMS result"];

async function request<T>(path: string, body?: object): Promise<T> {
  const res = await fetch("/api/staging-lanes/" + path, body
    ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
    : { cache: "no-store" });
  const data = await res.json() as T & { ok?: boolean; error?: string };
  if (!res.ok || !data.ok) throw new Error(data.error || "Unable to reach Temco. Check your connection.");
  return data;
}

export default function StagingLanesApplyClient({
  autoCheck, initialDate, today, tomorrow, nonce, openerOrigin, signedIn, connectionId,
}: {
  autoCheck: boolean; initialDate: string; today: string; tomorrow: string; nonce: string;
  openerOrigin: string; signedIn: boolean; connectionId: string;
}) {
  const [date, setDate] = useState(initialDate);
  const [step, setStep] = useState(0);
  const [manifest, setManifest] = useState<Manifest | undefined>();
  const [tutorialOpen, setTutorialOpen] = useState(false);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const pending = useRef(false);
  const scroll = useRef<HTMLDivElement>(null);
  const linked = Boolean(openerOrigin && nonce);

  function tellOpener(data: object) {
    if (linked && window.opener) window.opener.postMessage({ ...data, nonce }, openerOrigin);
  }

  function changeDate() {
    setStep(0);
    setTutorialOpen(false);
    setManifest(undefined);
    setPlan(null);
    setError("");
    setResult("");
    scroll.current?.scrollTo(0, 0);
  }

  const check = useCallback(async () => {
    if (!date || pending.current) return;
    pending.current = true;
    setStep(1);
    setPlan(null);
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
      setBusy("Reading current lanes from WMS…");
      const live = await request<Plan>("plan", { dispatchDate: date, connectionId: connectionId || undefined });
      if (live.dispatchDate !== date || !live.reviewId) throw new Error("Check the selected date again.");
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

  async function approve() {
    if (pending.current || !plan || plan.plan.warnings.length) return;
    pending.current = true;
    setBusy("Applying the reviewed changes and checking WMS…");
    setError("");
    scroll.current?.scrollTo(0, 0);
    try {
      const response = await request<Receipt>("apply", {
        dispatchDate: plan.dispatchDate, connectionId: plan.connectionId, reviewId: plan.reviewId,
      });
      const failure = response.results.find(item => !item.ok);
      if (failure || response.verificationError) {
        const reason = failure ? "Stopped at " + failure.routeNumber + ". " + failure.error : "";
        throw new Error([reason, response.verificationError].filter(Boolean).join(" "));
      }
      const summary = "Verified " + plan.plan.summary.changedCount + " route changes in WMS for " + date + ".";
      setResult(summary);
      setStep(4);
      tellOpener({ type: "temco-staging-lanes-applied", date, ok: true, summary, appliedCount: response.appliedCount, failedCount: 0 });
    } catch (err) {
      setPlan(null);
      setStep(3);
      setError((err instanceof Error ? err.message : "Unable to confirm the update.") + " Some changes may already be saved. Check WMS again before approving anything else.");
    } finally {
      pending.current = false;
      setBusy("");
    }
  }

  const matched = plan && !plan.plan.warnings.length && !plan.plan.wmsOperations.length;
  const progress = matched ? 4 : step;
  return (
    <main className="temco-flow sl-window">
      <div className="tf-shell">
        <nav className="tf-sidebar" aria-label="WMS actions">
          <div className="tf-logo">TemcoTools</div>
          <div className="tf-caption">WMS actions</div>
          <button aria-current="page" disabled={!!busy} onClick={changeDate}>Set Staging Lanes</button>
          {linked && ["Check Out Ready Drivers", "Scan Blockers"].map((label, index) =>
            <button key={label} disabled={!!busy} onClick={() => {
              tellOpener({ type: "temco-workflow-switch", action: index ? "blockers" : "checkout" });
              window.close();
            }}>{label}</button>)}
          <div className="tf-foot">Shakopee, MN<br/>Central time</div>
        </nav>
        <div ref={scroll} className="tf-body">
          <header className="tf-top">
            <span className="tf-caption">WMS relay / Staging</span>
            <button disabled={!!busy} onClick={() => window.close()}>Close ×</button>
          </header>
          <div className="tf-inner">
            <div className="tf-row sl-between">
              <h1>Set staging lanes</h1>
              {step > 0 && <button disabled={!!busy} onClick={changeDate}>{date} · Change date</button>}
            </div>
            <ol className="tf-steps" aria-label="Progress">
              {steps.map((name, i) => <li className="tf-step" key={name} data-state={i < progress ? "done" : i === progress ? "current" : "next"}
                aria-current={i === progress ? "step" : undefined}><b>{i < progress ? "✓" : i + 1}</b>{name}</li>)}
            </ol>
            {!signedIn ? (
              <section className="tf-card"><h2>Sign in to TemcoTools, then reload this window.</h2>
                <div className="tf-row"><a className="tf-link" href="/signin" target="_blank" rel="noopener noreferrer">Sign in</a>
                  <button onClick={() => location.reload()}>Reload</button></div>
              </section>
            ) : step === 0 ? (
              <form className="tf-card" onSubmit={event => { event.preventDefault(); void check(); }}>
                <h2>What date are you setting lanes for?</h2>
                <p className="tf-muted">Choose the dispatch date. We’ll check for a manifest loaded today in Shakopee, then compare it with WMS.</p>
                <div className="sl-date">
                  <label htmlFor="dispatch">Dispatch date</label>
                  <input id="dispatch" type="date" required value={date} onChange={e => setDate(e.target.value)}/>
                  <div className="tf-row">
                    <button type="button" aria-pressed={date === today} onClick={() => setDate(today)}>Today</button>
                    <button type="button" aria-pressed={date === tomorrow} onClick={() => setDate(tomorrow)}>Tomorrow</button>
                  </div>
                </div>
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
                  {plan.plan.warnings.length > 0 && <div className="tf-notice" role="alert"><strong>Resolve these issues before approval</strong>
                    {plan.plan.warnings.map(warning => <p key={warning}>{warning}</p>)}</div>}
                  {(matched || result) && <div className="tf-notice tf-good" role="status">{result || "All staging lanes already match WMS. No changes needed."}</div>}
                  <WarehouseReview key={result || plan.reviewId} plan={plan.plan} lanes={plan.lanes} applied={!!result}/>
                  <div className="tf-row sl-between">
                    <a className="tf-link" href="/tools/staging-lanes" target="_blank" rel="noopener noreferrer">Lane rules &amp; locks ↗</a>
                    <div className="tf-row">
                      <button disabled={!!busy} onClick={check}>Refresh plan</button>
                      {progress === 4 ? <button className="tf-primary" onClick={() => window.close()}>Done</button>
                        : !plan.plan.warnings.length && <button className="tf-primary" disabled={!!busy} onClick={approve}>
                          {busy ? "Updating WMS…" : "Approve & apply to WMS (" + plan.plan.summary.changedCount + ")"}</button>}
                    </div>
                  </div>
                </>}
              </>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
