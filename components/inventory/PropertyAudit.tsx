"use client";

import AuditSteps from "./AuditSteps";
import type { recoveryChoices, previewRecovery } from "@/lib/property-recovery";
import { useRef, useState, useMemo, useEffect } from "react";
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
  return run.mode === "recovery"
    ? "Partial count · Pick Wave"
    : run.mode === "baseline"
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
function Recovery() {
  type Wave = Wire<Awaited<ReturnType<typeof recoveryChoices>>>[number];
  const [waves, setWaves] = useState<Wave[]>();
  const [waveId, choose] = useState("");
  const [review, show] = useState<Awaited<ReturnType<typeof previewRecovery>>>();
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  async function request(action: "waves" | "previewRecovery" | "recover", id = waveId) {
    wait(true);
    warn("");
    try {
      if (action === "waves") setWaves(await send({ action }));
      else if (action === "previewRecovery") {
        choose(id);
        show(undefined);
        if (id) show(await send({ action, waveId: id }));
      } else if (review) {
        const result = await send<{ id: string }>({ action, waveId, digest: review.digest });
        window.location.assign(link(result.id));
      }
    } catch (e) {
      warn((e as Error).message);
      show(undefined);
      choose("");
      setWaves(undefined);
    } finally {
      wait(false);
    }
  }
  return (
    <section className={panel}>
      <h2 className="font-bold">Scanned in Pick Wave by mistake?</h2>
      <p className="text-sm">
        Recover a separate partial count from one day of scans. Only use a wave that everyone has finished
        scanning.
      </p>
      {!waves ? (
        <button className="btn btn-outline" disabled={busy} onClick={() => request("waves")}>
          Review Pick Wave scans
        </button>
      ) : !waves.length ? (
        <p>No unimported waves with scans in the last 14 days.</p>
      ) : (
        <select
          className="select w-full"
          aria-label="Choose Pick Wave"
          disabled={busy}
          value={waveId}
          onChange={(e) => request("previewRecovery", e.target.value)}
        >
          <option value="">Choose a Pick Wave</option>
          {waves.map((w) => (
            <option key={w.id} value={w.id}>
              {time(w.scans[0]?.createdAt)} CT · {w._count.scans} scans · {w.name}{" "}
              {w.archivedAt ? "(archived)" : ""}
            </option>
          ))}
        </select>
      )}
      {busy && <p role="status">Working…</p>}
      {error && (
        <p className="alert alert-error" role="alert">
          {error}
        </p>
      )}
      {review && (
        <>
          <div className="rounded-xl bg-base-200 p-3 text-sm space-y-1">
            <b>
              {time(review.first)} – {time(review.last)} CT
            </b>
            <p>
              Dispatch {review.dispatch || "unknown"} · {review.scans} scans · {review.distinct} distinct
              values
            </p>
            <p>
              {review.identified} verified LPNs · {review.added} new to inventory · {review.unresolved}{" "}
              unidentified scans
            </p>
            {!!review.unknown.length && (
              <details>
                <summary>Unidentified values</summary>
                <p className="break-all">{review.unknown.join(" · ")}</p>
              </details>
            )}
          </div>
          <p className="text-sm">
            This updates last seen for exact LPNs and keeps the original scan times. DMP and STH/MARS stay
            unknown. No missing flags or labels will be generated. Each wave can be imported once.
          </p>
          <button
            className="btn btn-primary w-full"
            disabled={busy}
            onClick={() => {
              if (
                confirm(
                  "Save " +
                    review.scans +
                    " scans as a partial count and update " +
                    review.identified +
                    " LPNs?",
                )
              )
                void request("recover");
            }}
          >
            Save partial count
          </button>
        </>
      )}
    </section>
  );
}

