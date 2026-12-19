"use client";

import { useState, useMemo, useEffect } from "react";
import { usePropertyLabels } from "./PropertyLabels";
import { daysSinceReceipt } from "@/lib/property-age";
import { warehouseCalendarDay } from "@/lib/pick-waves-manifest-core";
import Link from "next/link";
import { useExperience } from "@/components/ExperienceProvider";
import ScannerCapture, { type ScannerFeedback } from "@/components/scanner/ScannerCapture";
import type { ScanTarget, CaptureSource } from "@/lib/scan-match";
import type { auditHome, auditDetail, previewAudit, observe } from "@/lib/property-audit";

type Wire<T> = T extends Date ? string : T extends object ? { [K in keyof T]: Wire<T[K]> } : T;
type Home = Wire<Awaited<ReturnType<typeof auditHome>>>;
type Walk = Wire<Awaited<ReturnType<typeof auditDetail>>>;
type Plan = Awaited<ReturnType<typeof previewAudit>>;
type Scan = Wire<Awaited<ReturnType<typeof observe>>>;
type Line = Walk["lines"][number];
const path = "/tools/inventory-audit";
const link = (id: string) => path + "?id=" + encodeURIComponent(id);
const panel = "bg-base-100 border border-base-300 rounded-2xl p-4 sm:p-6 space-y-4 min-w-0";
function Receipt({ date, asOf }: { date: string | null; asOf: string }) {
  const days = daysSinceReceipt(date, asOf);
  if (days === null) return <>—</>;
  return (
    <>
      <span className="whitespace-nowrap">{date}</span>
      <br />
      <span className={days > 30 ? "badge badge-warning whitespace-nowrap" : "whitespace-nowrap"}>
        {days} {days === 1 ? "day" : "days"}
      </span>
    </>
  );
}
function time(value?: string | null) {
  return value
    ? new Date(value).toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZone: "America/Chicago",
      })
    : "—";
}
async function send<T>(data: object): Promise<T> {
  const response = await fetch("/api/inventory-audit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || "Reload to check the last saved scan.");
  return result;
}
function label(run: { mode: string; finishedAt: string | null }) {
  return run.mode === "baseline"
    ? "Pick Wave baseline"
    : run.mode === "cancelled"
      ? "Cancelled"
      : run.finishedAt
        ? "Completed"
        : "In progress";
}
function matches(query: string, ...fields: string[]) {
  const q = query.trim().toUpperCase();
  return !q || fields.some((f) => f.toUpperCase().includes(q));
}
function Prepare({ tomorrow }: { tomorrow: string }) {
  const [dispatch, date] = useState(tomorrow);
  const [plan, setPlan] = useState<Plan>();
  const [error, setError] = useState("");
  const [refresh, update] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    // The operator completes each prerequisite in a separate window.
    const recheck = () => {
      setPlan(undefined);
      update((n) => n + 1);
    };
    window.addEventListener("focus", recheck);
    return () => window.removeEventListener("focus", recheck);
  }, []);
  useEffect(() => {
    let disposed = false;
    if (dispatch)
      send<Plan>({ action: "preview", dispatch })
        .then((p) => {
          if (!disposed) {
            setPlan(p);
            setError("");
          }
        })
        .catch((e) => {
          if (!disposed) {
            setPlan(undefined);
            setError(e.message);
          }
        });
    return () => {
      disposed = true;
    };
  }, [dispatch, refresh]);
  async function begin() {
    if (!plan?.ready || busy) return;
    setBusy(true);
    setError("");
    try {
      const { id } = await send<{ id: string }>({ action: "begin", dispatch, digest: plan.digest });
      window.location.assign(link(id));
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  const s = plan?.sources;
  const steps = [
    {
      title: "Sync WMS inventory and ASNs",
      ok: plan?.inventoryReady,
      url: "/tools/inventory",
      text:
        plan?.inventoryReady && s?.inventoryAt
          ? time(s.inventoryAt) + " · " + s.lpns.toLocaleString() + " LPNs"
          : "Run Update Inventory from WMS today to include the LPN report and receiving data.",
    },
    {
      title: "Load dispatch manifest",
      ok: plan?.manifestReady,
      url: "/tools/manifests?date=" + encodeURIComponent(dispatch),
      text:
        plan?.manifestReady && s?.loadedAt
          ? "Rev " + s.revision + " · " + time(s.loadedAt) + " · " + s.physical + " items"
          : "Load the selected dispatch manifest from Route Planner today.",
    },
    {
      title: "Sync appliance DMP",
      ok: plan?.dmpReady,
      url: "/tools/dmp?dispatch=" + encodeURIComponent(dispatch),
      text: plan?.dmpReady
        ? "Completed " + time(s?.dmpAt)
        : plan?.dmpMessage || "Choose the dispatch date and check Morning sync status.",
    },
    {
      title: "Sync STH/MARS",
      ok: plan?.sthReady,
      url: "/tools/dmp/sth?dispatch=" + encodeURIComponent(dispatch),
      text: plan?.sthReady
        ? "Completed " +
          time(s?.sthAt) + " · " + s?.marsCount + " MARS requests at " + time(s?.marsAt) +
          (s?.sthUnmatched ? " · Unmatched work orders for review: " + s.sthUnmatched : "")
        : plan?.sthMessage || "Check the STH/MARS morning sync for this date.",
    },
  ];
  return (
    <section className={panel}>
      <div className="flex flex-wrap gap-3 items-center justify-between">
        <h2 className="text-lg font-bold">Prepare audit</h2>
        <label className="text-sm">
          Dispatch date{" "}
          <input
            type="date"
            className="input w-auto ml-1"
            disabled={busy}
            value={dispatch}
            onChange={(e) => {
              setPlan(undefined);
              setError("");
              date(e.target.value);
            }}
          />
        </label>
      </div>
      <p className="text-sm opacity-75">
        Refresh WMS and the manifest today (Central time), then run both Morning syncs for the selected
        dispatch. You can run them in parallel and reuse all four sources for another walk today.
      </p>
      {steps.map((step, i) => (
        <div key={step.title} className="flex gap-3 items-start border-t border-base-300 pt-4">
          <span
            className={
              "rounded-full grid place-items-center w-8 h-8 shrink-0 font-bold " +
              (step.ok ? "bg-success text-success-content" : "bg-base-200")
            }
          >
            {step.ok ? "✓" : i + 1}
          </span>
          <div className="grow">
            <strong>{step.title}</strong>
            <p className="text-sm mt-1">{step.text}</p>
          </div>
          <a className="link link-primary text-sm" target="_blank" rel="noreferrer" href={step.url}>
            Open ↗
          </a>
        </div>
      ))}
      {error && (
        <p role="alert" className="alert alert-error">
          {error}
        </p>
      )}
      <div className="flex gap-2 justify-end">
        <button
          className="btn btn-outline"
          disabled={busy}
          onClick={() => {
            setPlan(undefined);
            setError("");
            update((n) => n + 1);
          }}
        >
          Recheck
        </button>
        <button className="btn btn-primary" disabled={!plan?.ready || busy} onClick={begin}>
          {busy ? "Starting…" : "Begin audit"}
        </button>
      </div>
    </section>
  );
}

export function AuditHome({ initial, tomorrow }: { initial: Home; tomorrow: string }) {
  const { mobile } = useExperience();
  const [stock, setStock] = useState(false),
    [query, search] = useState("");
  const latest = initial.runs.find((r) => r.mode === "walk");
  const open = initial.runs.find((r) => r.active);
  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-bold text-2xl">Inventory Audit</h1>
          <p className="text-sm opacity-75">
            {initial.units.length} tracked LPNs · {initial.units.filter((u) => u.unverifiedSince).length}{" "}
            awaiting verification
          </p>
        </div>
        <button className="btn btn-outline" onClick={() => setStock(!stock)}>
          {stock ? "Audit history" : "Physical inventory"}
        </button>
      </header>
      {open && (
        <a className="btn btn-primary btn-lg w-full" href={link(open.id)}>
          Resume audit · {open.dispatchDate} →
        </a>
      )}
      {latest && (
        <a className="btn btn-outline w-full" href={link(latest.id) + "&results=1"}>
          Results &amp; reconciliation · {time(latest.startedAt)} CT →
        </a>
      )}
      {stock ? (
        <section className={panel}>
          <h2 className="font-bold text-lg">Physical inventory</h2>
          <p className="text-sm">
            Last physical observations. A missed scan stays unverified until seen again.
          </p>
          <input
            className="input w-full"
            placeholder="Search LPN, order, SKU, tracking or serial"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          <div className="overflow-x-auto">
            <table className="table table-sm">
              <thead>
                <tr>
                  <th>LPN</th>
                  <th>Order / tracking</th>
                  <th>SKU / serial</th>
                  <th>Received / age</th>
                  <th>First seen</th>
                  <th>Last seen · CT</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {initial.units
                  .filter((u) =>
                    matches(query, u.lpn, u.orderNumber, u.sku, u.trackingNumber, u.serialNumber),
                  )
                  .map((u) => (
                    <tr key={u.id}>
                      <td>
                        <Link className="link link-primary whitespace-nowrap" href={link(u.lastAuditId)}>
                          {u.lpn}
                        </Link>
                      </td>
                      <td>
                        {u.orderNumber}
                        <br />
                        {u.trackingNumber}
                      </td>
                      <td>
                        {u.sku}
                        <br />
                        {u.serialNumber}
                      </td>
                      <td>
                        <Receipt date={u.receivedDate} asOf={initial.today} />
                      </td>
                      <td>{time(u.firstSeenAt)}</td>
                      <td>{time(u.lastSeenAt)}</td>
                      <td>
                        {u.unverifiedSince ? "Unverified since " + time(u.unverifiedSince) : "Observed"}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : (
        <div className={"grid gap-5 items-start " + (!open && !mobile ? "lg:grid-cols-2" : "")}>
          {!open &&
            (mobile ? (
              <div className="alert">
                No open walk. Prepare an audit on desktop, then{" "}
                <a className="link" href={path}>
                  refresh here
                </a>
                .
              </div>
            ) : (
              <Prepare tomorrow={tomorrow} />
            ))}
          <section className={panel}>
            <h2 className="font-bold text-lg">Audit history</h2>
            {!initial.runs.length && <p>No counts recorded yet.</p>}
            {initial.runs.map((r) => (
              <a
                key={r.id}
                href={link(r.id)}
                className="flex gap-3 justify-between items-center pt-4 border-t border-base-300 hover:text-primary"
              >
                <div>
                  <strong>
                    {label(r)} · {time(r.startedAt)} CT
                  </strong>
                  <p className="text-sm opacity-75">
                    Dispatch {r.dispatchDate} · {r._count.observations} scans
                  </p>
                </div>
                <span aria-hidden>→</span>
              </a>
            ))}
          </section>
        </div>
      )}
    </div>
  );
}

function warning(l: Line) {
  if (l.labelKind === "hold")
    return l.delivery.startsWith("STH ·") && !l.route && !l.labelReason.includes("MARS") ? "" : l.labelReason;
  if (l.labelKind === "mars") return l.labelReason;
  if (l.wmsStatus === "Identity conflict") return "Check identity";
  return "";
}

export function AuditWalk({ initial, operator }: { initial: Walk; operator: string }) {
  const { mobile } = useExperience();
  const [run, setRun] = useState(initial);
  const labels = usePropertyLabels(run.id);
  const [filter, setFilter] = useState("All"),
    [query, search] = useState("");
  const [feedback, setFeedback] = useState<ScannerFeedback | null>(null);
  const [err, error] = useState(""),
    [busy, working] = useState(false),
    [notes, setNotes] = useState("");
  const open = !!run.active,
    baseline = run.mode === "baseline";
  const sources = run.sources as Partial<Plan["sources"]> & { matched?: number; unmatchedLines?: number };
  const seen = new Map<string, Walk["observations"][number]>(),
    counts = new Map<string, number>();
  for (const o of run.observations)
    if (o.lpn) {
      seen.set(o.lpn, o);
      counts.set(o.lpn, (counts.get(o.lpn) ?? 0) + 1);
    }
  const unknown = run.observations.filter((o) => !o.lpn);
  const expected = run.lines.filter((l) => l.expected);
  const missing = expected.filter((l) => !seen.has(l.lpn));
  const extra = run.lines.filter((l) => !baseline && !l.expected && seen.has(l.lpn));
  const picks = run.lines.filter((l) => l.route);
  const auditDay = warehouseCalendarDay(new Date(run.startedAt));
  const tabs: Record<string, Line[]> = {
    All: run.lines,
    Seen: run.lines.filter((l) => seen.has(l.lpn)),
    ...(!baseline ? { [open ? "Remaining" : "Missing"]: missing, Unexpected: extra } : {}),
    Dispatch: picks,
    "Over 30 days": run.lines.filter(
      (l) => seen.has(l.lpn) && (daysSinceReceipt(l.receivedDate, auditDay) ?? 0) > 30,
    ),
    Review: run.lines.filter((l) => !!warning(l) && (l.expected || l.route || seen.has(l.lpn))),
    Repeats: run.lines.filter((l) => (counts.get(l.lpn) ?? 0) > 1),
  };
  const targets = useMemo<ScanTarget[]>(
    () =>
      run.lines.map((l) => ({
        id: l.lpn,
        value: l.lpn,
        kind: "LPN",
        sku: l.sku,
        order: l.orderNumber,
        tracking: l.trackingNumber,
        serial: l.serialNumber || l.labelSerial,
        location: l.lane,
      })),
    [run.lines],
  );
  async function scan(value: string, source: CaptureSource) {
    setFeedback(null);
    const r = await send<Scan>({
      action: "scan",
      id: run.id,
      value,
      source,
      operationId: crypto.randomUUID(),
    });
    const l = r.line;
    setRun((current) => ({
      ...current,
      people: { ...current.people, [r.observation.operatorId]: operator },
      lines: l
        ? [...current.lines.filter((x) => x.lpn !== l.lpn), l].sort((a, b) => a.lpn.localeCompare(b.lpn))
        : current.lines,
      observations: [...current.observations, r.observation],
    }));
    const issue = l && warning(l);
    setFeedback({
      value,
      tone: !l || r.duplicate || issue ? "warning" : l.expected ? "success" : "info",
      title: !l
        ? "Unknown ID saved for review"
        : l.labelKind === "mars"
          ? l.labelReason
          : r.duplicate
            ? "Already counted"
            : issue || (l.expected ? "Verified" : "Unexpected unit recorded"),
      detail: l
        ? [
            l.orderNumber,
            l.sku,
            l.labelKind === "mars"
              ? "Move to MARS · confirm in Results"
              : issue
                ? "Check before staging"
                : l.route
                  ? "Route " + l.route + " · " + (l.lane || "Check lane")
                  : "",
            l.delivery.startsWith("STH ·") ? "" : l.delivery,
          ]
            .filter(Boolean)
            .join(" · ")
        : "Check the physical label and rescan its LPN.",
    });
    await labels.afterScan(
      l?.lpn ?? "",
      r.observation.id,
      r.duplicate && l?.labelKind !== "mars",
      l?.labelKind ?? "",
      l?.labelReason ?? "",
      l?.labelDate ?? "",
    );
  }
  async function action(action: string, fields: object = {}) {
    working(true);
    error("");
    try {
      const saved = await send<Walk>({ action, id: run.id, ...fields });
      setRun(saved);
      if (!saved.active) setFilter("All");
    } catch (e) {
      error((e as Error).message);
    } finally {
      working(false);
    }
  }
  const title = baseline ? "Pick Wave baseline" : "Inventory Audit";
  return (
    <div className="space-y-5">
      <header className="flex flex-wrap justify-between gap-3 items-center">
        <div>
          <a className="link text-sm" href={path}>
            ← All audits
          </a>
          <h1 className="text-2xl font-bold mt-1">
            {title} · {run.dispatchDate}
          </h1>
          <p className="text-sm">
            {label(run)} · {time(run.startedAt)} CT {run.finishedAt && " – " + time(run.finishedAt) + " CT"}
          </p>
        </div>
        {run.mode === "walk" && (
          <a className="btn btn-primary" href={link(run.id) + "&results=1"}>
            Results &amp; reconciliation
          </a>
        )}
        {open && (
          <button className="btn btn-outline" disabled={busy} onClick={() => action("detail")}>
            Refresh scans
          </button>
        )}
      </header>
      <section className={panel}>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {[
            [seen.size, "Identified LPNs"],
            [run.observations.length, "Scans"],
            [
              baseline ? sources.matched : missing.length,
              baseline ? "On wave" : open ? "Remaining" : "Missing",
            ],
            [unknown.length, "Unidentified"],
          ].map(([n, name]) => (
            <div key={name}>
              <p className="font-bold text-3xl tabular-nums">{n}</p>
              <p className="text-sm opacity-75">{name}</p>
            </div>
          ))}
        </div>
        {!baseline && (
          <>
            <progress
              className="progress progress-primary w-full"
              max={expected.length || 1}
              value={expected.length - missing.length}
            />
            <p className="text-sm">
              {expected.length - missing.length} of {expected.length} expected verified · {extra.length}{" "}
              unexpected · {picks.filter((l) => seen.has(l.lpn)).length} of {picks.length} dispatch units seen
            </p>
            <p className="text-sm opacity-75">
              WMS {time(sources.inventoryAt)} · Manifest rev {sources.revision} · Appliance DMP{" "}
              {time(sources.dmpAt)}
              {sources.sthAt && <> · STH {time(sources.sthAt)}</>}{sources.marsAt && <> · MARS {time(sources.marsAt)}</>} CT. Lanes follow saved staging rules. STH
              matches use the work order and item.
            </p>
            {!!sources.unmatchedLines && (
              <p className="alert alert-warning">
                {sources.unmatchedLines} manifest lines have no LPN match.
              </p>
            )}
          </>
        )}
        {run.notes && <p className="whitespace-pre-wrap">{run.notes}</p>}
      </section>
      {labels.dialog}
      {mobile && open && (
        <section className={panel}>
          <div className="flex justify-between items-center gap-2">
            <h2 className="font-semibold">Audit labels</h2>
            {labels.toggle}
          </div>
          {labels.settings}
          <p className="text-sm">
            Print one label for staging, delivery changes or confirmed cancellations. MARS submission stays
            manual.
          </p>
          {labels.status}
        </section>
      )}
      {mobile && open && (
        <ScannerCapture
          title="Inventory Audit"
          description="Scan each unit. Check suggested lanes before moving items."
          targets={targets}
          startLabel="Scan inventory"
          manualPlaceholder="LPN, serial, MSN or order"
          action="Verify"
          count={seen.size}
          countLabel="units seen"
          onScan={scan}
          enabled={!busy && !labels.opened}
          result={labels.status}
          controls={labels.controls}
          feedback={feedback}
        />
      )}
      {err && (
        <p className="alert alert-error" role="alert">
          {err}
        </p>
      )}
      {!!unknown.length && (
        <details className={panel} open>
          <summary className="cursor-pointer font-bold">Unidentified scans · {unknown.length}</summary>
          {unknown.map((o) => (
            <p className="break-all" key={o.id}>
              {o.value} · {time(o.observedAt)} · {run.people[o.operatorId] ?? "Unknown operator"}
            </p>
          ))}
        </details>
      )}
      <section className={panel}>
        <div className="flex flex-wrap gap-2">
          {Object.entries(tabs).map(([name, list]) => (
            <button
              key={name}
              aria-pressed={filter === name}
              className={"btn btn-sm " + (filter === name ? "btn-primary" : "btn-ghost")}
              onClick={() => setFilter(name)}
            >
              {name} · {list.length}
            </button>
          ))}
        </div>
        {filter === "Over 30 days" && (
          <p className="text-sm">
            Units seen on this walk, measured from the LPN report receipt date through {auditDay}. Check for
            deliveries and returns before deciding whether to keep a unit or refer it to MARS.
          </p>
        )}
        <input
          className="input w-full"
          value={query}
          onChange={(e) => search(e.target.value)}
          placeholder="Search LPN, order, SKU, serial, lane or status"
        />
        <div className="overflow-x-auto">
          <table className="table table-sm">
            <thead>
              <tr>
                <th>Unit / order</th>
                <th>SKU / serial</th>
                <th>Received / age</th>
                <th>Observation · CT</th>
                <th>Route / lane</th>
                <th>DMP evidence</th>
                <th>Reconciliation</th>
              </tr>
            </thead>
            <tbody>
              {(tabs[filter] ?? tabs.All)
                .filter((l) =>
                  matches(
                    query,
                    l.lpn,
                    l.orderNumber,
                    l.sku,
                    l.serialNumber,
                    l.labelSerial,
                    l.trackingNumber,
                    l.lane,
                    l.route,
                    l.delivery.startsWith("STH ·") ? "" : l.delivery,
                    l.wmsStatus,
                  ),
                )
                .map((l) => {
                  const o = seen.get(l.lpn);
                  return (
                    <tr key={l.lpn}>
                      <td className="whitespace-nowrap">
                        <strong>{l.lpn}</strong>
                        <br />
                        {l.orderNumber}
                        <br />
                        {l.trackingNumber}
                        {open && o && <div className="mt-2">{labels.button(l.lpn)}</div>}
                      </td>
                      <td>
                        {l.sku}
                        <br />
                        {l.serialNumber || l.labelSerial}
                      </td>
                      <td>
                        <Receipt date={l.receivedDate} asOf={auditDay} />
                      </td>
                      <td>
                        {o ? (
                          <>
                            {time(o.observedAt)} · {counts.get(l.lpn)}×<br />
                            {run.people[o.operatorId]} · {o.source}
                          </>
                        ) : l.expected ? (
                          open ? (
                            "Remaining"
                          ) : (
                            "Missing"
                          )
                        ) : l.route ? (
                          "Dispatch only"
                        ) : (
                          "Delivered in STH"
                        )}
                      </td>
                      <td>
                        {l.route}
                        <br />
                        {l.lane}
                      </td>
                      <td>{l.delivery.startsWith("STH ·") ? "STH · review age" : l.delivery}</td>
                      <td>
                        {(l.expected || l.route || o) && warning(l) && (
                          <strong className="block">{warning(l)}</strong>
                        )}
                        {l.note}
                        {open && (
                          <button
                            className="btn btn-xs btn-outline"
                            disabled={busy}
                            onClick={() => {
                              const note = prompt("Reconciliation note for " + l.lpn, l.note);
                              if (note !== null) void action("note", { lpn: l.lpn, note });
                            }}
                          >
                            {l.note ? "Edit note" : "Add note"}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
      </section>
      <details className={panel}>
        <summary className="cursor-pointer font-semibold">Scan history · {run.observations.length}</summary>
        <p className="text-sm">Central time · Newest first</p>
        <div className="max-h-80 overflow-auto">
          <table className="table table-sm">
            <thead>
              <tr>
                <th>Time</th>
                <th>Value</th>
                <th>Source</th>
                <th>Operator</th>
              </tr>
            </thead>
            <tbody>
              {[...run.observations].reverse().map((o) => (
                <tr key={o.id}>
                  <td>{time(o.observedAt)}</td>
                  <td className="break-all">
                    {o.value} {!o.unitId && " · unidentified"}
                  </td>
                  <td>{o.source}</td>
                  <td>{run.people[o.operatorId] ?? "Unknown operator"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      {open && (
        <section className={panel}>
          <h2 className="text-lg font-bold">Complete & reconcile</h2>
          <p>
            Confirm the walk is finished. Unseen units stay on file as unverified, including possible
            departures. This saves the report without changing WMS or printing.
          </p>
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Record unresolved items and follow-up work"
            maxLength={2000}
            className="textarea w-full"
          />
          <button
            className="btn btn-primary"
            disabled={busy}
            onClick={() => {
              if (!run.observations.length) {
                if (confirm("Cancel this empty walk?")) void action("cancel");
                return;
              }
              if (
                confirm(
                  "Complete this audit with " +
                    missing.length +
                    " missing and " +
                    unknown.length +
                    " unidentified?",
                )
              )
                void action("finish", { count: run.observations.length, notes });
            }}
          >
            {run.observations.length ? "Complete audit" : "Cancel empty audit"}
          </button>
        </section>
      )}
    </div>
  );
}
