"use client";
import { useEffect, useState, useRef } from "react";
import { sthOrigin, dmpProgress, type SthLaunch } from "@/lib/dmp-relay";
import type { RelayStatus } from "@/lib/api-relay/types";
import type { SthRun, SthReport, SthPlan } from "@/lib/sth";

const card = "rounded-2xl bg-base-100 border border-base-300 p-5 space-y-4 min-w-0";
const stamp = (iso: string) =>
  new Date(iso).toLocaleString("en-US", {
    timeZone: "America/Chicago",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
async function request<T>(action: string, fields: object = {}): Promise<T> {
  const res = await fetch("/api/dmp/sth", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, ...fields }),
  });
  const data = await res.json();
  if (!res.ok) throw Error(data.error || "Refresh to check saved progress.");
  return data;
}
function notify(launch: SthLaunch | null, state: Parameters<typeof dmpProgress>[1], run?: SthRun) {
  if (launch && window.opener && !window.opener.closed)
    window.opener.postMessage(dmpProgress(launch, state, run), launch.openerOrigin);
}
function statusLabel(r: SthReport["rows"][number]) {
  return (
    [r.detail?.status, r.deliveryStatus]
      .map((x) => x?.trim().toUpperCase())
      .find((x) => x && x !== "NA" && x !== "N/A") || "Unreported"
  );
}
function WindowTime({ start, end }: { start?: string | null; end?: string | null }) {
  if (!start) return <>—</>;
  return (
    <>
      {start.slice(0, 10)}
      <div className="text-xs">
        {start.slice(11, 16)}
        {end &&
          " – " + (end.slice(0, 10) === start.slice(0, 10) ? "" : end.slice(0, 10) + " ") + end.slice(11, 16)}
      </div>
    </>
  );
}
function Report({ report }: { report: SthReport }) {
  const [query, setQuery] = useState("");
  const { run, rows } = report;
  if (run.mode === "mars")
    return (
      <section className={card} role="status">
        <h2 className="text-xl font-semibold text-success">MARS sync complete</h2>
        <p>
          {run.marsCount} Shakopee return requests synced {run.marsAt && stamp(run.marsAt)} CT.
        </p>
        <p>Refresh the audit worklist to see updated returns. STH schedules are unchanged.</p>
      </section>
    );
  const term = query.trim().toUpperCase();
  const visible = rows.filter((r) =>
    [
      r.workOrder,
      r.customerOrderNumber,
      r.scheduledDeliveryDate,
      r.promisedDeliveryDate,
      r.deliveryStartDateTime,
      r.detail?.deliveryStartDateTime,
      r.detailFrom ? "Saved completion" : r.byOrder ? "Order lookup" : "Schedule",
      r.deliveryStatus,
      statusLabel(r),
      r.detail?.promiseDate,
      ...(r.detail?.items.flatMap((i) => [i.skuNumber, i.modelNumber, i.internetSkuNumber]) ?? []),
    ]
      .join(" ")
      .toUpperCase()
      .includes(term),
  );
  return (
    <section className={card}>
      <h2 className="font-semibold text-xl">Ship to Home · {run.order || run.dispatch}</h2>
      <p>
        {rows.length} work orders · {new Set(rows.map((r) => r.customerOrderNumber)).size} customer orders ·{" "}
        {run.order ? "Shakopee" : run.dates.join(" · ")}
      </p>
      <p className="text-sm">
        A different window can indicate a follow-up. A completed work order does not confirm delivery of every
        component.
      </p>
      {run.marsCount && run.marsAt && (
        <p className="text-success font-semibold">
          MARS · {run.marsCount} requests synced at {stamp(run.marsAt)} CT
        </p>
      )}
      {!!run.reused && (
        <p className="text-sm">
          {run.reused} completed work orders used saved details. Choose Look up customer order to check one
          again.
        </p>
      )}
      {!run.order && !!run.followUps && (
        <p>
          {run.followUps} customer orders checked outside the date search ·{" "}
          {rows.filter((r) => r.byOrder && !r.detailFrom).length} additional reservations
        </p>
      )}
      {!!report.rejected?.length && (
        <div className="alert alert-warning">
          <div>
            STH rejected these lookups. Delivery status remains unknown.
            {report.rejected.map((r) => (
              <div key={r.order}>
                {r.order} · HTTP {r.status}
              </div>
            ))}
          </div>
        </div>
      )}
      {run.order && !report.rejected?.length && !rows.length && (
        <p className="alert alert-warning">
          No Shakopee reservation returned for {run.order}. The order’s status is unknown.
        </p>
      )}
      {!!report.unmatched?.length && (
        <details className="p-3 rounded-lg bg-warning/10">
          <summary className="cursor-pointer font-semibold">
            {report.unmatched.length} work orders still unmatched · status unknown
          </summary>
          {report.unmatched.map((t) => (
            <div key={t.work}>{t.work}</div>
          ))}
        </details>
      )}
      {rows.length > 0 && (
        <>
          <input
            className="input input-bordered w-full"
            aria-label="Search STH results"
            placeholder="Work order, SKU, model, date or status"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="overflow-x-auto">
            <table className="table table-zebra">
              <thead>
                <tr>
                  <th>Work order</th>
                  <th>Scheduled</th>
                  <th>Search window</th>
                  <th>Detail window</th>
                  <th>Promised</th>
                  <th>Status</th>
                  <th>SKU × qty</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => {
                  const d = r.detail!;
                  const status = statusLabel(r);
                  return (
                    <tr key={r.reservationId}>
                      <td className="whitespace-nowrap">
                        <strong>{r.workOrder}</strong>
                        <div className="text-xs">{d.service}</div>
                        {r.detailFrom && (
                          <div className="text-xs mt-1">
                            <span className="badge badge-outline badge-sm">Saved completion</span>
                            <br />
                            {stamp(r.detailFrom)} CT
                          </div>
                        )}
                        {r.byOrder && !r.detailFrom && (
                          <span className="badge badge-info badge-sm">Order lookup</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap">{r.scheduledDeliveryDate}</td>
                      <td className="whitespace-nowrap">
                        <WindowTime start={r.deliveryStartDateTime} end={r.deliveryEndDateTime} />
                        {r.deliveryStartDateTime &&
                          (r.deliveryStartDateTime.slice(0, 10) !== r.scheduledDeliveryDate ||
                            (d.deliveryStartDateTime &&
                              d.deliveryStartDateTime.slice(0, 10) !==
                                r.deliveryStartDateTime.slice(0, 10))) && (
                            <div className="badge badge-warning badge-sm">Review dates</div>
                          )}
                      </td>
                      <td className="whitespace-nowrap">
                        <WindowTime start={d.deliveryStartDateTime} end={d.deliveryEndDateTime} />
                      </td>
                      <td className="whitespace-nowrap">
                        {r.promisedDeliveryDate || d.promiseDate.slice(0, 10) || "—"}
                      </td>
                      <td>
                        {status}
                        {r.deliveryStatus && r.deliveryStatus.toUpperCase() !== status && (
                          <div>Schedule · {r.deliveryStatus}</div>
                        )}
                      </td>
                      <td>
                        {d.items.length
                          ? d.items.map((i, n) => (
                              <div className="whitespace-nowrap" key={n}>
                                {i.skuNumber || i.internetSkuNumber || i.modelNumber || "Unknown"} ×{" "}
                                {i.quantity}
                                {i.comboLineType && <span className="ml-1 text-xs">{i.comboLineType}</span>}
                              </div>
                            ))
                          : "No item lines"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
export default function SthSyncPanel({ launch, tomorrow }: { launch: SthLaunch | null; tomorrow: string }) {
  const [dispatch, setDispatch] = useState(launch?.dispatch ?? tomorrow);
  const [mode, setMode] = useState<SthPlan["mode"]>(launch?.mode ?? "morning");
  const [order, setOrder] = useState("");
  const [runs, setRuns] = useState<SthRun[]>([]);
  const [tabs, setTabs] = useState<RelayStatus["connections"]>([]);
  const [chosen, choose] = useState("");
  const [admin, setAdmin] = useState(false);
  const [busy, setBusy] = useState(true);
  const [running, setRunning] = useState(false);
  const [pausing, setPausing] = useState(false);
  const [error, setError] = useState("");
  const [plan, setPlan] = useState<SthPlan>();
  const [report, setReport] = useState<SthReport>();
  const pause = useRef(false);
  const active = runs.find((r) => !r.finished);
  const marsOnly = (active?.mode ?? mode) === "mars";
  const differentWorkflow = launch && active && (launch.mode === "mars") !== (active.mode === "mars");
  const connectionId = tabs.length === 1 ? tabs[0].id : tabs.find((t) => t.id === chosen)?.id;
  async function preview() {
    const p = await request<SthPlan>("preview", { dispatch, mode, order });
    setPlan(p);
    notify(launch, "preview");
  }
  async function refresh() {
    const data = await request<{ runs: SthRun[]; admin: boolean }>("status");
    setRuns(data.runs);
    setAdmin(data.admin);
    const res = await fetch("/api/api-relay/status", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (!res.ok) throw Error("Cannot check your STH tab. Refresh and try again.");
    const status: RelayStatus = await res.json();
    const connected = status.connections.filter(
      (c) =>
        c.relayId === "dmp-sth" &&
        c.origin === sthOrigin &&
        c.ready &&
        !c.sleeping &&
        (!launch || c.id === launch.connectionId),
    );
    setTabs(connected);
    const open = data.runs.find((r) => !r.finished);
    if (launch && open) notify(launch, "paused", open);
    if (launch && !open && launch.mode !== "order") {
      const p = await request<SthPlan>("preview", { dispatch: launch.dispatch, mode: launch.mode });
      setPlan(p);
      setMode(p.mode);
      setDispatch(p.dispatch);
      notify(launch, "preview");
    }
  }
  async function handle(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Check your STH tab.");
      notify(launch, "error");
    } finally {
      setBusy(false);
      setRunning(false);
      setPausing(false);
    }
  }
  useEffect(() => {
    const timer = setTimeout(() => void handle(refresh), 0);
    return () => {
      pause.current = true;
      clearTimeout(timer);
    };
    // The launch and original tab are fixed for the life of this window.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [launch]);
  async function show(id: string) {
    setReport(await request<SthReport>("report", { id }));
  }
  async function run(action: "start" | "step" | "cancel") {
    pause.current = false;
    setRunning(action !== "cancel");
    setReport(undefined);
    let row = await request<SthRun>(action, { ...plan, id: active?.id, connectionId });
    setPlan(undefined);
    while (true) {
      const saved = row;
      setRuns((old) => [saved, ...old.filter((r) => r.id !== saved.id)].slice(0, 12));
      notify(launch, pause.current ? "paused" : "running", row);
      if (row.finished) {
        if (row.phase === "complete") await show(row.id);
        break;
      }
      if (row.error || pause.current) break;
      const until = Date.now() + row.pacing.retryMs;
      while (!pause.current && Date.now() < until)
        await new Promise((resolve) => setTimeout(resolve, Math.min(200, until - Date.now())));
      if (pause.current) {
        notify(launch, "paused", row);
        break;
      }
      row = await request<SthRun>("step", { id: row.id, connectionId });
    }
  }
  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm opacity-75">DMP Manager · Shakopee 5288</p>
          <h1 className="text-2xl font-semibold">{marsOnly ? "Sync MARS only" : "Sync STH/MARS"}</h1>
        </div>
        <div className="flex flex-wrap gap-2 items-center">
          {tabs.length > 1 ? (
            <select
              className="select w-auto"
              aria-label="Ship to Home tab"
              disabled={busy}
              value={chosen}
              onChange={(e) => choose(e.target.value)}
            >
              <option value="">Choose a tab</option>
              {tabs.map((t, i) => (
                <option key={t.id} value={t.id}>
                  {t.dmpUser} · Tab {i + 1}
                </option>
              ))}
            </select>
          ) : (
            <span className="text-sm">
              {connectionId ? "STH connected" : busy ? "Checking…" : "STH disconnected"}
            </span>
          )}
          <button className="btn btn-sm btn-outline" disabled={busy} onClick={() => handle(refresh)}>
            Refresh
          </button>
          {launch ? (
            <button className="btn btn-sm" onClick={() => window.close()}>
              Close window
            </button>
          ) : (
            <a className="btn btn-sm" href="/tools/dmp">
              Appliance DMP
            </a>
          )}
        </div>
      </header>
      {error && (
        <div role="alert" className="alert alert-error">
          {error}
        </div>
      )}
      {!connectionId && !busy && (
        <p className="alert alert-warning">
          {launch
            ? "Reconnect the original Ship to Home tab and reopen Actions there."
            : tabs.length > 1
              ? "Choose the connected Ship to Home tab above."
              : "On delivery-management.homedepot.com choose Connect Temco, then refresh here."}
        </p>
      )}
      <div className="grid gap-5 items-start lg:grid-cols-[minmax(0,1fr)_18rem]">
        <section className={card}>
          {active ? (
            <>
              <h2 className="text-xl font-semibold">
                {active.phase === "mars"
                  ? "Download MARS returns"
                  : active.phase === "dates"
                    ? "Read schedules"
                    : active.phase === "orders"
                      ? "Look up customer orders"
                      : "Check work orders"}{" "}
                · {marsOnly ? "Shakopee 5288" : active.order || active.dispatch}
              </h2>
              {differentWorkflow && (
                <p className="alert alert-warning">
                  Another workflow is open. Finish it in its original window before starting this sync.
                </p>
              )}
              {launch && !differentWorkflow && !marsOnly && launch.dispatch !== active.dispatch && (
                <p className="alert alert-warning">Finish the open sync before starting {launch.dispatch}.</p>
              )}
              <div role="status">
                {active.completed} of {active.total} checks saved
                {!marsOnly && <> · {active.orders} work orders</>}
                {!!active.reused && <> · {active.reused} saved completions</>}
              </div>
              <progress
                className="progress progress-primary w-full"
                max={active.total || 1}
                value={active.completed}
              />
              <p className="text-sm">
                {marsOnly
                  ? "Refreshing Shakopee return requests…"
                  : active.phase === "mars"
                    ? "STH checks saved. Reading Shakopee return requests…"
                    : active.phase === "orders"
                      ? (active.checkedOrders ?? 0) + " of " + active.followUps + " orders checked"
                      : active.phase === "dates"
                        ? "The total grows as schedules load."
                        : "Up to " + active.pacing.limit + " parallel checks"}{" "}
                {active.pacing.perMinute ? active.pacing.perMinute + " checks/min" : ""}
              </p>
              {active.error && <p className="alert alert-warning">{active.error}</p>}
              {active.pacing.retryMs > 0 && running && (
                <p>{active.phase === "mars" ? "MARS" : "STH"} is busy. Retrying automatically…</p>
              )}
              {!active.mine && <p>Another operator owns this run. Refresh to check progress.</p>}
              <div className="flex flex-wrap gap-2">
                {running && (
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
                {!busy && active.mine && !differentWorkflow && (
                  <button
                    className="btn btn-primary"
                    disabled={!connectionId}
                    onClick={() => handle(() => run("step"))}
                  >
                    Resume sync
                  </button>
                )}
                {!busy && !differentWorkflow && (active.mine || admin) && (
                  <button
                    className="btn btn-outline"
                    onClick={() => {
                      if (window.confirm("Cancel this sync? Completed reports will stay available."))
                        void handle(() => run("cancel"));
                    }}
                  >
                    Cancel sync
                  </button>
                )}
              </div>
            </>
          ) : (
            <>
              <h2 className="font-semibold text-xl">Review sync</h2>
              <div className="flex flex-wrap gap-3">
                <label>
                  Workflow
                  <select
                    className="select block mt-1"
                    disabled={busy || !!launch}
                    value={mode}
                    onChange={(e) => {
                      setPlan(undefined);
                      setMode(e.target.value as SthPlan["mode"]);
                    }}
                  >
                    <option value="morning">Morning · STH/MARS</option>
                    <option value="date">One date · STH/MARS</option>
                    <option value="mars">Sync MARS only</option>
                    <option value="order">Look up customer order</option>
                  </select>
                </label>
                {mode === "mars" ? null : mode === "order" ? (
                  <label>
                    Customer order number
                    <input
                      className="input block mt-1"
                      value={order}
                      maxLength={80}
                      disabled={busy}
                      autoComplete="off"
                      placeholder="Order without work order suffix"
                      onChange={(e) => {
                        setPlan(undefined);
                        setOrder(e.target.value);
                      }}
                    />
                  </label>
                ) : (
                  <label>
                    {mode === "morning" ? "Dispatch date" : "Scheduled date"}
                    <input
                      className="input block mt-1"
                      type="date"
                      value={dispatch}
                      disabled={busy}
                      onChange={(e) => {
                        setPlan(undefined);
                        setDispatch(e.target.value);
                      }}
                    />
                  </label>
                )}
              </div>
              {plan ? (
                <>
                  <div className="flex flex-wrap gap-2">
                    {plan.dates.map((d) => (
                      <span key={d} className="badge badge-outline">
                        {d}
                      </span>
                    ))}
                  </div>
                  <p>
                    {plan.mode === "mars" ? (
                      <>
                        Download all Shakopee MARS requests and update the audit worklist. This skips STH
                        schedules and delivery checks.
                      </>
                    ) : plan.order ? (
                      <>
                        Check all Shakopee work orders for <strong>{plan.order}</strong> across dates.
                      </>
                    ) : (
                      <>
                        Read the Shakopee schedule and item details. Compare {plan.targetCount} work orders
                        from{" "}
                        {plan.mode === "morning"
                          ? "manifests, physical inventory, open ASNs and recent WMS arrivals"
                          : "the selected manifest"}
                        . Reuse completed deliveries unless warehouse activity or delivery changes call for
                        another check. Look up remaining missing orders individually. Then refresh all
                        Shakopee MARS requests, including returns from other dates.
                      </>
                    )}{" "}
                    Keep both windows open. You can pause and resume.
                  </p>
                  <button
                    className="btn btn-primary"
                    disabled={busy || !connectionId}
                    onClick={() => handle(() => run("start"))}
                  >
                    {plan.mode === "mars" ? "Sync MARS only" : plan.order ? "Look up order" : "Sync STH/MARS"}
                  </button>
                </>
              ) : (
                <button
                  className="btn btn-primary"
                  disabled={busy || (mode === "order" ? !order.trim() : mode !== "mars" && !dispatch)}
                  onClick={() => handle(preview)}
                >
                  {mode === "order" ? "Preview lookup" : "Preview sync"}
                </button>
              )}
              <p className="text-sm opacity-75">
                Home Depot is read-only. Use Morning coverage for both the audit and Finals. For Finals,
                run both syncs again after refreshing WMS and the manifest.
              </p>
            </>
          )}
        </section>
        <aside className={card}>
          <h2 className="font-semibold">Recent runs</h2>
          {!runs.length && <p className="text-sm">No saved runs yet.</p>}
          {runs.map((r) => (
            <button
              className="btn btn-ghost w-full h-auto p-2 flex-col items-start"
              key={r.id}
              disabled={busy || r.phase !== "complete"}
              onClick={() => handle(() => show(r.id))}
            >
              <span>
                {r.mode === "mars" ? "MARS only" : r.order || r.dispatch} · {r.phase}
              </span>
              <span className="text-xs font-normal">
                {stamp(r.started)} CT{r.mode !== "mars" && <> · {r.orders} work orders</>}
                {r.marsCount ? " · " + r.marsCount + " returns" : ""}
              </span>
            </button>
          ))}
        </aside>
      </div>
      {report && <Report key={report.run.id} report={report} />}
    </div>
  );
}
