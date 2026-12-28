"use client";

import { nextDispatchDay } from "@/lib/pick-waves-manifest-core";
import { useEffect, useRef, useState } from "react";
import { dmpProgress, type DmpLaunch } from "@/lib/dmp-relay";
import { lookupNames, parseLookup, type Lookup } from "@/lib/dmp-core";
import type { SyncPlan, SyncProgress, SyncReport } from "@/lib/dmp-deliveries";

type Preview = Omit<SyncPlan, "seeds"> & { digest: string; orders: number; physicalOrders: number; targetedDates: number };
function notify(launch: DmpLaunch | null, state: Parameters<typeof dmpProgress>[1], run?: SyncProgress) {
  if (launch && window.opener && !window.opener.closed)
    window.opener.postMessage(dmpProgress(launch, state, run), launch.openerOrigin);
}
type Props = { initialDispatch?: string; launch: DmpLaunch | null; today: string; bookmark: string; connectionId?: string; prepare: (lookup: Lookup) => void };
const stamp = (s: string) =>
  new Date(s).toLocaleString("en-US", {
    timeZone: "America/Chicago",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
async function request<T>(action: string, fields: object = {}): Promise<T> {
  const response = await fetch("/api/dmp/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, ...fields }),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || "Check saved progress before continuing.");
  return result;
}
const defaultBudget = 0;
const card = "rounded-2xl bg-base-100 border border-base-300 p-5 space-y-4 min-w-0";
const phase: Record<string, string> = {
  dates: "Delivery dates",
  orders: "Order history",
  fallback: "Missing identifiers",
  review: "Review limit",
  complete: "Complete",
  cancelled: "Cancelled",
  limited: "Partial",
};

function Cooldown({ run, running }: { run: SyncProgress; running: boolean }) {
  const [remaining, setRemaining] = useState(run.pacing?.retryMs ?? 0);
  useEffect(() => {
    const until = Date.now() + (run.pacing?.retryMs ?? 0);
    const tick = () => {
      const left = until - Date.now();
      setRemaining(left);
      if (left <= 0) clearInterval(timer);
    };
    const timer = setInterval(tick, 500);
    tick();
    return () => clearInterval(timer);
  }, [run]);
  if (remaining <= 0) return null;
  return (
    <p className="alert alert-warning" role="status">
      DMP is busy. {running ? "Retrying automatically in" : "Resume in"} {Math.ceil(remaining / 1000)} sec
    </p>
  );
}

function SyncSpeed({ run, running }: { run: SyncProgress; running: boolean }) {
  const p = run.pacing;
  if (!p) return null;
  const remaining = run.total + run.deferred - run.completed;
  const seconds = p.perMinute && remaining && run.phase !== "dates" && running && !p.retryMs
    ? Math.ceil(60 * remaining / p.perMinute) : null;
  const metrics = [
    ["Checks / min", p.perMinute ?? "—"],
    ["Parallel limit", p.limit],
    ["Avg response", p.responseMs == null ? "—" : p.responseMs + " ms"],
    ["Queue ETA", seconds ? (seconds < 60 ? "~" + seconds + " sec" : "~" + Math.ceil(seconds / 60) + " min") : "—"],
  ];
  return (
    <>
      <dl className="grid grid-cols-2 gap-3 rounded-xl bg-base-200 p-3 sm:grid-cols-4">
        {metrics.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs opacity-75">{label}</dt>
            <dd className="font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {p.retryMs > 0 && <Cooldown run={run} running={running} />}
    </>
  );
}

export default function DmpSyncPanel({ initialDispatch, launch, today, connectionId, bookmark, prepare }: Props) {
  const requestedDispatch = launch?.dispatch ?? initialDispatch;
  const [dispatch, setDispatch] = useState(requestedDispatch ?? nextDispatchDay(today));
  const [mode, setMode] = useState<string>(launch?.mode ?? "morning");
  const [budget, setBudget] = useState(defaultBudget);
  const [plan, setPlan] = useState<Preview>();
  const [runs, setRuns] = useState<SyncProgress[]>([]);
  const [admin, setAdmin] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [pausing, setPausing] = useState(false);
  const [view, setView] = useState<{ run: SyncProgress; report: SyncReport }>();
  const pause = useRef(false);
  const active = runs.find((r) => !r.finished);
  const options = { mode, dispatch, budget };
  async function checkStatus() {
    const data = await request<{ runs: SyncProgress[]; admin: boolean }>("status");
    setRuns(data.runs);
    setAdmin(data.admin);
    return data.runs.find(r => !r.finished);
  }
  async function handle(fn: () => Promise<void>) {
    setError("");
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      notify(launch, "error");
      setError(e instanceof Error ? e.message : "Check saved progress.");
      await checkStatus().catch(() => {});
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    pause.current = false;
    let disposed = false;
    const timer = setTimeout(async () => {
      try {
        const current = await checkStatus();
        if (disposed || !launch) return;
        if (current) {
          if (current.mine) notify(launch, "paused", current);
          else notify(launch, "error");
          return;
        }
        // Opening the widget can preview saved data, but never starts a DMP request.
        const preview = await request<Preview>("preview", { mode: launch.mode, dispatch: launch.dispatch, budget: defaultBudget });
        if (disposed) return;
        setPlan(preview);
        notify(launch, "preview");
      } catch (e) {
        if (disposed) return;
        notify(launch, "error");
        setError(e instanceof Error ? e.message : "Unable to load saved progress. Refresh to try again.");
      } finally {
        if (!disposed) setBusy(false);
      }
    }, 0);
    return () => {
      disposed = true;
      clearTimeout(timer);
      pause.current = true;
    };
  }, [launch]);
  async function show(run: SyncProgress) {
    const report = await request<SyncReport>("report", { id: run.id });
    setView({ run, report });
  }
  async function run(action: string) {
    pause.current = false;
    setPausing(false);
    setView(undefined);
    let result = await request<SyncProgress>(action, {
      ...options,
      connectionId,
      id: active?.id,
      digest: plan?.digest,
    });
    setPlan(undefined);
    while (true) {
      const row = result;
      notify(launch, pause.current ? "paused" : "running", row);
      setRuns((old) => [row, ...old.filter((r) => r.id !== row.id)].slice(0, 12));
      if (result.finished || result.phase === "review") {
        if (result.phase !== "cancelled") await show(result);
        break;
      }
      if (result.error || pause.current) break;
      if (result.pacing?.retryMs) {
        const until = Date.now() + result.pacing.retryMs;
        while (!pause.current && Date.now() < until)
          await new Promise((resolve) => setTimeout(resolve, Math.min(200, until - Date.now())));
        if (pause.current) {
          notify(launch, "paused", row);
          break;
        }
      }
      result = await request<SyncProgress>("step", { connectionId, id: result.id });
    }
    setPausing(false);
  }
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_17rem]">
      <div className="min-w-0 space-y-5">
        {error && (
          <p className="alert alert-error" role="alert">
            {error}
          </p>
        )}
        {!connectionId && launch && !busy && (
          <p className="alert alert-warning">Check the original DMP tab. If you reconnected, close this window and reopen Actions there.</p>
        )}
        {!connectionId && !launch && (
          <p className="text-sm">
            Sign in to{" "}
            <a className="link" target="_blank" rel="noreferrer" href="https://dmp.extapps.homedepot.com/">
              DMP
            </a>{" "}
            and run{" "}
            <a className="link link-primary" href="/configuration#relays">
              {bookmark}
            </a>{" "}
            in that tab. Choose a tab above if several are connected. You can review saved reports while DMP
            is disconnected.
          </p>
        )}
        {!active ? (
          <section className={card}>
            <div>
              <h2 className="text-xl font-semibold">Prepare the delivery sync</h2>
              <p className="text-sm mt-1">
                Refresh Inventory and load the dispatch manifest first. The sync saves shared DMP history
                without changing warehouse records.
              </p>
            </div>
            <fieldset
              disabled={busy}
              className="grid gap-3 sm:grid-cols-3"
              onChange={() => setPlan(undefined)}
            >
              <label className="text-sm">
                Coverage
                <select className="select mt-1 w-full" disabled={!!launch} value={mode} onChange={(e) => setMode(e.target.value)}>
                  <option value="morning">Morning sync · Audit / Finals</option>
                  <option value="date">One date</option>
                </select>
              </label>
              <label className="text-sm">
                Dispatch date
                <input
                  className="input mt-1 w-full min-w-0"
                  type="date"
                  disabled={!!launch}
                  value={dispatch}
                  onChange={(e) => setDispatch(e.target.value)}
                />
              </label>
              <label className="text-sm">
                Follow-up checks
                <select
                  className="select mt-1 w-full"
                  value={budget}
                  onChange={(e) => setBudget(+e.target.value)}
                >
                  <option value={0}>All remaining</option>
                  {[10, 25, 50].map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
            </fieldset>
            {plan ? (
              <div className="rounded-xl bg-base-200 p-4 space-y-3 text-sm">
                <strong>
                  {plan.dates.length} date {plan.dates.length === 1 ? "lookup" : "lookups"} · {" "}
                  {plan.budget ? "pause every " + plan.budget + " checks" : "all follow-ups"}
                </strong>
                <div className="flex flex-wrap gap-2">
                  {plan.dates.map((day) => (
                    <span className="badge badge-outline" key={day}>
                      {day}
                    </span>
                  ))}
                </div>
                {plan.mode === "morning" && (
                  <p>
                    {plan.orders} candidate orders from manifests, physical inventory, WMS and prior deliveries. Each of the {plan.physicalOrders} valid physical inventory orders gets a separate
                    history and notes check, even if it appears in a date search. Inventory
                    sync · {plan.inventoryAt ? stamp(plan.inventoryAt) + " CT" : "none recorded"}.
                  </p>
                )}
                {plan.targetedDates > 0 && (
                  <p>
                    For {plan.targetedDates} additional {plan.targetedDates === 1 ? "date" : "dates"}, DMP will
                    check the relevant orders individually and verify missing delivery IDs.
                  </p>
                )}
                {!!plan.skippedDates && (
                  <p className="text-warning-content bg-warning p-2 rounded">
                    Some appointments on {plan.skippedDates} future {plan.skippedDates === 1 ? "date" : "dates"} have no usable order or delivery ID. This sync will be partial.
                  </p>
                )}
                <p>
                  Dates are checked one at a time. Follow-ups adjust to DMP’s speed, up to four at once. Keep this window open. You can pause and resume.
                </p>
                <button
                  className="btn btn-primary"
                  disabled={!connectionId || busy}
                  onClick={() => handle(() => run("start"))}
                >
                  Start sync
                </button>
              </div>
            ) : (
              <button
                className="btn btn-primary"
                disabled={busy || !dispatch}
                onClick={() => handle(async () => {
                  setPlan(await request<Preview>("preview", options));
                  notify(launch, "preview");
                })}
              >
                Preview sync
              </button>
            )}
          </section>
        ) : (
          <section className={card}>
            <h2 className="text-xl font-semibold">
              {phase[active.phase]} · {active.dispatch}
            </h2>
            {requestedDispatch && requestedDispatch !== active.dispatch && (
              <p className="alert alert-warning">An earlier sync is unfinished. Resolve it before starting the requested sync for {requestedDispatch}.</p>
            )}
            <p className="text-sm" role="status">
              {active.completed} of {active.total + active.deferred} checks processed {active.next && " · " + active.next}
            </p>
            <progress
              className="progress progress-primary w-full"
              value={active.completed}
              max={active.total + active.deferred}
            />
            <SyncSpeed run={active} running={busy && active.mine && !active.error && !pausing} />
            {active.recovery && <p className="alert alert-info">{active.recovery}</p>}
            {!!active.failed && !active.error && <p className="text-sm">{active.failed} rejected or skipped checks · see lookup history</p>}
            {active.error && <p className="alert alert-warning">{active.error}</p>}
            {!active.mine ? (
              <p>Another operator started this sync. Refresh to see their progress.</p>
            ) : active.phase === "review" ? (
              <p>
                {active.deferred} checks remain. Review the queue below, run another batch, or save a partial
                report.
              </p>
            ) : (
              <p className="text-sm">
                Keep this page open while running. After a pause, resume from the first unfinished check.
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              {busy && active.mine && active.phase !== "review" && (
                <button
                  className="btn"
                  disabled={pausing}
                  onClick={() => {
                    pause.current = true;
                    setPausing(true);
                  }}
                >
                  {pausing ? "Pausing…" : "Pause after active checks"}
                </button>
              )}
              {!busy && active.mine && active.budget > 0 && (
                <button className="btn btn-primary" disabled={!connectionId} onClick={() => handle(() => run("all"))}>
                  Resume all remaining
                </button>
              )}
              {!busy &&
                active.mine &&
                (active.phase === "review" ? (
                  <>
                    <button
                      className="btn btn-outline"
                      disabled={!connectionId}
                      onClick={() => handle(() => run("extend"))}
                    >
                      Check next {Math.min(active.budget, active.deferred)}
                    </button>
                    <button className="btn" onClick={() => handle(() => run("finish"))}>
                      Save partial report
                    </button>
                  </>
                ) : (
                  <button
                    className={active.budget ? "btn btn-outline" : "btn btn-primary"}
                    disabled={!connectionId}
                    onClick={() => handle(() => run("step"))}
                  >
                    {active.budget ? "Resume current batch" : "Resume sync"}
                  </button>
                ))}
              {active.phase === "review" && view?.run.id !== active.id && (
                <button className="btn" disabled={busy} onClick={() => handle(() => show(active))}>
                  Review queue
                </button>
              )}
              {!busy && (active.mine || admin) && (
                <button
                  className="btn btn-ghost text-error"
                  onClick={() => {
                    if (confirm("Close this run without updating the shared delivery records?"))
                      void handle(() => run("cancel"));
                  }}
                >
                  Cancel sync
                </button>
              )}
            </div>
          </section>
        )}
        {view && <Results key={view.run.id} {...view} prepare={prepare} />}
      </div>
      <aside className={card}>
        <div className="flex justify-between items-center">
          <h2 className="font-semibold">Warehouse history</h2>
          <button className="btn btn-xs btn-ghost" disabled={busy} onClick={() => handle(async () => { await checkStatus(); })}>
            Refresh
          </button>
        </div>
        {!runs.length && <p className="text-sm">{busy ? "Loading…" : "No syncs yet."}</p>}
        {runs.map((r) => (
          <button
            className="block text-left border-t border-base-300 pt-3 w-full hover:text-primary aria-pressed:text-primary"
            disabled={busy || (!r.finished && r.phase !== "review")}
            key={r.id}
            aria-pressed={r.id === view?.run.id}
            onClick={() => handle(() => show(r))}
          >
            <strong className="text-sm">{stamp(r.started)} CT</strong>
            <span className="block text-xs mt-1">
              {phase[r.phase]} · {r.completed} checks · {r.dispatch}
            </span>
          </button>
        ))}
      </aside>
    </div>
  );
}

function Results({
  run,
  report,
  prepare,
}: {
  run: SyncProgress;
  report: SyncReport;
  prepare: Props["prepare"];
}) {
  const [query, setQuery] = useState("");
  const [flag, setFlag] = useState("");
  const [limit, setLimit] = useState(40);
  const reviews = new Map<string, SyncReport["issues"]>();
  for (const issue of report.issues) {
    const key = issue.order || issue.msn || issue.id || "";
    if (!reviews.has(key)) reviews.set(key, []);
    reviews.get(key)!.push(issue);
  }
  const reviewLabel = reviews.size + (reviews.size === 1 ? " order to review" : " orders to review");
  const counts = new Map<string, number>();
  for (const d of report.decisions) counts.set(d.flag, (counts.get(d.flag) ?? 0) + 1);
  const rows = report.decisions.filter(
    ({ delivery: d, flag: f }) =>
      (!flag || flag === f) &&
      [d.order, d.id, d.day, ...(d.returnChecks ?? []).map(r => r.request),
        ...d.lines.flatMap((l) => [l.msn, l.model, l.sku, l.serial, l.relatedUnit?.request, ...(l.returnChecks?.map(r => r.request) ?? [])])]
        .join(" ")
        .includes(query.trim().toUpperCase()),
  );
  return (
    <section className={card}>
      <h2 className="text-xl font-semibold">
        {phase[run.phase]} · {stamp(run.started)} CT
      </h2>
      <p className="text-sm">
        {report.decisions.length} delivery IDs · {run.dates.length} planned dates · {reviewLabel}
      </p>
      <p className="text-xs">
        Inventory checkpoint · {report.inventoryAt ? stamp(report.inventoryAt) + " CT" : "none"} · Dates{" "}
        {run.dates.join(", ")}
        {report.marsAt && <> · MARS export {stamp(report.marsAt)} CT</>}
      </p>
      {run.phase !== "complete" && (
        <p className="alert alert-warning">
          {run.phase === "limited" ? "Partial coverage saved." : "Unpublished observations."}{" "}
          {run.skippedDates > 0 && run.skippedDates + " future dates omitted."}
        </p>
      )}
      {report.deferred.length > 0 && (
        <details open className="text-sm">
          <summary className="cursor-pointer font-medium">
            {report.deferred.length} outstanding checks
          </summary>
          <div className="max-h-40 overflow-auto">
            {report.deferred.map((t) => (
              <div key={t.kind + t.query}>
                {lookupNames[t.kind]} · {t.query} · {t.reason}
              </div>
            ))}
          </div>
        </details>
      )}
      {!!report.recovered.length && (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">Orders recovered by MSN ({report.recovered.length})</summary>
          {report.recovered.map((r,i)=><p className="break-words" key={i}>
            {r.msn} → <button className="link" onClick={()=>prepare({kind:"order",query:r.order})}>{r.order}</button> · {r.source || "Missing order"}
          </p>)}
        </details>
      )}
      {reviews.size > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">Review by order ({reviews.size})</summary>
          <div className="max-h-72 divide-y divide-base-300 overflow-auto">
            {[...reviews].map(([key, issues]) => {
              const lookup = parseLookup("order", issues[0].order);
              return (
                <div key={key} className="break-words py-2">
                  {lookup ? (
                    <button className="link font-medium" onClick={() => prepare(lookup)}>
                      {lookup.query}
                    </button>
                  ) : (
                    <span className="break-all">{issues[0].order || "Missing order"}</span>
                  )}
                  {issues.map((s, i) => (
                    <p key={i}>
                      {s.lpn && `${s.lpn} · ${s.sku} · ${s.serial || "No serial"} · `}
                      {s.msn && `MSN ${s.msn} · `}
                      {s.id && `Delivery ${s.id} · `}
                      {s.dmpDays
                        ? `Expected ${s.day} · DMP ${s.dmpDays.join(", ")}`
                        : [s.day, s.reason].filter(Boolean).join(" · ")}
                    </p>
                  ))}
                </div>
              );
            })}
          </div>
        </details>
      )}
      <details className="text-sm">
        <summary className="cursor-pointer">Lookup history · {report.jobs.length}</summary>
        <div className="max-h-52 overflow-auto">
          {report.jobs.map((j) => (
            <p key={j.kind + j.query}>
              {j.query} · {j.reason} ·{" "}
              {j.error || (j.checked ? stamp(j.checked) + " CT · " + j.count + " results" : "Pending")} ·{" "}
              {j.attempts} attempts
            </p>
          ))}
        </div>
      </details>
      <div className="flex gap-2 flex-wrap">
        {["", ...counts.keys()].map((f) => (
          <button
            key={f}
            className={"btn btn-sm " + (flag === f ? "btn-primary" : "btn-outline")}
            aria-pressed={flag === f}
            onClick={() => {
              setFlag(f);
              setLimit(40);
            }}
          >
            {f || "All"} {f ? counts.get(f) : report.decisions.length}
          </button>
        ))}
      </div>
      <input
        className="input w-full"
        placeholder="Order, MSN, delivery ID, date, model, SKU, serial or MARS request"
        aria-label="Filter deliveries"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setLimit(40);
        }}
      />
      {!rows.length && <p>No matching deliveries.</p>}
      <div className="divide-y divide-base-300">
        {rows.slice(0, limit).map(({ delivery: d, reason, flag: f, nextDay }) => (
          <details className="py-3 text-sm break-words" key={d.id}>
            <summary className="cursor-pointer">
              <strong>{d.order || "No order number"}</strong> · {d.day} · {f} {nextDay && " → " + nextDay}
              <span className="block text-xs mt-1 opacity-75">
                #{d.id} · {d.lines.map((l) => l.model || l.sku).join(", ")} · {d.outcome}
              </span>
            </summary>
            <div className="mt-3 space-y-2">
              <p>{reason}</p>
              {d.lines.map((l, i) => (
                <p key={i}>
                  {l.quantity} × {l.model} · SKU {l.sku || "—"} · MSN {l.msn || "—"} · Serial{" "}
                  {l.serial || "—"}{l.status && " · " + l.status}
                  {l.cancelled && <strong className="text-error"> · Cancelled line</strong>}
                  {l.returnChecks?.map(r => <span key={r.request} className="block font-medium">
                    MARS #{r.request} · {r.state} {r.status} {r.reason}
                  </span>)}
                  {l.relatedUnit && <span className="block font-medium">
                    {l.relatedUnit.kind} · Delivery #{l.relatedUnit.delivery} · MSN {l.relatedUnit.msn} · Serial {l.relatedUnit.serial}
                  </span>}
                  {l.links?.map((link, n) => <span className="block font-medium" key={n}>
                    {[link.kind, link.order, link.delivery, link.line, link.serial].filter(Boolean).join(" · ")}
                  </span>)}
                </p>
              ))}
              {d.originalMsn && <p>Original MSN {d.originalMsn}</p>}
              {d.returnChecks?.filter(r => !d.lines.some(l => l.model === r.model && l.serial === r.serial))
                .map(r => <p className="text-xs" key={[r.request,r.serial].join("/")}>
                  Order note outside these lines · MARS #{r.request} · {r.model} · Serial {r.serial} · {r.state}
                </p>)}
              {d.links?.map((link, i) => <p className="font-medium" key={i}>
                {[link.kind, link.order, link.delivery, link.line, link.serial].filter(Boolean).join(" · ")}
              </p>)}
              {!!d.reviewSignals?.length && <p>Review · {d.reviewSignals.join(", ")}</p>}
              {!!d.notes?.length && <details>
                <summary className="cursor-pointer font-medium">Delivery notes ({d.notes.length})</summary>
                {d.notes.map((note, i) => {
                  const meta = d.noteMetadata?.[i];
                  return <div key={i} className="border-t border-base-300 py-2">
                    {meta && <p className="text-xs opacity-75">{[
                      meta.label, meta.deliveryNoteType, meta.createTimeStamp,
                      meta.lastUpdTimeStamp && meta.lastUpdTimeStamp !== meta.createTimeStamp && "Updated " + meta.lastUpdTimeStamp,
                      meta.companyName, meta.lastUpdUserId, meta.poNumber && "PO " + meta.poNumber,
                      meta.workOrderNo && "Work order " + meta.workOrderNo,
                      meta.lineNumber && [meta.lineType, "Line " + meta.lineNumber].filter(Boolean).join(" "),
                    ].filter(Boolean).join(" · ")}</p>}
                    <p className="whitespace-pre-wrap">{note}</p>
                  </div>;
                })}
              </details>}
              {d.events.map((e, i) => (
                <div key={i} className="text-xs">
                  {e.at} · {e.description}
                </div>
              ))}
              <button
                className="btn btn-sm"
                onClick={() =>
                  prepare(d.order ? { kind: "order", query: d.order } : { kind: "id", query: d.id })
                }
              >
                Prepare individual lookup
              </button>
            </div>
          </details>
        ))}
      </div>
      {rows.length > limit && (
        <button className="btn" onClick={() => setLimit(limit + 40)}>
          Show more ({rows.length - limit} remaining)
        </button>
      )}
    </section>
  );
}
