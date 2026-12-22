"use client";

import { useEffect, useState } from "react";
import type { DailyReceiving } from "@/lib/daily-receiving";
import type { DailyCycle } from "@/lib/daily-cycle";
import { useExperience } from "@/components/ExperienceProvider";
import { WAREHOUSE_TIMEZONE } from "@/lib/pick-waves-manifest-core";

const clock = new Intl.DateTimeFormat("en-US", {
  timeZone: WAREHOUSE_TIMEZONE,
  hour: "numeric",
  minute: "2-digit",
});
function date(day: string, short = false) {
  return new Date(day + "T12:00:00Z").toLocaleDateString("en-US", {
    weekday: short ? undefined : "short",
    month: "short",
    day: "numeric",
    timeZone: WAREHOUSE_TIMEZONE,
  });
}
function activity(value: Pick<NonNullable<DailyCycle["live"]>, "count" | "operators">) {
  return (
    value.count +
    (value.count === 1 ? " scan" : " scans") +
    (value.operators.length ? " by " + value.operators.join(", ") : "")
  );
}

function Receiving({ data }: { data: DailyReceiving }) {
  const { expected, received, asOf, current, shipments } = data;
  return (
    <div className="space-y-2 text-sm">
      <div className="flex flex-wrap justify-between gap-x-3 gap-y-1">
        {expected > 0 && <strong className="tabular-nums">{received} of {expected} units received</strong>}
        <span className={current ? "text-xs text-base-content/70" : "text-xs font-medium text-warning"}>
          {asOf ? "WMS · " + (current ? "" : new Date(asOf).toLocaleDateString("en-US", { timeZone: WAREHOUSE_TIMEZONE, month: "short", day: "numeric" }) + " · ") + clock.format(new Date(asOf)) + " CT"
            : "Waiting for the first ASN sync"}
        </span>
      </div>
      {!!expected && (
        <>
          <progress className="progress progress-info h-2 w-full block" aria-label="Units received" max={expected} value={received} />
          <div className="divide-y divide-base-300 rounded-xl border border-base-300 px-3">
            {shipments.map(s => (
              <div key={s.id} className="grid gap-1 py-2 sm:grid-cols-[1fr_auto] sm:items-center">
                <div className="min-w-0 break-words">
                  <b>{[s.carrier, s.trailer].filter(Boolean).join(" · ") || "Shipment " + s.id}</b>
                  <div className="text-xs text-base-content/70">
                    {s.bill ? "BOL " + s.bill : "ASN " + s.id}
                    {s.cancelled > 0 && " · " + s.cancelled + " canceled"}
                    {s.overages > 0 && " · " + s.overages + " extra"}
                  </div>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs">{s.status}</span>
                  <b className="tabular-nums">{s.received} / {s.expected}</b>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
      <p className="text-xs text-base-content/70">
        {current ? "Based on today’s scheduled arrivals." : "Update WMS to confirm today’s arrivals."} Receiving can continue during Finals.
      </p>
    </div>
  );
}

export default function DailyProgress() {
  const { mobile } = useExperience();
  const [data, setData] = useState<DailyCycle>();
  const [expanded, setExpanded] = useState<boolean>();
  const [error, setError] = useState(false);
  const [denied, hide] = useState(false);
  const [refresh, reload] = useState(0);
  useEffect(() => {
    if (denied) return;
    const controller = new AbortController();
    let running = false;
    async function load() {
      if (running || document.hidden) return;
      running = true;
      try {
        const response = await fetch("/api/admin/daily-cycle", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (response.status === 401 || response.status === 403) {
          hide(true);
          return;
        }
        if (!response.ok) throw Error();
        const cycle: DailyCycle = await response.json();
        if (!controller.signal.aborted) {
          setData(cycle);
          setError(false);
        }
      } catch {
        if (!controller.signal.aborted) setError(true);
      } finally {
        running = false;
      }
    }
    void load();
    const timer = window.setInterval(load, 60000);
    document.addEventListener("visibilitychange", load);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [refresh, denied]);
  if (denied) return null;
  const open = expanded ?? !mobile;
  const complete = data?.percent === 100;
  return (
    <section
      aria-label="Daily progress"
      className={
        "mb-7 rounded-2xl border border-base-300 bg-base-100 shadow-sm " + (mobile ? "mx-auto max-w-lg" : "")
      }
    >
      {error && (
        <div role="status" className="flex flex-wrap justify-between items-center gap-2 p-4 text-sm">
          <span>{data ? "Showing the last saved progress." : "Daily progress is unavailable."}</span>
          <button className="btn btn-sm btn-outline" onClick={() => reload((n) => n + 1)}>
            Retry
          </button>
        </div>
      )}
      {!data && !error && (
        <div role="status" className="p-5 text-sm">
          Checking today’s progress…
        </div>
      )}
      {data && (
        <>
          <div className="p-4 sm:px-6 sm:py-5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-xl font-bold">Daily progress</h2>
                  <a href="/tools/daily-progress" className="link link-primary text-sm font-semibold">History →</a>
                </div>
                <p className="mt-1 text-sm text-base-content/75">
                  Today · {date(data.day, mobile)} ·{" "}
                  <span className="whitespace-nowrap">Dispatch {date(data.dispatch, mobile)}</span>
                </p>
              </div>
              <strong
                className={"text-3xl tabular-nums " + (complete ? "text-success" : "text-base-content")}
              >
                {data.percent}%
              </strong>
            </div>
            <progress
              aria-label="Daily steps complete"
              className={
                "progress my-3 block w-full h-2.5 " + (complete ? "progress-success" : "progress-primary")
              }
              max={data.total}
              value={data.done}
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                aria-controls="daily-steps"
                aria-expanded={open}
                onClick={() => setExpanded(!open)}
                className="flex items-center gap-2 py-1 text-sm font-semibold hover:underline"
              >
                <svg
                  aria-hidden
                  className={"size-4 " + (open ? "rotate-180" : "")}
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <path d="m3 6 5 5 5-5" />
                </svg>
                {data.done} of {data.total} {mobile ? "done" : "steps complete"}
              </button>
              <a className="btn btn-primary btn-sm" href={data.next.href}>
                {mobile && !data.live && !data.earlier ? "Open audit" : data.next.label} →
              </a>
            </div>
            {data.earlier && (
              <p className="mt-2 rounded-lg bg-warning/15 p-2 text-sm">
                The {date(data.earlier)} count is still open. Finish it before starting today’s audit.
              </p>
            )}
            {data.live && (
              <p className="mt-2 text-sm break-words">
                {data.live.closed && !data.live.count
                  ? <strong>Audit closed without scans · See the audit for the reason</strong>
                  : <>{activity(data.live)} · {data.live.closed ? "Audit complete" : "Scanning open"}</>}
              </p>
            )}
            {data.reconciliation && data.reconciliation.total > 0 && (
              <a className="mt-3 block text-sm hover:underline" href={data.reconciliation.href}>
                <span className="flex flex-wrap justify-between gap-x-2">
                  <b>Reconciliation</b>
                  <span>{data.reconciliation.answered} of {data.reconciliation.total} answered →</span>
                </span>
                <progress aria-label="Reconciliation items answered" className="progress progress-success w-full h-2"
                  value={data.reconciliation.answered} max={data.reconciliation.total} />
              </a>
            )}
            {data.finals && data.finals.total > 0 && (
              <a className="mt-3 block text-sm hover:underline" href={data.finals.href}>
                <span className="flex flex-wrap justify-between gap-x-2">
                  <b>Finals</b>
                  <span>{data.finals.finalized} of {data.finals.total} LPNs finalized →</span>
                </span>
                <progress aria-label="LPNs finalized" className="progress progress-success w-full h-2"
                  value={data.finals.finalized} max={data.finals.total} />
              </a>
            )}
            {data.parts && data.parts.total > 0 && (
              <a className="mt-3 block text-sm hover:underline" href={data.parts.href}>
                <span className="flex flex-wrap justify-between gap-x-2">
                  <b>Parts</b>
                  <span>{data.parts.complete} of {data.parts.total} bins complete{data.parts.shortages ? " · " + data.parts.shortages + " short" : ""} →</span>
                </span>
                <progress aria-label="Parts bins complete" className="progress progress-success w-full h-2"
                  value={data.parts.complete} max={data.parts.total} />
              </a>
            )}
            {data.partial && (
              <a
                className="mt-2 block rounded-lg bg-info/10 px-3 py-2 text-sm break-words hover:underline"
                href={data.partial.href}
              >
                <b>Partial count</b> · {activity(data.partial)} recovered from Pick Wave. Tracked separately.
                →
              </a>
            )}
          </div>
          <div id="daily-steps" hidden={!open}>
            {data.phases.map((phase) => (
              <div key={phase.name} className="border-t border-base-300 px-4 py-3 sm:px-6">
                <h3 className="text-xs tracking-wider font-bold uppercase text-base-content/70">
                  {phase.name} · CT
                </h3>
                {phase.checks && phase.checks.length > 0 && (
                  <div className="grid gap-2 mt-2 grid-cols-2 lg:grid-cols-4">
                    {phase.checks.map((check) => (
                      <a key={check.name} className="rounded-lg p-2 bg-base-200 hover:underline" href={check.href}>
                        <div className="text-sm font-semibold">
                          <span className={check.done ? "text-success" : ""}>{check.done ? "✓" : "○"}</span> {check.name}
                        </div>
                        <p className="text-xs break-words">{check.detail}
                          {check.at && " · " + clock.format(new Date(check.at))}</p>
                      </a>
                    ))}
                  </div>
                )}
                <ul className={"mt-1 grid gap-x-5 " + (phase.steps.length > 1 ? "sm:grid-cols-2" : "")}>
                  {phase.steps.map((step) => (
                    <li key={step.name} className="min-w-0">
                      <a
                        href={step.href}
                        className="flex items-center gap-2 rounded-lg py-2 text-sm hover:bg-base-200"
                      >
                        <span
                          aria-hidden
                          className={
                            "grid size-5 shrink-0 place-items-center rounded-full text-xs font-bold " +
                            (step.done
                              ? "bg-success text-success-content"
                              : "border-2 border-base-content/30")
                          }
                        >
                          {step.done ? "✓" : ""}
                        </span>
                        <span className="sr-only">{step.done ? "Complete" : "Incomplete"}</span>
                        <span className="flex flex-1 flex-wrap justify-between items-baseline gap-x-2">
                          <span className="font-medium">{step.name}</span>
                          <span className="text-xs text-base-content/75 break-words">
                            {step.detail}
                            {step.at && (
                              <>
                                {" "}
                                · <time dateTime={step.at}>{clock.format(new Date(step.at))}</time>
                              </>
                            )}
                          </span>
                        </span>
                      </a>
                    </li>
                  ))}
                </ul>
                {phase.receiving && <Receiving data={phase.receiving} />}
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
