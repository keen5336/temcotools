import type { ProgressDay } from "@/lib/daily-history";
import FinishDay, { ReopenDay } from "./FinishDay";
import { warehouseCalendarDay, WAREHOUSE_TIMEZONE } from "@/lib/pick-waves-manifest-core";
import { offsetDay } from "@/lib/warehouse-days";

const url = (day: string) => "/tools/daily-progress?day=" + day;
const date = (day: string, options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" }) =>
  new Date(day + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: WAREHOUSE_TIMEZONE, ...options });
const time = (at: Date | string) =>
  new Date(at).toLocaleString("en-US", {
    timeZone: WAREHOUSE_TIMEZONE,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

export function DailyCalendar({ data }: { data: ProgressDay }) {
  const { day, today, dates } = data;
  return (
    <section
      aria-label="Warehouse calendar"
      className="rounded-2xl border border-base-300 bg-base-100 p-3 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <form action="/tools/daily-progress" className="flex items-center gap-2">
          <input
            aria-label="Warehouse day"
            name="day"
            type="date"
            required
            key={day}
            defaultValue={day}
            min="2000-01-01"
            max={today}
            className="input input-bordered w-44"
          />
          <button className="btn btn-primary">View day</button>
        </form>
        <div className="flex items-center gap-2 text-sm">
          <a className="btn btn-sm btn-ghost" href={url(offsetDay(day, -1))}>
            ← Previous
          </a>
          {day < today && (
            <a className="btn btn-sm btn-ghost" href={url(offsetDay(day, 1))}>
              Next →
            </a>
          )}
          <a href={url("today")} className={"btn btn-sm " + (day === today ? "btn-primary" : "btn-outline")}>
            Today
          </a>
        </div>
      </div>
      <nav aria-label="Browse days" className="grid grid-cols-7 gap-1 mt-4 sm:gap-2">
        {dates.map((d) => {
          const label = d.closed
            ? "Closed"
            : d.date === today
              ? "Live"
              : d.counts
                ? d.counts === 1
                  ? "1 count"
                  : d.counts + " counts"
                : d.finals
                  ? "Finals"
                  : d.wms
                    ? "WMS"
                    : "";
          return (
            <a
              key={d.date}
              href={url(d.date === today ? "today" : d.date)}
              aria-current={d.date === day ? "date" : undefined}
              aria-label={date(d.date) + " " + label}
              className={
                "rounded-xl text-center py-2 transition-colors " +
                (d.date === day ? "bg-primary text-primary-content" : "bg-base-200 hover:bg-base-300")
              }
            >
              <span className="block text-xs">
                {d.date === today ? "Today" : date(d.date, { weekday: "short" })}
              </span>
              <strong className="text-lg tabular-nums">{Number(d.date.slice(-2))}</strong>
              <span className="hidden sm:block text-xs">{label || "—"}</span>
              <span
                className={"mx-auto block size-1 rounded-full sm:hidden " + (label ? "bg-current" : "")}
              />
            </a>
          );
        })}
      </nav>
    </section>
  );
}

export default function DailyHistory({ data }: { data: NonNullable<ProgressDay["history"]> }) {
  const { cycle, counts } = data;
  const { day, dispatch, phases, live, partial, finals, archived, parts, reconciliation } = cycle;
  const saved = !!cycle.closure || cycle.done > 0 || counts.length > 0;
  const links = new Map([
    ["Reconciliation", reconciliation?.href],
    ["Finals", !archived && finals?.href],
    ["Parts", !archived && parts?.href],
  ]);

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-base-300 bg-base-100 p-4 sm:p-6">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold">{date(day, { dateStyle: "full" })}</h2>
            <p className="text-sm text-base-content/70">
              Shakopee · Central time{saved && " · Dispatch " + date(dispatch)}
            </p>
          </div>
          {saved && <strong className="text-3xl tabular-nums">{cycle.percent}%</strong>}
        </div>
        {!cycle.closure && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm text-base-content/70">Day still open</span>
            <FinishDay key={day} data={cycle} historical />
          </div>
        )}
        {saved ? (
          <>
            <progress
              aria-label="Recorded milestones"
              max={cycle.total}
              value={cycle.done}
              className="progress progress-primary my-3 block h-2 w-full"
            />
            <p className="text-sm">
              <b>
                {cycle.done} of {cycle.total} steps recorded
              </b>{" "}
              {cycle.closure
                ? "· Saved at close"
                : "· Includes later updates to this day’s counts and Final."}
            </p>
            {cycle.closure && (
              <div className="rounded-xl bg-base-200 mt-3 p-3 text-sm">
                <b>{cycle.done === cycle.total ? "Day closed" : "Day closed early"}</b> · {cycle.closure.by} ·{" "}
                {time(cycle.closure.at)} CT
                {(cycle.earlier || (live && !live.closed)) && (
                  <p className="mt-1">
                    A count was open at close.{" "}
                    <a className="link" href={cycle.next.href}>
                      View count →
                    </a>
                  </p>
                )}
                {day === warehouseCalendarDay() && (
                  <div className="mt-2">
                    <ReopenDay day={day} revision={cycle.revision} />
                  </div>
                )}
                {cycle.closure.reason && (
                  <p className="mt-1 break-words whitespace-pre-wrap">{cycle.closure.reason}</p>
                )}
              </div>
            )}
            {!phases.find((p) => p.receiving)?.receiving?.current && (
              <p className="mt-1 text-sm text-base-content/70">
                Receiving has no saved snapshot. The percentage only credits confirmed steps.
              </p>
            )}
          </>
        ) : (
          <p className="mt-4 border-t border-base-300 pt-4">No saved activity for this warehouse day.</p>
        )}
      </section>
      {saved && (
        <div className="grid items-start gap-4 md:grid-cols-2">
          {phases.map(({ name, steps, checks, receiving }) => {
            const href = links.get(name);
            const complete = steps.filter((s) => s.done).length;
            const audit = name === "Morning audit";
            const isFinal = name === "Finals" || name === "Parts";
            return (
              <section
                key={name}
                className={
                  "min-w-0 rounded-2xl border border-base-300 bg-base-100 p-4 sm:p-5 " +
                  (audit ? "md:row-span-4" : "")
                }
              >
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-lg font-bold">{name}</h3>
                  <span
                    className={
                      "badge badge-sm " + (complete === steps.length ? "badge-success" : "badge-ghost")
                    }
                  >
                    {complete} / {steps.length}
                  </span>
                  {isFinal && archived && <span className="badge badge-sm">Archived</span>}
                  {href && (
                    <a className="link link-primary ml-auto text-sm" href={href}>
                      Open →
                    </a>
                  )}
                </div>
                {isFinal && finals && cycle.finalDispatch !== dispatch && (
                  <p className="mt-2 text-sm">Dispatch {date(cycle.finalDispatch)}</p>
                )}
                {audit && !live && (
                  <p className="mt-2 text-sm">No full audit recorded. Syncs are shown separately.</p>
                )}
                {audit && live && (
                  <p className="mt-2 text-sm">
                    {cycle.closure ? "Count at close" : "Latest count"} · {live.count} scans
                    {live.operators.length ? " by " + live.operators.join(", ") : ""}
                  </p>
                )}
                <ul className="mt-2 divide-y divide-base-200">
                  {steps.map((step, i) => {
                    const known =
                      step.done ||
                      (audit && live && i === steps.length - 1) ||
                      (isFinal && finals) ||
                      (name === "Reconciliation" && reconciliation) ||
                      receiving?.current;
                    return (
                      <li key={step.name} className="flex gap-2 py-2 text-sm">
                        <span
                          aria-label={step.done ? "Complete" : "Unconfirmed"}
                          className={
                            "w-4 shrink-0 font-bold " + (step.done ? "text-success" : "text-base-content/50")
                          }
                        >
                          {step.done ? "✓" : "–"}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap justify-between gap-x-2">
                            <b>{receiving ? "Scheduled shipments" : step.name}</b>
                            {step.at && <span className="text-xs text-base-content/70">{time(step.at)}</span>}
                          </div>
                          <p className="break-words text-base-content/75">
                            {known
                              ? step.detail
                              : receiving
                                ? "No snapshot available"
                                : "No completion recorded"}
                          </p>
                        </div>
                      </li>
                    );
                  })}
                </ul>
                {audit && counts.length > 0 && (
                  <div className="mt-3 space-y-2">
                    <h4 className="text-sm font-semibold">
                      Count history{cycle.closure && " · includes later activity"}
                    </h4>
                    {counts.map((c) => {
                      const cancelled = c.mode === "cancelled";
                      const recovered = c.mode === "recovery";
                      const id = encodeURIComponent(c.id);
                      return (
                        <div key={id} className="rounded-xl bg-base-200 p-3 text-sm">
                          <div className="flex flex-wrap items-center justify-between gap-1">
                            <b>
                              {cancelled
                                ? "Canceled"
                                : recovered
                                  ? "Recovered partial count"
                                  : c.finishedAt
                                    ? "Completed"
                                    : "Open"}{" "}
                              · {c._count.observations} scans
                            </b>
                            {!cancelled && (
                              <a
                                className="link link-primary"
                                href={
                                  "/tools/inventory-audit?id=" +
                                  id +
                                  (c.finishedAt && !recovered ? "&results=1" : "")
                                }
                              >
                                View count
                              </a>
                            )}
                          </div>
                          <p className="text-xs mt-1">
                            {time(c.startedAt)}
                            {c.finishedAt && " – " + time(c.finishedAt)}
                          </p>
                          {recovered && partial && partial.href.endsWith(id) && (
                            <p>{partial.operators.join(", ")}</p>
                          )}
                          {c.notes && <p className="mt-1 break-words">{c.notes}</p>}
                          {c.finishedAt && c.mode === "walk" && (
                            <a className="link mt-2 inline-block" href={"/tools/reconciliation?id=" + id}>
                              Reconciliation →
                            </a>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
                {receiving?.current && (
                  <div className="space-y-2 text-sm">
                    <p>
                      {receiving.received} of {receiving.expected} units · WMS{" "}
                      {receiving.asOf && time(receiving.asOf)}
                    </p>
                    {receiving.shipments.map((s) => (
                      <p key={s.id} className="flex justify-between gap-2">
                        <span>
                          {[s.carrier, s.trailer].filter(Boolean).join(" · ") || "ASN " + s.id} · {s.status}
                        </span>
                        <b>
                          {s.received}/{s.expected}
                        </b>
                      </p>
                    ))}
                  </div>
                )}
                {!!checks?.length && (
                  <details className="mt-2 text-sm">
                    <summary className="cursor-pointer font-semibold">Final source updates</summary>
                    {checks.map((c) => (
                      <p className="mt-2" key={c.name}>
                        {c.name} · {c.detail} {c.at && time(c.at)}
                      </p>
                    ))}
                  </details>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
