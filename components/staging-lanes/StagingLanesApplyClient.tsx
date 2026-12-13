"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { buildLiveStagingPlan, applyStagingPlanToWms } from "@/lib/staging-lanes";
import type { stagingReadiness } from "@/lib/staging-review";
import ManifestGuide from "./ManifestGuide";
import WarehouseReview from "./WarehouseReview";
import { DispatchDate, notifyRelay, Progress, SignInPrompt, WorkflowFrame, type RelayWindow } from "@/components/workflow/Workflow";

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
      notifyRelay(relay, { type: "temco-staging-lanes-applied", date, ok: true, summary, appliedCount: response.appliedCount, failedCount: 0 });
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
          <p className="tf-muted">Choose the dispatch date. We’ll check for a manifest loaded today in Shakopee, then compare it with WMS.</p>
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
            {plan.plan.warnings.length > 0 && <div className="tf-notice" role="alert"><strong>Resolve these issues before approval</strong>
              {plan.plan.warnings.map(warning => <p key={warning}>{warning}</p>)}</div>}
            {(matched || result) && <div className="tf-notice tf-good" role="status">{result || "All staging lanes already match WMS. No changes needed."}</div>}
            <WarehouseReview key={result || plan.reviewId} plan={plan.plan} lanes={plan.lanes} applied={!!result}/>
            <div className="tf-row sl-between">
              <a className="tf-link" href={rulesUrl} target="_blank" rel="noopener noreferrer">Lane rules &amp; locks ↗</a>
              <div className="tf-row">
                <button disabled={!!busy} onClick={check}>Refresh plan</button>
                {progress === 4 ? <button className="tf-primary" onClick={relay ? () => window.close() : changeDate}>Done</button>
                  : !plan.plan.warnings.length && <button className="tf-primary" disabled={!!busy} onClick={approve}>
                    {busy ? "Updating WMS…" : "Approve & apply to WMS (" + plan.plan.summary.changedCount + ")"}</button>}
              </div>
            </div>
          </>}
        </>
      )}
    </WorkflowFrame>
  );
}
