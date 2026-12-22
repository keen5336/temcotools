"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { useApiRelays } from "@/components/api-relay/ApiRelayProvider";
import { DispatchDate, notifyRelay, Progress, SignInPrompt, WorkflowFrame, type RelayWindow } from "@/components/workflow/Workflow";
import ManifestGuide from "@/components/staging-lanes/ManifestGuide";
import type { PickWaveManifestReadiness } from "@/lib/pick-waves-manifest";
import type { WmsInventorySyncSummary } from "@/lib/wms-inventory";
import SpreadsheetStaging, { type Workbook } from "./SpreadsheetStaging";

type Action = "inventory" | "wave";
type Receipt = {
  pickWave: { id: string; name: string; _count: { items: number } };
  matching?: { matchedLpnCount: number; unmatchedLines: number };
  autoMappedStagingCount?: number;
  routesWithoutLanes?: string[];
};
type Step = "date" | "sources" | "upload" | "staging" | "review" | "result";

async function request<T>(path: string, body?: object): Promise<T> {
  const response = await fetch("/api/" + path, !body ? { cache: "no-store" }
    : body instanceof FormData ? { method: "POST", body }
    : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json() as T & { ok: boolean; error?: string };
  if (!response.ok || !data.ok) throw new Error(data.error || "Unable to complete the request. Check your TemcoTools connection.");
  return data;
}

function centralTime(value: string) {
  return new Date(value).toLocaleString("en-US", { timeZone: "America/Chicago", dateStyle: "medium", timeStyle: "short" });
}

function SyncReceipt({ sync }: { sync: WmsInventorySyncSummary }) {
  return <div className="tf-notice tf-good" role="status">
    <strong>✓ Inventory updated · {centralTime(sync.createdAt)} CT</strong>
    <p>{sync.uniqueLpns.toLocaleString()} LPNs · {sync.insertedCount.toLocaleString()} new · {sync.updatedCount.toLocaleString()} updated · {sync.unchangedCount.toLocaleString()} unchanged</p>
    {sync.asnSummary && <p>{sync.asnSummary.shipments} open shipments · {sync.asnSummary.lpns} ASN units · {sync.asnSummary.overlapping} also in the report</p>}
  </div>;
}

export default function PickWaveWorkflow({ initialDate, today, tomorrow, initialAction, autoCheck, backup, relay, signedIn }: {
  initialDate: string; today: string; tomorrow: string; initialAction: Action;
  autoCheck: boolean; backup: boolean; relay?: RelayWindow; signedIn: boolean;
}) {
  const router = useRouter();
  const api = useApiRelays();
  const connection = api.status?.connections.find(c => c.relayId === "wms" && c.ready && (!relay || c.id === relay.connectionId));
  const [action, setAction] = useState(initialAction);
  const [step, setStep] = useState<Step>(backup ? "upload" : autoCheck ? "sources" : "date");
  const [date, setDate] = useState(initialDate);
  const [name, setName] = useState("");
  const [readiness, setReadiness] = useState<PickWaveManifestReadiness>();
  const [tutorial, setTutorial] = useState(false);
  const [sync, setSync] = useState<WmsInventorySyncSummary>();
  const [seconds, setSeconds] = useState(0);
  const [book, setBook] = useState<Workbook>();
  const [locations, setLocations] = useState<string[]>([]);
  const [result, setResult] = useState<Receipt>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState("");
  const running = useRef(false);
  const scroll = useRef<HTMLDivElement>(null);
  const busy = !!pending;
  const inventory = action === "inventory";
  const manual = !!book || step === "upload";
  const syncing = pending === "Updating WMS inventory";
  const routes = book?.preview.routeNumbers ?? [];
  const unstaged = book ? routes.filter(route => !book.assignments[route]) : result?.routesWithoutLanes ?? [];

  const go = useCallback((next: Step) => {
    setError("");
    setStep(next);
    scroll.current?.scrollTo(0, 0);
  }, []);

  const run = useCallback(async (label: string, task: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setPending(label);
    setError("");
    try {
      await task();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to finish this step.");
      scroll.current?.scrollTo(0, 0);
    } finally {
      running.current = false;
      setPending("");
    }
  }, []);

  function start(next: Action) {
    if (action === next && step !== "result" && !(inventory && sync) && !manual) return;
    if (!canLeave()) return;
    setAction(next);
    setBook(undefined);
    setReadiness(undefined);
    setResult(undefined);
    setSync(undefined);
    setTutorial(false);
    setName("");
    go("date");
  }

  const readSources = useCallback(async () => {
    setReadiness(undefined);
    go("sources");
    const { readiness: latest } = await request<{ readiness: PickWaveManifestReadiness }>("pick-waves/manifest?date=" + encodeURIComponent(date));
    if (latest.dispatchDate !== date) throw new Error("Check the dispatch date again.");
    setReadiness(latest);
  }, [date, go]);

  const check = useCallback(() => run("Checking manifest and inventory", readSources), [readSources, run]);
  const autoStart = useRef(signedIn && !backup && initialAction === "wave" && autoCheck);
  useEffect(() => {
    if (!autoStart.current) return;
    const timer = window.setTimeout(() => { autoStart.current = false; void check(); }, 0);
    return () => window.clearTimeout(timer);
  }, [check]);

  useEffect(() => {
    if (inventory || step !== "sources" || !readiness || readiness.canCreate || busy) return;
    const refresh = () => void check();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [step, inventory, readiness, busy, check]);

  useEffect(() => {
    if (!syncing) return;
    const timer = window.setInterval(() => setSeconds(s => s + 1), 1000);
    return () => window.clearInterval(timer);
  }, [syncing]);

  function updateInventory() {
    if (!connection) return;
    void run("Updating WMS inventory", async () => {
      setSeconds(0);
      setSync(undefined);
      scroll.current?.scrollTo(0, 0);
      const data = await request<{ sync: WmsInventorySyncSummary }>("wms-inventory/sync", { connectionId: connection.id });
      setSync(data.sync);
      if (inventory) notifyRelay(relay, { type: "temco-workflow-complete", action: "inventory" });
      else await readSources();
    });
  }

  async function refreshLocations() {
    const { locations: next } = await request<{ locations: string[] }>("pick-waves/locations");
    setLocations(next);
    setBook(current => current && ({ ...current, assignments: Object.fromEntries(
      Object.entries(current.assignments).filter(([, lane]) => !lane || next.includes(lane)),
    ) }));
  }

  function preview(file: File) {
    void run("Reading spreadsheet and finding routes", async () => {
      const form = new FormData();
      form.set("file", file);
      const [{ preview }] = await Promise.all([request<Pick<Workbook, "preview">>("pick-waves/preview", form), refreshLocations()]);
      setBook({ file, preview, assignments: {} });
      go("staging");
    });
  }

  function canLeave() {
    return !book || step === "result" || window.confirm("Leave spreadsheet import and discard these assignments?");
  }

  function create() {
    if (step !== "review" || !name.trim()) return;
    void run("Creating pick wave", async () => {
      let receipt: Receipt;
      if (book) {
        const form = new FormData();
        form.set("name", name.trim());
        form.set("file", book.file);
        form.set("routeMappings", JSON.stringify(routes.map(routeNumber => ({
          routeNumber, stagingLocation: book.assignments[routeNumber] || null,
        }))));
        try {
          receipt = await request<Receipt>("pick-waves", form);
        } catch (err) {
          if (err instanceof TypeError || err instanceof SyntaxError) {
            throw new Error("Could not confirm creation. Check All pick waves for this name before submitting again.");
          }
          throw err;
        }
      } else {
        if (!readiness?.canCreate || !readiness.manifest || !readiness.inventory) return;
        try {
          receipt = await request<Receipt>("pick-waves/manifest", {
            name: name.trim(), dispatchDate: date, connectionId: relay?.connectionId || connection?.id,
            manifestSnapshotId: readiness.manifest.id, inventorySyncId: readiness.inventory.id,
            stagingReview: readiness.staging?.reviewId ?? "",
          });
        } catch (err) {
          await readSources();
          throw err;
        }
      }
      setResult(receipt);
      go("result");
      notifyRelay(relay, { type: "temco-workflow-complete", action: "wave" });
    });
  }

  const inventoryButton = <div className="tf-row">
    <button className={inventory || !readiness?.inventory?.isFreshToday ? "tf-primary" : ""}
      disabled={!connection || busy} onClick={updateInventory}>{syncing ? "Updating… " + seconds + "s" : "Update Inventory"}</button>
    {!connection && <span className="tf-muted">{!api.status && !api.error ? "Checking WMS connection…" :
      relay ? "Reconnect this WMS tab with Connect Temco, then reopen Actions." :
      <>Open WMS and use <strong>Connect Temco</strong>. <a className="tf-text-link" href="/configuration" target="_blank" rel="noopener noreferrer">Connection settings ↗</a></>}</span>}
  </div>;
  const current = step === "result" ? 4 : step === "review" ? 2 : step === "sources" || step === "staging" ? 1 : 0;
  const manifest = readiness?.manifest;
  const stock = readiness?.inventory;
  return (
    <WorkflowFrame action={action} relay={relay} busy={busy} scroll={scroll} canClose={canLeave}
      navigation={{ wave: () => start("wave"), inventory: () => start("inventory") }}
      header={<button disabled={busy} onClick={() => { if (canLeave()) router.push("/tools/pick-waves"); }}>All pick waves</button>}>
      <div className="tf-row sl-between">
        <h1>{inventory ? "Update WMS inventory" : manual ? "Create from spreadsheet" : "Create pick wave"}</h1>
        {!inventory && step === "sources" && <button disabled={busy} onClick={() => go("date")}>{date} · Change date</button>}
      </div>
      <Progress steps={inventory ? ["WMS connection", "Update inventory", "Result"]
        : [manual ? "Spreadsheet" : "Dispatch date", manual ? "Stage routes" : "Manifest & inventory", "Review & create", "Result"]}
        current={inventory ? sync ? 3 : connection || syncing ? 1 : 0 : current}/>
      {error && <div className="tf-notice tf-error" role="alert">{error}</div>}
      {busy && <p className="tf-notice" role="status">{pending}… {syncing && "Keep this window and WMS open. The LPN report can take a few minutes."}</p>}
      {!signedIn ? <SignInPrompt/> : inventory ? (
        <section className="tf-card">
          {sync ? <>
            <SyncReceipt sync={sync}/>
            <div className="tf-row">
              <a className="tf-link" href="/tools/inventory" target="_blank" rel="noopener noreferrer">View inventory ↗</a>
              <button className="tf-primary" onClick={() => start("wave")}>Create Pick Wave →</button>
            </div>
          </> : <>
            <h2>Refresh inventory and incoming shipments</h2>
            <p className="tf-muted">TemcoTools will download the LPN report and open ASNs from this WMS connection and update Inventory Manager for pick waves, put-away and finals. WMS records stay unchanged.</p>
            {connection && <p className="tf-notice tf-good">✓ WMS connected {connection.dmpUser && "· " + connection.dmpUser}</p>}
            {inventoryButton}
          </>}
        </section>
      ) : step === "date" ? (
        <form className="tf-card" onSubmit={e => { e.preventDefault(); void check(); }}>
          <h2>What date is this pick wave for?</h2>
          <p className="tf-muted">Use the latest route manifest for your dispatch date. Both the manifest and inventory must have been loaded today in Shakopee.</p>
          <DispatchDate value={date} today={today} tomorrow={tomorrow} onChange={setDate}/>
          <div className="tf-row sl-between">
            <button className="tf-primary" disabled={!date || busy}>Check manifest &amp; inventory →</button>
            <button type="button" className="tf-small" disabled={busy} onClick={() => go("upload")}>Spreadsheet backup</button>
          </div>
        </form>
      ) : step === "sources" ? (
        <>
          {sync && <SyncReceipt sync={sync}/>}
          {readiness && <>
            <section className="tf-card">
              <div className="tf-row sl-between">
                <h2>Route manifest · {date}</h2>
                <a className="tf-text-link" target="_blank" rel="noopener noreferrer" href={"/tools/manifests?date=" + date}>View manifests ↗</a>
              </div>
              <div className={"tf-notice tf-row sl-between" + (manifest?.isFreshToday ? " tf-good" : "")}>
                <div>
                  <strong>{manifest?.isFreshToday ? "✓ Loaded today" : manifest ? "Reload this manifest today" : "No manifest for this date"}</strong>
                  {manifest && <p>Revision {manifest.revision} · {manifest.routeCount} routes · {manifest.physicalCount} physical items · {centralTime(manifest.loadedAt)} CT</p>}
                </div>
                {manifest?.isFreshToday && <button aria-expanded={tutorial} onClick={() => setTutorial(!tutorial)}>{tutorial ? "Hide tutorial" : "View tutorial"}</button>}
              </div>
            </section>
            {(!manifest?.isFreshToday || tutorial) && <ManifestGuide date={date}/>}
            <section className="tf-card">
              <div className="tf-row sl-between">
                <h2>WMS inventory</h2>{inventoryButton}
              </div>
              <div className={"tf-notice" + (stock?.isFreshToday ? " tf-good" : "")}>
                <strong>{stock?.isFreshToday ? "✓ Updated today" : "Update inventory before building this wave"}</strong>
                {stock && <p>{stock.uniqueLpns.toLocaleString()} LPNs · {centralTime(stock.createdAt)} CT</p>}
              </div>
            </section>
            {readiness.staging && !readiness.canCreate && <div className="tf-notice">{readiness.warnings.join(" ")} <a className="tf-text-link" href={"/tools/staging-lanes?date=" + date}>Review staging →</a></div>}
          {readiness.existingWave && <div className="tf-notice" role="alert">
              These sources already produced a wave. Load a new manifest revision or refresh inventory to build another.{" "}
              <a className="tf-text-link" href={"/tools/pick-waves/" + encodeURIComponent(readiness.existingWave.id)}>Open {readiness.existingWave.name} →</a>
            </div>}
          </>}
          <div className="tf-row sl-between">
            <button disabled={busy} onClick={check}>Check again</button>
            <button className="tf-primary" disabled={busy || !readiness?.canCreate} onClick={() => go("review")}>Review pick wave →</button>
          </div>
        </>
      ) : step === "upload" ? (
        <section className="tf-card">
          <h2>Choose a pick list</h2>
          <p className="tf-muted">Use an exported Excel workbook when the manifest is unavailable. Include route numbers and a scannable column such as LPN or order number. You’ll assign staging lanes next.</p>
          <label className="tf-field">Pick spreadsheet (.xlsx)
            <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" disabled={busy}
              onChange={event => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) preview(file);
              }}/>
          </label>
          <div><button disabled={busy} onClick={() => go("date")}>← Use manifest &amp; inventory</button></div>
        </section>
      ) : step === "staging" && book ? (
        <SpreadsheetStaging book={book} locations={locations} busy={busy} onChange={setBook}
          onRefresh={() => void run("Refreshing locations", refreshLocations)}
          onReplace={() => { setBook(undefined); go("upload"); }} onReview={() => go("review")}/>
      ) : step === "review" ? (
        <form className="tf-card" onSubmit={e => { e.preventDefault(); create(); }}>
          <h2>Review before creating</h2>
          {book ? <>
            <p><strong>{book.file.name}</strong> · {book.preview.itemCount} items · {routes.length} routes</p>
            <div className="tf-row sl-key">{routes.map(route => <span key={route} data-kind={book.assignments[route] ? "move" : "clear"}>{route} → {book.assignments[route] || "No location"}</span>)}</div>
            {(!routes.length || unstaged.length > 0) && <p className="tf-notice">Items without a staging lane may need a location before printing.</p>}
          </> : manifest && stock && <>
            <p><strong>{date} · Revision {manifest.revision}</strong> · {manifest.routeCount} routes · {manifest.physicalCount} physical items</p>
            <p className="tf-muted">Match against {stock.uniqueLpns.toLocaleString()} inventory LPNs from {centralTime(stock.createdAt)} CT. Service and accessory lines are skipped.</p>
            {readiness?.staging ? <>
              <p className="tf-notice">{readiness.staging.pending
                ? "Creating the wave also saves truck lanes in TemcoTools. Reload the manifest after drivers are assigned, then check Staging Lanes for moves."
                : "Using the truck lanes matched to the new SH assignments. Check any moves before picking."}</p>
              <div className="tf-row sl-key">{readiness.staging.lanes.map(l =>
                <span key={l.route} data-kind={l.previous && l.previous !== l.lane ? "clear" : "open"}>
                  {l.route} · {l.previous && l.previous !== l.lane && l.previous + " → "}{l.lane}
                </span>)}</div>
            </> : <p className={connection ? "tf-notice tf-good" : "tf-notice"}>{connection
              ? "✓ WMS connected. Matching routes will use their WMS staging locations."
              : "WMS is disconnected. Connect for automatic staging or assign missing lanes on the wave before printing."}</p>}
          </>}
          <label className="tf-field">Pick-wave name
            <input maxLength={120} required disabled={busy} value={name} onChange={e => setName(e.target.value)} placeholder="Morning dispatch"/>
          </label>
          <div className="tf-row sl-between">
            <button type="button" disabled={busy} onClick={() => book ? go("staging") : void check()}>← {book ? "Edit staging" : "Check sources"}</button>
            <button className="tf-primary" disabled={busy || !name.trim()}>{busy ? "Creating…" : "Create Pick Wave"}</button>
          </div>
        </form>
      ) : result && (
        <section className="tf-card">
          <h2>Pick wave created</h2>
          <p className="tf-notice tf-good" role="status">✓ {result.pickWave.name} · {result.pickWave._count.items} items
            {result.matching && " · " + result.matching.matchedLpnCount + " matched LPNs · " + result.autoMappedStagingCount + " routes staged automatically"}</p>
          {!!result.matching?.unmatchedLines && <p className="tf-notice">{result.matching.unmatchedLines} manifest lines had no matching inventory LPN. Review them in the wave.</p>}
          {!!unstaged.length && <p className="tf-notice">Check staging before printing for {unstaged.join(", ")}.</p>}
          <div className="tf-row">
            <a className="tf-link tf-primary" href={"/tools/pick-waves/" + encodeURIComponent(result.pickWave.id)}>Open pick wave →</a>
            <Link className="tf-link" href="/tools/pick-waves">All pick waves</Link>
          </div>
        </section>
      )}
    </WorkflowFrame>
  );
}
