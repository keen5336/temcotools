"use client";

import { useEffect, useState } from "react";
import type { ShipBoard, ReviewInput } from "@/lib/ship-to-home";
import { ageBands, states, reasons, type Location } from "@/lib/ship-to-home-core";

type Row = ShipBoard["rows"][number];
const time = (s: string) =>
  s
    ? new Date(s).toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZone: "America/Chicago",
      }) + " CT"
    : "—";
const day = (s?: string | null) =>
  s
    ? new Date(s + "T12:00:00Z").toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      })
    : "—";
const dateTone = (r: Row) =>
  r.age === null
    ? "badge-ghost"
    : r.age > 7
      ? "badge-error"
      : r.age === 7
        ? "badge-warning"
        : r.age >= 5
          ? "badge-info"
          : "badge-success";
const color: Record<Location, string> = {
  "In warehouse": "bg-success",
  "Awaiting receipt": "bg-base-content/30",
  Missing: "bg-error",
  Staged: "bg-info",
  Verify: "bg-warning",
  Delivered: "bg-base-content/50",
};
const queues = {
  "All items": (r: Row) => !!r.identity,
  "To route": (r: Row) => r.ready,
  Exceptions: (r: Row) => !!r.followUp,
  "Review due": (r: Row) => r.followUp === "Due",
  "Check details": (r: Row) => !!r.warning,
};
function Details({
  row: r,
  manager,
  busy,
  today,
  save,
}: {
  row: Row;
  manager: boolean;
  busy: boolean;
  today: string;
  save: (i: ReviewInput) => void;
}) {
  const [reason, choose] = useState<ReviewInput["reason"]>(
    r.events[0]?.reviewDay ? r.events[0].reason : "partial",
  );
  const [note, write] = useState("");
  const [reviewDay, date] = useState("");
  const min = new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10);
  return (
    <div className="p-4 border-t border-base-300 bg-base-200/50 grid gap-5 lg:grid-cols-2 text-sm">
      <div className="space-y-3">
        <h3 className="font-semibold">Unit history</h3>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          <dt>Work order</dt>
          <dd>{r.trackingNumber || "—"}</dd>
          <dt>Received</dt>
          <dd>{r.receipt || (r.received ? "Confirmed · date unknown" : "No confirmed date")}</dd>
          <dt>Last count scan</dt>
          <dd>{time(r.seen)}</dd>
          <dt>Finals</dt>
          <dd>
            {r.finalized
              ? time(r.finalized) + (r.method === "manual_ui" ? " · Manual" : " · Scanned")
              : "No confirmation"}
          </dd>
          <dt>Dispatch</dt>
          <dd>{[r.dispatch, r.route, r.lane].filter(Boolean).join(" · ") || "Unassigned"}</dd>
          <dt>STH delivery</dt>
          <dd>{[r.date, r.status].filter(Boolean).join(" · ") || "Unconfirmed"}</dd>
        </dl>
        {r.auditId && (
          <a className="link link-primary" href={"/tools/reconciliation?id=" + r.auditId}>
            View reconciliation
          </a>
        )}
        {r.events.map((e, i) => (
          <div key={i} className="border-l-2 border-primary pl-3">
            <b>{reasons[e.reason]}</b>
            {e.reviewDay && " · Review " + e.reviewDay}
            <p>{e.note}</p>
            <p className="text-xs opacity-75">
              {e.by} · {time(e.at)}
            </p>
          </div>
        ))}
      </div>
      {manager && r.location !== "Delivered" && (
        <fieldset disabled={busy} className="space-y-3 min-w-0">
          <legend className="font-semibold">
            {r.followUp ? "Update exception" : "Record a routing exception"}
          </legend>
          <p>
            Keep this unit visible and pause routing review until the chosen day. Delivery dates and warehouse
            records stay unchanged.
          </p>
          <div className="flex flex-wrap gap-3">
            <label className="grow min-w-0">
              Reason
              <select
                className="select block w-full"
                value={reason}
                onChange={(e) => choose(e.target.value as ReviewInput["reason"])}
              >
                {Object.entries(reasons)
                  .filter(([k]) => k !== "clear" || !!r.followUp)
                  .map(([k, v]) => (
                    <option key={k} value={k}>
                      {k === "clear" ? "Clear exception" : v}
                    </option>
                  ))}
              </select>
            </label>
            {reason !== "clear" && (
              <label>
                Review on
                <input
                  type="date"
                  className="input block w-full"
                  min={min}
                  value={reviewDay}
                  onChange={(e) => date(e.target.value)}
                />
              </label>
            )}
          </div>
          <textarea
            className="textarea w-full"
            aria-label="Exception note"
            placeholder="Add a note for the next review"
            maxLength={600}
            value={note}
            onChange={(e) => write(e.target.value)}
          />
          <button
            className="btn btn-primary btn-sm"
            disabled={!note.trim() || (reason !== "clear" && reviewDay < min)}
            onClick={() =>
              save({
                identity: r.identity,
                version: r.version,
                note,
                reason,
                reviewDay: reason === "clear" ? null : reviewDay,
              })
            }
          >
            {reason === "clear" ? "Clear exception" : "Save exception"}
          </button>
        </fieldset>
      )}
    </div>
  );
}