function Prepare({ tomorrow, today, blocked }: { tomorrow: string; today: string; blocked: boolean }) {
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
          time(s?.sthAt) +
          " · " +
          s?.marsCount +
          " MARS requests at " +
          time(s?.marsAt) +
          (s?.sthUnmatched ? " · Unmatched work orders for review: " + s.sthUnmatched : "")
        : plan?.sthMessage || "Check the STH/MARS morning sync for this date.",
    },
    {
      title: "Check staging lanes",
      ok: plan?.stagingReady,
      url: "/tools/staging-lanes?date=" + encodeURIComponent(dispatch),
      text: s?.stagingWarning || (plan?.stagingReady
        ? s?.laneMoves ? s.laneMoves + " staged lanes changed. Check the moves in Staging Lanes."
          : s?.pendingTrucks ? s.pendingTrucks + " routes await SH. Starting the audit saves truck lanes in TemcoTools."
          : s?.assignments.length + " routes have lanes in TemcoTools. Confirm WMS separately."
        : !s?.assignments.length
          ? "Load the manifest and check the saved lane rules."
          : "Assign lanes for " +
            s.assignments
              .filter((a) => !a.targetLane)
              .map((a) => a.routeCode)
              .join(", ")),
    },
  ];
  return (
    <section className={panel}>
      <AuditSteps stage={0} />
      <div className="flex flex-wrap gap-3 items-center justify-between">
        <div>
          <h2 className="text-lg font-bold">Prepare audit</h2>
          <p className="text-sm">Audit date {today} CT</p>
        </div>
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
        Refresh WMS and the manifest today, then run both Morning syncs for this dispatch. Once the checks
        pass, choose Begin audit here and open Inventory Audit on your handheld.
      </p>
      {(plan ? plan.openId : blocked) && (
        <p className="text-sm font-semibold">
          You can prepare now.{" "}
          <a className="link" href={plan?.openId ? link(plan.openId) + "&finish=1" : path}>
            Close the open count
          </a>{" "}
          to begin.
        </p>
      )}
      {error && (
        <p role="alert" className="alert alert-error">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2 items-center justify-end">
        <span className="text-sm mr-auto" role="status">
          {plan
            ? steps.filter((step) => step.ok).length + " of 5 ready"
            : error
              ? "Check failed"
              : "Checking…"}
        </span>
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
    </section>
  );
}

export function AuditHome({
  overview,
  initial,
  tomorrow,
  manager,
}: {
  overview: boolean;
  initial: Home;
  tomorrow: string;
  manager: boolean;
}) {
  const { mobile } = useExperience();
  const [stock, setStock] = useState(false),
    [query, search] = useState("");
  const latest = initial.runs.find((r) => r.mode === "walk");
  const open = initial.runs.find((r) => r.active);
  const recovered = initial.runs.find((r) => r.mode !== "cancelled");
  const stale = !!open && warehouseCalendarDay(new Date(open.startedAt)) !== initial.today;
  const scanUrl = mobile && !overview && open?.mode === "walk" && !stale ? link(open.id) : "";
  useEffect(() => {
    if (scanUrl) window.location.replace(scanUrl);
  }, [scanUrl]);
  if (scanUrl) return <p role="status">Opening scanner…</p>;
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
        <section
          className={panel + (stale ? " border-l-4 border-l-warning" : " border-l-4 border-l-primary")}
        >
          <div className="flex flex-wrap gap-2 justify-between items-center">
            <h2 className="text-xl font-bold">
              {stale ? "An earlier count is still open" : "Scanning in progress"}
            </h2>
            <span className="badge badge-outline">{open._count.observations} scans</span>
          </div>
          <p>
            <b>Audit started {time(open.startedAt)} CT</b> · Dispatch {open.dispatchDate}
          </p>
          <p className="text-sm">
            {stale
              ? "Finish this count before starting a new one. Resuming adds scans to the earlier count."
              : "Finish when everyone has stopped scanning. You can work through exceptions afterward."}
          </p>
          <div className="flex flex-wrap gap-2">
            <a
              className={"btn " + (stale || !mobile ? "btn-primary" : "btn-outline")}
              href={link(open.id) + "&finish=1"}
            >
              {open._count.observations ? "Finish scanning" : "Finish or cancel"}
            </a>
            <a className={"btn " + (stale || !mobile ? "btn-outline" : "btn-primary")} href={link(open.id)}>
              {stale ? "Review earlier count" : mobile ? "Resume scanning" : "View live count"}
            </a>
          </div>
        </section>
      )}
      {recovered?.mode === "recovery" && (
        <a className="block rounded-xl bg-info/10 p-4" href={link(recovered.id)}>
          <strong>
            Partial count · {warehouseCalendarDay(new Date(recovered.startedAt))} ·{" "}
            {recovered._count.observations} Pick Wave scans →
          </strong>
          <p className="text-sm">
            Only scanned units were updated. This leaves the last full audit and its worklist in place.
          </p>
        </a>
      )}
      {latest && (
        <a
          className="flex flex-wrap gap-1 justify-between border border-base-300 rounded-xl p-4 hover:border-primary"
          href={latest.active ? link(latest.id) + "&results=1" : "/tools/reconciliation?id=" + latest.id}
        >
          <strong>
            {latest.active ? "Preview results · scanning still open" : "Open reconciliation"} →
          </strong>
          <span className="text-sm">
            Audit {warehouseCalendarDay(new Date(latest.startedAt))} · Dispatch {latest.dispatchDate}
          </span>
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
        <div className={"grid gap-5 items-start " + (!mobile ? "lg:grid-cols-2" : "")}>
          {mobile ? (
            !open && (
              <div className="alert">
                No count is open. On desktop, go to Inventory Audit and choose Begin audit.
                <a className="link" href={path}>
                  Refresh here
                </a>
              </div>
            )
          ) : (
            <Prepare today={initial.today} tomorrow={tomorrow} blocked={!!open} />
          )}
          <div className="space-y-4 min-w-0">
            {manager && !mobile && !open && <Recovery />}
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

export function AuditWalk({
  today,
  previewOnly,
  initial,
  operator,
  finish,
}: {
  today: string;
  previewOnly: boolean;
  initial: Walk;
  operator: string;
  finish: boolean;
}) {
  const { mobile } = useExperience();
  const [run, setRun] = useState(initial);
  const labels = usePropertyLabels(run.id, previewOnly);
  const [filter, setFilter] = useState("All"),
    [query, search] = useState("");
  const [feedback, setFeedback] = useState<ScannerFeedback | null>(null);
  const [err, error] = useState(""),
    [busy, working] = useState(false),
    [notes, setNotes] = useState("");
  const open = !!run.active,
    partial = run.mode === "recovery",
    baseline = run.mode === "baseline" || partial;
  const [resumeEarlier, setResumeEarlier] = useState(false);
  const [closing, setClosing] = useState(finish && open);
  const [withoutScans, setWithoutScans] = useState(false);
  const empty = run.observations.length === 0;
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (closing && open) dialog.current?.showModal();
    else dialog.current?.close();
  }, [closing, open]);
  function requestFinish() {
    error("");
    setWithoutScans(false);
    setClosing(true);
  }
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
  const stale = auditDay !== today;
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
            : issue || (l.expected ? "Scan saved" : "Unexpected unit recorded"),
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
      if (!saved.active) {
        setClosing(false);
        setFilter("All");
      }
    } catch (e) {
      error((e as Error).message);
    } finally {
      working(false);
    }
  }
  const title = partial ? "Partial count" : baseline ? "Pick Wave baseline" : "Inventory Audit";
  return (
    <div className="space-y-5">
      <header className="flex flex-wrap justify-between gap-3 items-center">
        <div>
          <a className="link text-sm" href={path + "?overview=1"}>
            ← All audits
          </a>
          <h1 className="text-2xl font-bold mt-1">
            {title} · {auditDay}
          </h1>
          <p className="text-sm">
            Dispatch {run.dispatchDate} · {label(run)} · {time(run.startedAt)} CT{" "}
            {run.finishedAt && " – " + time(run.finishedAt) + " CT"}
          </p>
        </div>
        {run.mode === "walk" && (
          <a className={open ? "btn btn-outline" : "btn btn-primary"} href={open ? link(run.id) + "&results=1" : "/tools/reconciliation?id=" + run.id}>
            {open ? "Preview results" : "Open reconciliation"}
          </a>
        )}
        {open && (
          <button className="btn btn-outline" disabled={busy} onClick={() => action("detail")}>
            Refresh scans
          </button>
        )}
      </header>
      {run.mode === "cancelled" && (
        <p className="alert alert-info">
          Empty audit cancelled.{" "}
          <a className="link" href={path}>
            Prepare another audit
          </a>
        </p>
      )}
      {mobile && open && stale && !resumeEarlier && (
        <button
          className="btn btn-outline w-full"
          onClick={() => setResumeEarlier(true)}
        >
          Add scans to earlier audit · {auditDay}
        </button>
      )}
      {mobile && open && (!stale || resumeEarlier) && (
        labels.loading ? <p role="status">Opening scanner…</p> : <ScannerCapture
          autoActivate={!finish || resumeEarlier}
          title={stale ? "Earlier audit · " + auditDay : "Inventory Audit"}
          onFinish={requestFinish}
          description="Scan each unit. Check suggested lanes before moving items."
          targets={targets}
          startLabel="Resume scanning"
          manualPlaceholder="LPN, serial, MSN or order"
          action="Verify"
          count={seen.size}
          countLabel="units seen"
          onScan={scan}
          enabled={!busy && !closing && !labels.opened}
          result={labels.status}
          controls={labels.controls}
          feedback={feedback}
        />
      )}
      {run.mode === "walk" && <AuditSteps stage={open ? (closing ? 2 : 1) : 3} />}
      {open && (
        <section
          className={
            "p-4 rounded-xl flex flex-wrap items-center justify-between gap-3 " +
            (stale ? "bg-warning/15 border border-warning" : "bg-primary/10")
          }
        >
          <div className="flex-1 min-w-48">
            <strong>{stale ? "Earlier count · " + auditDay : "Scanning is open"}</strong>
            <p className="text-sm">
              {stale
                ? "Any new scans will be added to this earlier audit."
                : mobile
                  ? "Exit keeps this count open. Finish when the whole team is done."
                  : "Open Inventory Audit on a handheld to scan. Finish here when the whole team is done."}
            </p>
          </div>
          <button className="btn btn-primary" disabled={busy} onClick={requestFinish}>
            {run.observations.length ? "Finish scanning" : "Finish or cancel"}
          </button>
        </section>
      )}
      {err && !closing && (
        <p className="alert alert-error" role="alert">
          {err}
        </p>
      )}
      {run.mode === "walk" && !open && (
        <section className={"alert " + (empty ? "alert-warning" : "alert-success")}>
          <div className="min-w-0 break-words">
            <strong>{empty ? "Audit complete · No scans" : "Audit complete"}</strong>
            {empty && run.finishedAt && (
              <>
                <p>Closed by {run.people[run.finishedBy ?? ""] ?? run.finishedBy} · {time(run.finishedAt)} CT</p>
                <p className="whitespace-pre-wrap">{run.notes}</p>
              </>
            )}
            <p>Scanning is closed. Review missing items in Reconciliation. Manage follow-ups in the Worklist.</p>
          </div>
          <a className="btn btn-sm btn-outline" href={link(run.id) + "&results=1"}>Audit results</a>
          <a className="btn btn-sm" href={path}>
            Prepare another audit
          </a>
        </section>
      )}
      {partial && (
        <p className="alert alert-info">
          Recovered Pick Wave · Partial count only. Delivery checks are unknown. Full audit results remain
          separate.
        </p>
      )}
      {open && (
        <dialog
          ref={dialog}
          className="modal"
          aria-labelledby="finish-title"
          onCancel={(e) => {
            if (busy) e.preventDefault();
            else setClosing(false);
          }}
        >
          <section className="modal-box max-h-[96dvh] space-y-3 p-4 text-sm sm:p-6 sm:text-base">
            <h2 id="finish-title" className="text-lg font-bold">
              {!empty ? "Finish scanning for everyone?" : withoutScans ? "Finish without scans?" : "No scans saved"}
            </h2>
            <p>
              <span className="whitespace-nowrap">Audit {auditDay}</span> ·{" "}
              <span className="whitespace-nowrap">Dispatch {run.dispatchDate}</span>
            </p>
            {run.observations.length > 0 ? (
              <>
                <div className="rounded-xl bg-base-200 p-4">
                  <b>
                    {run.observations.length} {run.observations.length === 1 ? "scan" : "scans"} · {seen.size}{" "}
                    identified LPNs
                  </b>
                  <p>
                    {missing.length} expected units unseen · {unknown.length} unidentified scans
                  </p>
                </div>
                <p>
                  This closes all scanners for this count. Unseen units stay unverified. You can reconcile
                  later.
                </p>
                <details>
                  <summary className="cursor-pointer font-semibold">Add handoff notes (optional)</summary>
                  <textarea
                    className="textarea w-full mt-1"
                    aria-label="Handoff notes"
                    maxLength={2000}
                    value={notes}
                    placeholder="Anything the next shift should check?"
                    onChange={(e) => setNotes(e.target.value)}
                  />
                </details>
              </>
            ) : (
              withoutScans ? (
                <>
                  <p className="rounded-lg bg-warning/15 p-3">
                    This closes scanning for everyone. No units will be verified. Each flagged item will still need an answer in reconciliation.
                  </p>
                  <label className="block font-semibold">
                    Why are you finishing without scans?
                    <textarea className="textarea w-full mt-1 font-normal" required maxLength={2000}
                      value={notes} disabled={busy} onChange={(e) => setNotes(e.target.value)} />
                  </label>
                  <p className="text-sm">Your name, the time and this explanation will be saved with the audit.</p>
                </>
              ) : (
                <p>Keep the audit open to scan, or cancel it to start over. Finishing without scans requires an explanation and opens reconciliation.</p>
              )
            )}
            {err && (
              <p className="alert alert-error" role="alert">
                {err}
              </p>
            )}
            <div className="sticky bottom-0 bg-base-100 grid gap-2 sm:flex sm:flex-wrap sm:justify-end">
              <button className="btn btn-outline" disabled={busy} onClick={() => setClosing(false)}>
                Keep open
              </button>
              {err && (
                <button className="btn btn-outline" disabled={busy} onClick={() => action("detail")}>
                  Refresh scans
                </button>
              )}
              {empty && !withoutScans ? (
                <>
                  <button className="btn btn-outline" disabled={busy || !!err} onClick={() => setWithoutScans(true)}>
                    Finish without scans…
                  </button>
                  <button className="btn btn-primary" disabled={busy || !!err} onClick={() => action("cancel")}>
                    Cancel empty audit
                  </button>
                </>
              ) : (
                <button
                  className={"btn " + (empty ? "btn-warning" : "btn-primary")}
                  disabled={busy || !!err || (empty && !notes.trim())}
                  onClick={() => action("finish", { count: run.observations.length, notes })}
                >
                  {busy ? "Saving…" : empty ? "Finish with 0 scans" : "Finish and save count"}
                </button>
              )}
            </div>
          </section>
        </dialog>
      )}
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
              {sources.sthAt && <> · STH {time(sources.sthAt)}</>}
              {sources.marsAt && <> · MARS {time(sources.marsAt)}</>} CT. Lanes follow saved staging rules.
              STH matches use the work order and item.
            </p>
            {!!sources.unmatchedLines && (
              <p className="alert alert-warning">
                {sources.unmatchedLines} manifest lines have no LPN match.
              </p>
            )}
          </>
        )}
        {run.notes && !(empty && run.mode === "walk") && <p className="whitespace-pre-wrap">{run.notes}</p>}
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
    </div>
  );
}
