"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import ManifestGuide from "@/components/staging-lanes/ManifestGuide";
import { DispatchDate, Progress, WorkflowFrame } from "@/components/workflow/Workflow";
import type { FinalsPreview } from "@/lib/finals";
import { centralTime, UpdateInventory, useFinalsInventory } from "./FinalsInventory";

export default function CreateFinal({ dates, today, tomorrow, initialDispatch }: { initialDispatch?: string; dates: string[]; today: string; tomorrow: string }) {
  const router = useRouter();
  const stock = useFinalsInventory();
  const [date, setDate] = useState(initialDispatch || dates[0] || today);
  const [title, setTitle] = useState("");
  const [step, setStep] = useState(0);
  const [preview, setPreview] = useState<FinalsPreview>();
  const [tutorial, setTutorial] = useState(false);
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [created, setCreated] = useState("");
  const scroll = useRef<HTMLDivElement>(null);
  const busy = !!pending || stock.syncing;
  const { manifest, inventory, counts, existing, readiness } = preview ?? {};

  function go(next: number) {
    if (next === 0) setTitle("");
    setStep(next);
    setError("");
    setTutorial(false);
    scroll.current?.scrollTo(0, 0);
  }

  async function check() {
    go(1);
    setPending("Checking all four sources and matching LPNs…");
    setPreview(undefined);
    try {
      const res = await fetch("/api/finals?previewDate=" + encodeURIComponent(date), { cache: "no-store" });
      const data = await res.json();
      if (!res.ok || !data.ok || data.preview?.dispatchDate !== date) throw new Error(data.error || "Check the dispatch date again.");
      setPreview(data.preview);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to check the sources.");
    } finally {
      setPending("");
    }
  }

  async function create() {
    if (busy || !preview || !readiness?.ready || (!counts?.lpns && !counts?.missing) || step !== 2) return;
    setPending("Resolving staging lanes and saving the Final…");
    setError("");
    try {
      const res = await fetch("/api/finals", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dispatchDate: date, title: title.trim() || undefined, reviewId: preview.reviewId, connectionId: stock.connection?.id }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok || !data.report?.id) {
        if (res.status === 409) await check();
        throw new Error(data.error || "Unable to save this Final.");
      }
      setCreated(data.report.id);
      go(4);
    } catch (err) {
      if (err instanceof TypeError || err instanceof SyntaxError) {
        setError("Could not confirm creation. Check All Finals for the saved board before trying again.");
        setStep(1);
        setPreview(undefined);
      } else setError(err instanceof Error ? err.message : "Unable to save this Final.");
    } finally {
      setPending("");
    }
  }

  return <WorkflowFrame action="final" busy={busy} scroll={scroll}
    navigation={{ final: () => go(0), finals: () => router.push("/tools/finals") }}
    header={<button disabled={busy} onClick={() => router.push("/tools/finals")}>All Finals</button>}>
    <div className="tf-row sl-between">
      <h1>Create Final</h1>
      {step > 0 && step < 4 && <button disabled={busy} onClick={() => go(0)}>{date} · Change date</button>}
    </div>
    <Progress steps={["Dispatch date", "Check sources", "Review matches", "Finals Board"]} current={step}/>
    {pending && <p role="status" className="tf-notice">{pending}</p>}
    {error && <p role="alert" className="tf-notice tf-error">{error}</p>}
    {step === 0 && <form className="tf-card" onSubmit={e => { e.preventDefault(); void check(); }}>
      <h2>Which dispatch are you finalizing?</h2>
      <p className="tf-muted">After the morning audit, reload the manifest and update WMS inventory. Then run the Morning sync in both Appliance DMP and STH/MARS for this dispatch. If there’s no full audit today, today’s syncs qualify.</p>
      <DispatchDate value={date} today={today} tomorrow={tomorrow} onChange={setDate}/>
      {dates.length > 0 && <div className="tf-row sl-switch">
        <strong>Saved manifests</strong>
        {dates.map(day => <button type="button" key={day} aria-pressed={date === day} onClick={() => setDate(day)}>{day}</button>)}
      </div>}
      <div><button className="tf-primary" disabled={busy || !date}>Check all four sources →</button></div>
    </form>}
    {step === 1 && <>
      {stock.notice}
      {preview && readiness && <>
        <div className={"tf-notice" + (readiness.ready ? " tf-good" : "")} role="status">
          <strong>{[readiness.manifestReady, readiness.inventoryReady, readiness.dmpReady, readiness.sthReady].filter(Boolean).length} of 4 sources ready</strong>
          {readiness.open ? <p>Finish scanning in <Link className="tf-text-link" href="/tools/inventory-audit">Morning audit</Link> before refreshing Finals.</p>
            : <p>{readiness.cutoff ? "Refresh all four sources after the audit closed at " + centralTime(readiness.cutoff) + "."
              : "Use today’s syncs for this dispatch."} Start with the manifest and WMS, then run both Morning syncs.</p>}
        </div>
        {existing && <div className="tf-notice">A Final already exists for this date.{" "}
          <Link className="tf-text-link" href={`/tools/finals/${encodeURIComponent(existing.id)}/board`}>Open {existing.title}</Link> to review or amend it. Continuing creates a separate Final.
        </div>}
        <section className="tf-card">
          <div className="tf-row sl-between">
            <h2>Route manifest · {date}</h2>
            {manifest && <button aria-expanded={tutorial} onClick={() => setTutorial(!tutorial)}>
              {tutorial ? "Hide tutorial" : "View tutorial"}
            </button>}
          </div>
          <div className={"tf-notice" + (manifest?.fresh ? " tf-good" : "")}>
            {manifest ? <>
              <strong>{manifest.fresh ? "✓ Ready" : readiness.manifestMessage} · Revision {manifest.revision}</strong>
              <p>{manifest.routeCount} routes · {manifest.physicalCount} physical lines · {centralTime(manifest.loadedAt)}</p>
            </> : "Load this date’s manifest in Route Planner, then check again."}
          </div>
        </section>
        {(!manifest || tutorial) && <ManifestGuide date={date}/>}
        <section className="tf-card">
          <div className="tf-row sl-between"><h2>WMS inventory</h2><UpdateInventory stock={stock} after={check} disabled={busy || readiness.open}/></div>
          <div className={"tf-notice" + (inventory?.fresh ? " tf-good" : "")}>
            {inventory ? <>
              <strong>{inventory.fresh ? "✓ Ready" : readiness.inventoryMessage}</strong>
              <p>{inventory.uniqueLpns.toLocaleString()} LPNs · {centralTime(inventory.createdAt)}</p>
            </> : "Update inventory to match LPNs to this manifest."}
          </div>
        </section>
        {[
          { name: "Appliance DMP", href: "/tools/dmp", ready: readiness.dmpReady, at: readiness.dmpAt, message: readiness.dmpMessage },
          { name: "STH / MARS", href: "/tools/dmp/sth", ready: readiness.sthReady, at: readiness.sthAt, message: readiness.sthMessage },
        ].map(source => (
          <section key={source.name} className="tf-card">
            <div className="tf-row sl-between">
              <h2>{source.name}</h2>
              <a className="tf-text-link" href={source.href + "?dispatch=" + date} target="_blank" rel="noopener noreferrer">Open {source.name} ↗</a>
            </div>
            <div className={"tf-notice" + (source.ready ? " tf-good" : "")}>
              {source.ready ? <strong>✓ Ready · {centralTime(source.at)}</strong> : source.message}
            </div>
          </section>
        ))}
        {counts && !counts.lpns && <p className="tf-notice">{counts.missing ? "No matching LPNs yet. Each physical line will need review." : "No physical lines on this manifest."}</p>}
      </>}
      <div className="tf-row sl-between">
        <button disabled={busy} onClick={check}>Check again</button>
        <button className="tf-primary" disabled={busy || !readiness?.ready || (!counts?.lpns && !counts?.missing)} onClick={() => go(2)}>Review matches →</button>
      </div>
    </>}
    {step === 2 && preview && readiness?.ready && manifest && inventory && counts && <form className="tf-card" onSubmit={e => { e.preventDefault(); void create(); }}>
      <h2>{date} · Manifest revision {manifest.revision}</h2>
      <p><strong>{counts.lpns} {counts.lpns === 1 ? "LPN" : "LPNs"} across {counts.routes} {counts.routes === 1 ? "route" : "routes"}</strong> matched by order and SKU or model number. Service and accessory lines skipped · {counts.services}</p>
      <p className="tf-notice tf-good">✓ All four sources checked · Manifest, WMS, Appliance DMP and STH/MARS</p>
      {counts.missing > 0 && <>
        <div className="tf-notice">Lines needing review · {counts.missing}. Use Look up in WMS on the Finals Board to recover labels. Each unresolved line counts as one check until verified or excluded with a reason.</div>
        <details>
          <summary className="cursor-pointer">Review unmatched items ({preview.unmatched.length} of {counts.missing})</summary>
          <div className="sl-scroll"><table className="sl-table">
            <thead><tr><th>Route</th><th>Order</th><th>SKU</th><th>Description</th></tr></thead>
            <tbody>{preview.unmatched.map((line, i) => <tr key={i}><td>{line.routeCode}</td><td>{line.orderNumber}</td><td>{line.sku}</td><td>{line.description}</td></tr>)}</tbody>
          </table></div>
        </details>
      </>}
      <p className="tf-muted">{stock.connection ? "WMS will supply lanes where available. Saved staging rules fill the gaps." : "WMS is disconnected. Saved staging rules will assign lanes."} Creating this Final locks the manifest and LPN list until you apply an amendment.</p>
      <label className="tf-field">Title (optional)
        <input value={title} maxLength={120} onChange={e => setTitle(e.target.value)} disabled={busy} placeholder={date + " Final"}/>
      </label>
      <div className="tf-row sl-between">
        <button type="button" disabled={busy} onClick={check}>← Check sources</button>
        <button className="tf-primary" disabled={busy}>{existing ? "Create separate Final" : "Create Final"}</button>
      </div>
    </form>}
    {step === 4 && <section className="tf-card">
      <h2>Final created for {date}</h2>
      <p className="tf-notice tf-good" role="status">✓ Revision {manifest?.revision} locked · {counts?.lpns} LPNs ready for scanning</p>
      <div><Link className="tf-link tf-primary" href={`/tools/finals/${encodeURIComponent(created)}/board`}>Open Finals Board →</Link></div>
    </section>}
  </WorkflowFrame>;
}
