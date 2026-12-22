"use client";

import FinishDay, { ReopenDay } from "./FinishDay";
import { dailyStages, nextStage, stageAction } from "@/lib/daily-stages";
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
        {expected > 0 && (
          <strong className="tabular-nums">
            {received} of {expected} units received
          </strong>
        )}
        <span className={current ? "text-xs text-base-content/70" : "text-xs font-medium text-warning"}>
          {asOf
            ? "WMS · " +
              (current
                ? ""
                : new Date(asOf).toLocaleDateString("en-US", {
                    timeZone: WAREHOUSE_TIMEZONE,
                    month: "short",
                    day: "numeric",
                  }) + " · ") +
              clock.format(new Date(asOf)) +
              " CT"
            : "Waiting for the first ASN sync"}
        </span>
      </div>
      {!!expected && (
        <>
          <progress
            className="progress progress-info h-2 w-full block"
            aria-label="Units received"
            max={expected}
            value={received}
          />
          <div className="divide-y divide-base-300 rounded-xl border border-base-300 px-3">
            {shipments.map((s) => (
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
                  <b className="tabular-nums">
                    {s.received} / {s.expected}
                  </b>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
      <p className="text-xs text-base-content/70">
        {current ? "Based on today’s scheduled arrivals." : "Update WMS to confirm today’s arrivals."}{" "}
        Receiving can continue during Finals.
      </p>
    </div>
  );
}

export default function DailyProgress({ stage }: { stage?: string }) {
  const { mobile } = useExperience();
  const [data, setData] = useState<DailyCycle>();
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
          setData((old) => (old?.day === cycle.day && old.revision > cycle.revision ? old : cycle));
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
  // The calendar and the saved report are server-rendered. Refresh them together
  // when this tab (or another admin) finishes the day.
  useEffect(() => {
    if (stage !== undefined && data?.closure) {
      window.location.replace("/tools/daily-progress?day=" + data.day);
    }
  }, [data, stage]);
  if (denied) return null;
  const stages = data ? dailyStages(data) : [];
  const next = data ? nextStage(data, stages) : null;
  const nextAction = data && next ? stageAction(data, next.phase) : null;
  const selected =
    stage === undefined || data?.closure
      ? undefined
      : (stages.find((s) => s.id === stage) ?? next ?? stages[0]);
  const action = data && selected ? stageAction(data, selected.phase) : null;
  function toTool(href: string) {
    return mobile && href.endsWith("/board") ? href.slice(0, -6) : href;
  }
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
          <div className="p-3 sm:px-5 sm:py-4">
            <div className="flex items-center gap-3">
              <a className="font-bold text-lg hover:underline" href="/tools/daily-progress?day=today">
                Today
              </a>
              <span className="text-sm text-base-content/70">{date(data.day, mobile)}</span>
              <a className="text-sm link link-primary" href="/tools/daily-progress?day=history">
                History
              </a>
              <strong className="ml-auto text-xl tabular-nums">{data.percent}%</strong>
            </div>
            <progress
              aria-label="Daily steps complete"
              value={data.done}
              max={data.total}
              className={
                "progress my-2 block w-full h-2 " + (complete ? "progress-success" : "progress-primary")
              }
            />
            <nav
              aria-label="Daily stages"
              className="grid grid-cols-[.85fr_1.35fr_1.15fr_1fr_.85fr] sm:grid-cols-5"
            >
              {stages.map((item) => (
                <a
                  key={item.id}
                  href={item.href}
                  aria-label={item.name + " " + item.percent + "%"}
                  aria-current={selected === item ? "page" : undefined}
                  className={
                    "rounded-lg text-center py-1.5 hover:bg-base-200 " +
                    (selected === item ? "bg-primary/10 text-primary" : "")
                  }
                >
                  <span className="text-[11px] sm:text-sm block font-medium">
                    {item.id === "reconciliation" ? (
                      <>
                        <span className="sm:hidden">Reconcile</span>
                        <span className="hidden sm:inline">Reconciliation</span>
                      </>
                    ) : (
                      item.name
                    )}
                  </span>
                  <strong
                    className={"text-base tabular-nums " + (item.percent === 100 ? "text-success" : "")}
                  >
                    {item.percent}%
                  </strong>
                </a>
              ))}
            </nav>
            <div className="mt-2 pt-2 flex flex-wrap gap-2 items-center justify-between border-t border-base-300 text-sm">
              {data.closure ? (
                <>
                  <a className="link link-primary" href={"/tools/daily-progress?day=" + data.day}>
                    {complete ? "Closed" : "Closed early"} · {data.closure.by} ·{" "}
                    {clock.format(new Date(data.closure.at))} CT →
                  </a>
                  <ReopenDay day={data.day} revision={data.revision} />
                </>
              ) : (
                <>
                  {next && nextAction ? (
                    <a
                      className="min-w-0 flex-1 link link-primary font-semibold"
                      href={toTool(nextAction.href)}
                    >
                      Next ·{" "}
                      {mobile && nextAction.label === "Open Finals Board" ? "Open Final" : nextAction.label} →
                    </a>
                  ) : (
                    <span className="font-semibold">All steps complete</span>
                  )}
                  <FinishDay key={data.day} data={data} onClosed={setData} />
                </>
              )}
            </div>
          </div>
          {selected && action && (
            <div className="border-t border-base-300 px-4 py-4 sm:p-6">
              <div className="flex flex-wrap justify-between gap-3 items-center mb-4">
                <div>
                  <h2 className="text-lg font-bold">
                    {selected.phase.name} · {selected.percent}%
                  </h2>
                  <p className="text-sm text-base-content/75">
                    {selected.detail} · Dispatch {date(data.dispatch)} · CT
                  </p>
                </div>
                <a href={toTool(action.href)} className="btn btn-primary btn-sm">
                  {mobile && action.label === "Open Finals Board" ? "Open Final" : action.label} →
                </a>
              </div>
              {data.earlier && selected.id !== "receiving" && (
                <p className="rounded-lg bg-warning/15 p-2 text-sm">
                  The {date(data.earlier)} count is still open.
                </p>
              )}
              {selected.id === "audit" && (
                <>
                  {data.live && (
                    <p className="mb-2 text-sm break-words">
                      {data.live.closed && !data.live.count
                        ? "Audit closed without scans · See results for the reason"
                        : activity(data.live) +
                          " · " +
                          (data.live.closed ? "Audit complete" : "Scanning open")}
                    </p>
                  )}
                  {data.partial && (
                    <a
                      className="mb-3 block rounded-lg bg-info/10 p-3 text-sm hover:underline"
                      href={data.partial.href}
                    >
                      <b>Partial count</b> · {activity(data.partial)} recovered from Pick Wave. Tracked
                      separately. →
                    </a>
                  )}
                </>
              )}
              <StageChecklist phase={selected.phase} toTool={toTool} />
              <p className="mt-4 border-t border-base-300 pt-3 text-xs text-base-content/70">
                Overall progress · {data.done} of {data.total} milestones complete. Each stage shows its own
                progress.
              </p>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function StageChecklist({
  phase,
  toTool,
}: {
  phase: DailyCycle["phases"][number];
  toTool: (href: string) => string;
}) {
  return (
    <>
      {" "}
      {phase.checks && phase.checks.length > 0 && (
        <div className="grid gap-2 mt-2 grid-cols-2 lg:grid-cols-4">
          {phase.checks.map((check) => (
            <a
              key={check.name}
              className="rounded-lg p-2 bg-base-200 hover:underline"
              href={toTool(check.href)}
            >
              <div className="text-sm font-semibold">
                <span className={check.done ? "text-success" : ""}>{check.done ? "✓" : "○"}</span>{" "}
                {check.name}
              </div>
              <p className="text-xs break-words">
                {check.detail}
                {check.at && " · " + clock.format(new Date(check.at))}
              </p>
            </a>
          ))}
        </div>
      )}
      <ul className={"mt-1 grid gap-x-5 " + (phase.steps.length > 1 ? "sm:grid-cols-2" : "")}>
        {phase.steps.map((step) => (
          <li key={step.name} className="min-w-0">
            <a
              href={toTool(
                step.name === "Finish scanning" && !step.done && step.href.includes("?id=")
                  ? step.href + "&finish=1"
                  : step.href,
              )}
              className="flex items-center gap-2 rounded-lg py-2 text-sm hover:bg-base-200"
            >
              <span
                aria-hidden
                className={
                  "grid size-5 shrink-0 place-items-center rounded-full text-xs font-bold " +
                  (step.done ? "bg-success text-success-content" : "border-2 border-base-content/30")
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
    </>
  );
}