export default function ShipToHome({ initial, manager }: { initial: ShipBoard; manager: boolean }) {
  const [data, setData] = useState(initial),
    [query, search] = useState(""),
    [selected, select] = useState(""),
    [busy, wait] = useState(false),
    [error, warn] = useState(""),
    [message, tell] = useState("");
  const [place, filter] = useState<Location | "Active">("Active"),
    [band, age] = useState(""),
    [queue, view] = useState<keyof typeof queues>("All items");
  const [limit, expand] = useState(80);
  function reset() {
    filter("Active");
    view("All items");
    age("");
    search("");
    select("");
    expand(80);
  }
  async function update(input?: ReviewInput) {
    if (busy) return;
    wait(true);
    warn("");
    tell("");
    try {
      const response = await fetch("/api/ship-to-home", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input ? { action: "save", ...input } : { action: "refresh" }),
      });
      const next = await response.json();
      if (!response.ok) throw Error(next.error || "Refresh the board to check the last update.");
      setData(next);
      select("");
      tell(input ? "Exception saved." : "Updated from saved warehouse records.");
    } catch (e) {
      warn(e instanceof Error ? e.message : "Refresh the board and try again.");
    } finally {
      wait(false);
    }
  }
  // Read only saved data while the board is visible. Never replace an open editor.
  useEffect(() => {
    if (selected || busy || error) return;
    const abort = new AbortController();
    const timer = setInterval(async () => {
      if (document.hidden) return;
      try {
        const res = await fetch("/api/ship-to-home", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "refresh" }),
          signal: abort.signal,
        });
        if (!res.ok) throw Error();
        const latest = await res.json();
        if (!abort.signal.aborted) setData(latest);
      } catch {
        if (!abort.signal.aborted) warn("Automatic refresh paused. Refresh the list to try again.");
      }
    }, 120000);
    return () => {
      clearInterval(timer);
      abort.abort();
    };
  }, [selected, busy, error]);
  const rows = data.rows.filter((r) =>
    place === "Active" ? r.location !== "Delivered" : r.location === place,
  );
  const list = rows.filter(
    (r) =>
      queues[queue](r) &&
      (!band || r.band === band) &&
      [r.orderNumber, r.sku, r.trackingNumber, r.lpn, r.description, r.lane, r.route]
        .join(" ")
        .toUpperCase()
        .includes(query.trim().toUpperCase()),
  );
  const active = data.rows.filter((r) => r.location !== "Delivered");
  const due = active.filter((r) => r.followUp === "Due").length;
  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-center gap-3">
        <div className="mr-auto">
          <h1 className="text-xl sm:text-3xl font-bold">Ship To Home</h1>
          <p className="hidden sm:block text-sm mt-1">Shakopee · {data.today} · Seven-day storage target</p>
        </div>
        <button className="btn btn-outline btn-sm" onClick={() => update()} disabled={busy}>
          {busy ? "Updating…" : "Refresh list"}
        </button>
      </header>
      <div className="text-xs flex flex-wrap gap-x-5 gap-y-1 opacity-80">
        <span>WMS · {time(data.wms)}</span>
        <span>STH sync · {time(data.sth)}</span>
        <span>Full count · {time(data.audit)}</span>
        <span className="hidden sm:block">Refreshes every 2 min while viewing the list</span>
      </div>
      <div className="grid gap-2 grid-cols-2 sm:grid-cols-3 lg:grid-cols-6">
        {(["Active", ...states.filter((s) => s !== "Delivered")] as const).map((s) => (
          <button
            key={s}
            aria-pressed={place === s}
            onClick={() => {
              reset();
              filter(s);
            }}
            className={
              "text-left rounded-xl p-2 flex justify-between items-center gap-1 sm:block sm:p-3 border transition-colors " +
              (place === s
                ? "bg-primary text-primary-content border-primary"
                : "bg-base-100 border-base-300 hover:border-primary")
            }
          >
            <span className="text-xs sm:text-sm font-semibold flex gap-1.5 items-center">
              {s !== "Active" && <span className={"size-2 rounded-full " + color[s]} />}
              {s}
            </span>
            <span className="text-base sm:text-2xl font-bold tabular-nums">
              {s === "Active" ? active.length : data.rows.filter((r) => r.location === s).length}
            </span>
          </button>
        ))}
      </div>
      <section className="rounded-xl border border-base-300 bg-base-100">
        <div className="p-4 space-y-3">
          <div className="grid grid-cols-2 gap-2 sm:hidden">
            <select
              className="select select-sm w-full"
              aria-label="View"
              value={queue}
              onChange={(e) => {
                view(e.target.value as keyof typeof queues);
                select("");
              }}
            >
              {(Object.keys(queues) as (keyof typeof queues)[]).map((k) => (
                <option key={k} value={k}>
                  {k} · {rows.filter(queues[k]).length}
                </option>
              ))}
            </select>
            <select
              className="select select-sm w-full"
              aria-label="Storage age"
              value={band}
              onChange={(e) => age(e.target.value)}
            >
              <option value="">All ages</option>
              {ageBands.map((b) => (
                <option key={b} value={b}>
                  {b} · {rows.filter((r) => queues[queue](r) && r.band === b).length}
                </option>
              ))}
            </select>
          </div>
          <div className="hidden sm:flex items-center gap-2 flex-wrap">
            {(Object.keys(queues) as (keyof typeof queues)[]).map((k) => (
              <button
                className={"btn btn-sm " + (k === queue ? "btn-primary" : "btn-ghost")}
                key={k}
                aria-pressed={k === queue}
                onClick={() => {
                  view(k);
                  select("");
                }}
              >
                {k} · {rows.filter(queues[k]).length}
              </button>
            ))}
            <button
              className={"btn btn-sm sm:ml-auto " + (place === "Delivered" ? "btn-primary" : "btn-outline")}
              onClick={() => {
                reset();
                if (place !== "Delivered") filter("Delivered");
              }}
            >
              Archive · {data.rows.length - active.length}
            </button>
          </div>
          <p
            className={queue === "To route" || place === "Delivered" ? "text-sm" : "hidden sm:block text-sm"}
          >
            {place === "Delivered"
              ? "Confirmed STH completions with no later evidence of a unit in the warehouse."
              : place === "Awaiting receipt"
                ? "Expected shipments stay off the routing list until arrival is confirmed."
                : "To route shows confirmed arrivals without a current route or hold. Check past dates before routing."}
          </p>
          {!!due && place !== "Delivered" && queue !== "Review due" && (
            <button
              className="link font-semibold text-sm"
              onClick={() => {
                reset();
                view("Review due");
              }}
            >
              {due} exception reviews due across the warehouse →
            </button>
          )}
          <div className="hidden sm:flex items-center flex-wrap gap-2">
            <span className="text-xs font-semibold uppercase tracking-wide mr-1">Age</span>
            {ageBands.map((b, i) => (
              <button
                key={b}
                className={"btn btn-sm " + (band === b ? "btn-neutral" : "btn-outline border-base-300")}
                aria-pressed={band === b}
                onClick={() => age(b === band ? "" : b)}
              >
                <span
                  className={
                    "rounded-full size-2 " +
                    ["bg-success", "bg-info", "bg-warning", "bg-error", "bg-base-content/40"][i]
                  }
                />
                {b} · {rows.filter((r) => queues[queue](r) && r.band === b).length}
              </button>
            ))}
          </div>
          <div className="flex gap-2 items-center flex-wrap">
            <input
              type="search"
              aria-label="Search units"
              className="input input-sm w-full sm:max-w-md"
              placeholder="Search LPN, order, SKU, item or route"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            <button
              className="btn btn-ghost btn-sm sm:hidden"
              onClick={() => {
                reset();
                if (place !== "Delivered") filter("Delivered");
              }}
            >
              {place === "Delivered" ? "Back to active" : "Archive · " + (data.rows.length - active.length)}
            </button>
            <span className="text-sm ml-auto">
              {list.length} {list.length === 1 ? "unit" : "units"}
            </span>
            <button className="btn btn-sm btn-ghost" onClick={reset}>
              Reset
            </button>
          </div>
          {message && (
            <p role="status" className="text-sm text-success">
              {message}
            </p>
          )}
        </div>
        {error && (
          <p role="alert" className="alert alert-error sticky top-2 z-10">
            {error}
          </p>
        )}
        <div className="hidden lg:grid grid-cols-[1.3fr_2fr_1.2fr_1.3fr_1fr_auto] bg-base-200/80 gap-4 px-4 py-2 text-xs font-semibold uppercase tracking-wide">
          <span>Order / LPN</span>
          <span>Item</span>
          <span>Received</span>
          <span>Location</span>
          <span>Delivery</span>
          <span>Details</span>
        </div>
        <div className="divide-y divide-base-300">
          {list.slice(0, limit).map((r) => (
            <article key={r.identity} className="[overflow-wrap:anywhere]">
              <button
                className="w-full text-left p-4 grid gap-3 grid-cols-2 lg:gap-4 lg:grid-cols-[1.3fr_2fr_1.2fr_1.3fr_1fr_auto] cursor-pointer hover:bg-base-200/50 items-start text-sm"
                aria-expanded={selected === r.identity}
                onClick={() => select(selected === r.identity ? "" : r.identity)}
              >
                <span>
                  <b>{r.orderNumber || "No order"}</b>
                  <span className="block font-mono text-xs">{r.lpn}</span>
                  {r.seen && <span className="block text-xs opacity-75 mt-1">Count · {time(r.seen)}</span>}
                </span>
                <span className="col-span-2 lg:col-span-1 row-start-2 lg:row-auto">
                  <b>{r.sku}</b>
                  <span className="block text-xs">{r.description}</span>
                  {r.warning && <span className="block font-semibold mt-1">⚠ {r.warning}</span>}
                  {r.followUp && (
                    <span className="block font-semibold text-primary mt-1">
                      {reasons[r.events[0].reason]} ·{" "}
                      {r.followUp === "Due" ? "Review due" : "Review " + day(r.events[0].reviewDay)}
                    </span>
                  )}
                </span>
                <span>
                  <span className={"badge badge-sm " + dateTone(r)}>
                    {r.age === null
                      ? r.location === "Awaiting receipt"
                        ? "Inbound"
                        : "Age unknown"
                      : r.age === 1
                        ? "1 day"
                        : r.age + " days"}
                  </span>
                  <span className="block text-xs mt-1">
                    {r.incoming
                      ? "ETA " + day(r.eta)
                      : r.receipt
                        ? "Received " + day(r.receipt)
                        : "No receipt date"}
                  </span>
                </span>
                <span>
                  <b>{r.location}</b>
                  <span className="block text-xs">
                    {r.assigned ? [r.route, r.lane].filter(Boolean).join(" · ") : r.ready ? "To route" : ""}
                  </span>
                </span>
                <span>
                  <span className="lg:hidden">Delivery · </span>
                  {day(r.date)}
                  <span className="block text-xs">{r.status}</span>
                </span>
                <span className="text-primary font-semibold">
                  {selected === r.identity ? "Close" : "Details"}
                </span>
              </button>
              {selected === r.identity && (
                <Details
                  key={r.version}
                  row={r}
                  manager={manager}
                  busy={busy}
                  today={data.today}
                  save={update}
                />
              )}
            </article>
          ))}
          {!list.length && <p className="p-8 text-center">No units in this view.</p>}
          {list.length > limit && (
            <button className="btn btn-ghost w-full" onClick={() => expand(limit + 80)}>
              Show more units
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
