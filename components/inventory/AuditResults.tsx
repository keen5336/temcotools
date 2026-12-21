"use client";
import AuditSteps from "./AuditSteps";
import { useState } from "react";
import type { ReviewReport, ResultRow, ReviewInput } from "@/lib/property-reviews";

const time = (s: string) =>
  s
    ? new Date(s).toLocaleString("en-US", {
        timeZone: "America/Chicago",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "—";
const labels = {
  no_action: "No action today",
  undo_no_action: "Returned to worklist",
  note: "Added note",
  mars: "Requested MARS",
  moved: "Confirmed move to MARS",
  undo: "Released MARS decision",
  snooze: "Scheduled review",
  resolve: "Resolved",
  reopen: "Reopened",
};
const tabs = [
  "Worklist",
  "Answered",
  "Critical missing",
  "Warehouse",
  "Router",
  "MARS",
  "Verify departure",
  "Staged",
  "Awaiting receipt",
  "Snoozed",
  "Resolved",
  "Scanned",
  "All",
] as const;
type Tab = (typeof tabs)[number];
function include(row: ResultRow, tab: Tab) {
  switch (tab) {
    case "All":
      return true;
    case "Critical missing":
      return rCritical(row);
    case "Scanned":
      return !!row.observed;
    case "Staged":
    case "Awaiting receipt":
    case "Verify departure":
      return row.category === tab;
    case "MARS":
      return !!row.marsRequest || row.manual || row.automatic || row.moved;
    case "Warehouse":
    case "Router":
      return row.issues.some((i) => i.owner === tab && i.state === "Open");
    case "Worklist":
      return row.needsAnswer;
    case "Answered":
      return row.issues.length > 0 && !row.needsAnswer;
    default:
      return row.issues.some((i) => i.state === tab);
  }
}
const rCritical = (r: ResultRow) => r.issues.some((i) => i.topic === "critical" && i.state === "Open");
const priority = (r: ResultRow) =>
  rCritical(r)
    ? -1
    : r.category === "Locate"
      ? 0
      : r.automatic || r.manual
        ? 1
        : r.category === "Unknown" || r.category === "Manifest"
          ? 2
          : include(r, "Warehouse")
            ? 3
            : include(r, "Router")
              ? 4
              : 5;
type Command = { choice: ReviewInput["choice"]; topic: string; hours?: number };
function Editor({
  r,
  manager,
  editable,
  open,
  busy,
  submit,
}: {
  r: ResultRow;
  manager: boolean;
  editable: boolean;
  open: boolean;
  busy: boolean;
  submit: (c: Command, note: string) => void;
}) {
  const [note, setNote] = useState("");
  const [command, choose] = useState<Command>({ choice: "note", topic: "unit" });
  const button = (title: string, choice: Command["choice"], topic: string, hours?: number) => {
    const on = choice === command.choice && topic === command.topic && hours === command.hours;
    return (
      <button
        type="button"
        disabled={busy}
        aria-pressed={on}
        className={"btn btn-sm " + (on ? "btn-primary" : "btn-outline")}
        onClick={() => choose({ choice, topic, hours })}
      >
        {title}
      </button>
    );
  };
  return (
    <section className="grid md:grid-cols-2 gap-5 rounded-xl bg-base-200 p-4 text-sm whitespace-normal">
      <div className="space-y-2">
        <h3 className="font-bold">Unit history</h3>
        <p className="break-all">{[r.lpn, r.trackingNumber, r.serialNumber].filter(Boolean).join(" · ")}</p>
        <p>
          Received {r.receivedDate || "unknown"} · Last seen before audit {time(r.previous)} CT
        </p>
        {!!r.reads && (
          <p>
            {r.reads} reads · {time(r.observed)} CT
          </p>
        )}
        {r.note && <p>Walk note · {r.note}</p>}
        {!r.history.length && <p>No decisions recorded yet.</p>}
        {r.history.map((h) => (
          <div key={h.id} className="border-l-2 border-primary pl-3 break-words">
            <b>
              {labels[h.action as keyof typeof labels]} · {h.topic}
            </b>
            <div>
              {h.actorName} · {time(h.at)} CT {h.until && " · Review " + time(h.until) + " CT"}
            </div>
            <p>{h.note}</p>
          </div>
        ))}
      </div>
      {editable && (
        <div className="space-y-3">
          {button("Add note", "note", "unit")}
          {command.choice === "note" && <p className="text-xs">A note adds context and leaves the checklist unchanged.</p>}
          {manager && !open &&
            r.issues
              .filter((i) => i.topic !== "mars")
              .map((i) => (
                <div key={i.topic}>
                  <b>{i.reason}</b>
                  <div className="flex gap-1 flex-wrap mt-1">
                    {i.state !== "Open" ? (
                      button("Reopen", "reopen", i.topic)
                    ) : (
                      <>
                        {i.topic !== "critical" && (
                          <>
                            {button("24 hours", "snooze", i.topic, 24)}
                            {button("48 hours", "snooze", i.topic, 48)}
                          </>
                        )}
                        {i.topic === "age"
                          ? [7, 14, 30].map((d) => (
                              <span key={d}>{button("Keep " + d + " days", "snooze", i.topic, d * 24)}</span>
                            ))
                          : button("Resolve", "resolve", i.topic)}
                      </>
                    )}
                  </div>
                </div>
              ))}
          {r.eligible && (
            <div className="flex gap-2 flex-wrap">
              {manager &&
                !r.manual &&
                !r.automatic &&
                !r.moved &&
                button("Send to MARS on scan", "mars", "mars")}
              {manager &&
                (r.manual || r.moved) &&
                button(r.automatic ? "Reopen move" : "Release MARS decision", "undo", "mars")}
              {!!r.observed &&
                (r.manual || r.automatic) &&
                !r.moved &&
                button("Confirm physically moved", "moved", "mars")}
            </div>
          )}
          {command.choice === "mars" && (
            <p>
              Next audit scan will request a MARS label for {r.lpn}. This replaces staging instructions for
              this unit.
            </p>
          )}
          {command.choice === "moved" && (
            <p>Confirm {r.lpn} is physically in MARS. External MARS submission remains separate.</p>
          )}
          {command.choice === "undo" && r.automatic && <p>The DMP cancellation still requires MARS.</p>}
          <textarea
            className="textarea w-full"
            aria-label="Decision note"
            maxLength={1000}
            placeholder={command.choice === "moved" ? "Optional move note" : "Add a reason or follow-up note"}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <button
            className="btn btn-primary"
            disabled={busy || (!note.trim() && command.choice !== "moved")}
            onClick={() => submit(command, note)}
          >
            Save{" "}
            {command.choice === "snooze"
              ? command.hours + "h follow-up"
              : command.choice === "moved"
                ? "physical move"
                : command.choice === "mars"
                  ? "MARS request"
                  : command.choice}
          </button>
        </div>
      )}
    </section>
  );
}
export default function AuditResults({ initial, manager }: { initial: ReviewReport; manager: boolean }) {
  const [data, setData] = useState(initial),
    [tab, setTab] = useState<Tab>("Worklist"),
    [query, search] = useState(""),
    [selected, select] = useState(""),
    [busy, wait] = useState(false),
    [message, tell] = useState(""),
    [error, warn] = useState("");
  const { rows, reconciliation } = data;
  const scanned = rows.filter((r) => r.observed);
  const appliances = scanned.filter((r) => r.kind === "Appliance"),
    sth = scanned.filter((r) => r.kind === "STH");
  const count = (tab: Tab) => rows.filter((r) => include(r, tab)).length;
  const list = rows
    .filter(
      (r) =>
        include(r, tab) &&
        [
          r.lpn,
          r.sku,
          r.orderNumber,
          r.trackingNumber,
          r.serialNumber,
          r.kind,
          r.category,
          r.route,
          r.detail,
          r.date,
          r.note,
          ...r.issues.map((i) => i.reason),
          ...r.history.map((h) => h.note),
        ]
          .join(" ")
          .toUpperCase()
          .includes(query.trim().toUpperCase()),
    )
    .sort(
      (a, b) =>
        priority(a) - priority(b) ||
        (rCritical(a) && rCritical(b) ? a.date.localeCompare(b.date) : 0) ||
        (b.age ?? -1) - (a.age ?? -1) ||
        a.orderNumber.localeCompare(b.orderNumber),
    );
  async function update(change?: ReviewInput) {
    wait(true);
    warn("");
    tell("");
    try {
      const res = await fetch("/api/inventory-audit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(change ? { action: "review", ...change } : { action: "results", id: data.id }),
      });
      const body = await res.json();
      if (!res.ok) throw Error(body.error || "Refresh to check the review.");
      setData(body);
      select("");
      tell(change?.choice === "no_action" ? "Checked off for this audit. Undo from Answered."
        : change?.choice === "undo_no_action" ? "Returned to Worklist."
        : change ? "Decision saved." : "Results refreshed.");
    } catch (e) {
      warn((e as Error).message);
    } finally {
      wait(false);
    }
  }
  return (
    <div id="audit-results" className="space-y-4">
      <style>{`@media print {body:has(#audit-results) :is(nav,header,footer,.no-paper),body:has(#audit-results) > *:not(:has(#audit-results)){display:none!important} body:has(#audit-results) *{color:black!important;background:white!important;box-shadow:none!important} body:has(#audit-results) main{padding:0!important;max-width:none} #audit-results article{break-inside:avoid;grid-template-columns:23% 20% 24% 30%;gap:1%;padding:6px 0;font-size:9pt} #audit-results article *{font-size:9pt;line-height:1.2} #audit-results .stats-grid{grid-template-columns:repeat(4,1fr)} @page{margin:12mm}}`}</style>
      <div className="flex justify-between flex-wrap items-end gap-3">
        <div>
          <a className="link link-primary no-paper" href={"/tools/inventory-audit?id=" + data.id}>
            ← Audit scans
          </a>
          <h1 className="text-2xl font-bold">Audit results · {data.day}</h1>
          <p>
            {data.open ? "Walk in progress" : "Audit complete"} · Dispatch {data.dispatch} · Central time
          </p>
        </div>
        <div className="flex gap-2 no-paper">
          <button className="btn btn-outline" disabled={busy} onClick={() => update()}>
            Refresh
          </button>
          <button className="btn btn-primary" onClick={() => window.print()}>
            Print view
          </button>
        </div>
      </div>
      <AuditSteps stage={data.open ? 1 : 3} />
      {data.zeroScanClose && (
        <div className="rounded-xl bg-warning/15 p-4 break-words">
          <strong>Finished without scans · {data.zeroScanClose.by} · {time(data.zeroScanClose.at)} CT</strong>
          <p className="whitespace-pre-wrap">{data.notes}</p>
          <p className="mt-1 text-sm">No units were verified by this count. Review each finding below.</p>
        </div>
      )}
      {data.open ? <div className="alert alert-warning no-paper">
        <p><b>Scanning is still open.</b> These results are provisional. Finish the count when everyone is done. You can resolve exceptions later.</p>
        <a className="btn btn-primary" href={"/tools/inventory-audit?id=" + data.id + "&finish=1"}>{data.scans ? "Finish scanning" : "Finish or cancel"}</a>
      </div> : data.available && (
        <section className="rounded-xl border border-base-300 bg-base-100 p-4 space-y-2" aria-label="Reconciliation">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-bold">
              {reconciliation.complete ? "✓ Reconciliation complete" : "Reconciliation"}
            </h2>
            <span role="status" className="text-sm tabular-nums font-semibold">
              {reconciliation.total
                ? reconciliation.answered + " of " + reconciliation.total + " answered · " + reconciliation.remaining + " left"
                : "No flagged items"}
            </span>
          </div>
          <progress
            className={"progress block h-2 w-full " + (reconciliation.complete ? "progress-success" : "progress-primary")}
            aria-label="Items answered" value={reconciliation.total ? reconciliation.answered : 1}
            max={reconciliation.total || 1}
          />
          <div className="flex flex-wrap gap-3 items-center justify-between text-sm">
            <p className="max-w-2xl">
              {reconciliation.complete
                ? "Every flagged item has an answer. Open issues and follow-ups stay visible in their own tabs."
                : "Review each item in Worklist. No action today checks off all remaining issues on that item for this audit only. It doesn’t resolve or snooze them."}
            </p>
            <a className="btn btn-sm btn-outline no-paper" href="/tools/inventory-audit">Audit dashboard</a>
          </div>
        </section>
      )}
      {count("Critical missing") > 0 && (
        <div
          role="status"
          className="border-l-4 border-error bg-error/10 p-4 flex gap-3 flex-wrap justify-between items-center"
        >
          <div>
            <h2 className="text-lg font-bold">{count("Critical missing")} critical missing · find first</h2>
            <p className="text-sm">
              Previously scanned with a future date, or received and due in the next two delivery days.
            </p>
          </div>
          <button
            className="btn btn-error no-paper"
            onClick={() => {
              setTab("Critical missing");
              search("");
              select("");
            }}
          >
            View critical units →
          </button>
        </div>
      )}
      <div className="stats-grid grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          [
            "Scanned",
            scanned.length,
            data.scans +
              " reads · " +
              scanned.filter((r) => r.category === "Found").length +
              " outside expected list",
          ],
          [
            "Also locate",
            rows.filter(
              (r) =>
                r.category === "Locate" && r.issues.some((i) => i.topic === "locate" && i.state === "Open"),
            ).length,
            count("Verify departure") + " possible departures to verify",
          ],
          [
            "Appliances",
            appliances.length,
            appliances.filter((r) => r.date > data.day).length +
              " future · " +
              appliances.filter((r) => r.date === data.day).length +
              " today · " +
              appliances.filter((r) => !r.date).length +
              " without date",
          ],
          [
            "Ship to Home",
            sth.length,
            sth.filter((r) => (r.age ?? 0) >= 5).length +
              " at 5+ days · " +
              sth.filter((r) => r.age === null).length +
              " receipt unknown",
          ],
        ].map(([label, n, detail]) => (
          <div key={label} className="bg-base-100 border border-base-300 rounded-xl p-4">
            <b className="text-sm">{label}</b>
            <p className="text-3xl font-bold tabular-nums">{n}</p>
            <p className="text-xs mt-1">{detail}</p>
          </div>
        ))}
      </div>
      <p className="text-xs">
        WMS {time(data.sources.inventory)} · Manifest {time(data.sources.manifest)} · Appliance DMP{" "}
        {time(data.sources.appliances)} · STH {time(data.sources.sth)} · MARS {data.sources.mars ? time(data.sources.mars) : "not synced"} · {data.gaps} manifest lines without
        LPN
      </p>
      {data.notes && !data.zeroScanClose && <p>{data.notes}</p>}
      {!data.available ? (
        <p className="alert alert-warning">
          The original sync snapshot is unavailable. Review the raw scans before drawing conclusions.
        </p>
      ) : !data.editable ? (
        <p className="alert">Earlier audit · You can check off items here. Make changes to inventory instructions on the latest audit.</p>
      ) : (
        data.open && (
          <p className="text-sm">
            Receipts are frozen at audit start. Unseen units are provisional until the walk closes. Refresh
            for new scans and expired follow-ups.
          </p>
        )
      )}
      <div className="no-paper flex flex-wrap gap-1">
        {tabs.map((t) => (
          <button
            key={t}
            aria-pressed={tab === t}
            className={"btn btn-sm " + (tab === t ? "btn-primary" : "btn-ghost")}
            onClick={() => {
              setTab(t);
              select("");
            }}
          >
            {t} · {count(t)}
          </button>
        ))}
      </div>
      <div className="flex gap-2 flex-wrap items-center justify-between">
        <h2 className="text-lg font-bold">
          {tab} · {list.length} {query && "matching “" + query + "”"}
        </h2>
        <input
          className="input no-paper w-full sm:max-w-sm"
          type="search"
          aria-label="Search results"
          placeholder="LPN, order, SKU, issue or note"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      </div>
      {tab === "Answered" && (
        <p className="text-sm">These items have an answer. Undo “No action today” to return an item to Worklist.</p>
      )}
      {tab === "Verify departure" && (
        <p>These units may have gone out. Verify with the route team before treating them as delivered.</p>
      )}
      {tab === "MARS" && (
        <p>A scan requests a label. Confirm the physical move separately. MARS submissions remain manual.</p>
      )}
      {!!message && (
        <p role="status" className="text-success">
          {message}
        </p>
      )}
      {!!error && (
        <p role="alert" className="sticky top-2 alert alert-error z-10">
          {error}
        </p>
      )}
      <div className="bg-base-100 rounded-xl border border-base-300 divide-y divide-base-300">
        {!list.length && <p className="p-6">
          {query ? "No matches in this view." : tab === "Worklist" && reconciliation.complete
            ? "All caught up. See Answered for decisions." : "No items in this view."}
        </p>}
        {list.map((r) => (
          <div key={r.identity}>
            <article
              className={
                (rCritical(r) ? "border-l-4 border-error bg-error/5 " : "") +
                "p-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-[1.2fr_1fr_1.2fr_1.6fr_auto] text-sm items-start"
              }
            >
              <div className="min-w-0 break-words">
                <b className="font-mono">{r.lpn || r.kind}</b>
                <p>
                  {r.orderNumber} {r.sku}
                </p>
                <p className="text-xs">{r.route}</p>
              </div>
              <div>
                <b className={rCritical(r) ? "text-error" : ""}>{r.category}</b>
                <p>
                  {r.kind} {r.observed && " · " + time(r.observed)}
                </p>
                <p>{r.age === null ? (r.lpn ? "Receipt unknown" : "") : r.age + "d · " + r.receivedDate}</p>
              </div>
              <div className="break-words">
                {r.critical && r.previous && <p>Last seen {time(r.previous)}</p>}
                <b>
                  {r.date}
                  {r.projected !== null && " · " + r.projected + "d at delivery"}
                </b>
                <p>{r.detail}</p>
              </div>
              <div className="space-y-1 min-w-0 break-words">
                {r.issues.map((i) => (
                  <div key={i.topic}>
                    <strong
                      className={
                        i.state === "Open" ? (i.owner === "Warehouse" ? "text-error" : "text-primary") : ""
                      }
                    >
                      {i.state === "Open" ? i.owner : i.state}
                    </strong>{" "}
                    · {i.reason} {i.until && "until " + time(i.until)}
                  </div>
                ))}
                {!!r.issues.length && !r.needsAnswer && (
                  <p className="font-semibold text-success">✓ {r.noAction ? "No action today" : "Answered"}</p>
                )}
                {r.history[0] && (
                  <p className="text-xs">
                    {r.history[0].actorName} ·{" "}
                    {r.history[0].note || labels[r.history[0].action as keyof typeof labels]}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap gap-2 lg:flex-col no-paper">
                <button
                  disabled={busy}
                  className="btn btn-sm btn-outline"
                  aria-expanded={selected === r.identity}
                  onClick={() => select(selected === r.identity ? "" : r.identity)}
                >
                  {selected === r.identity ? "Close" : data.editable ? "Review" : "History"}
                </button>
                {manager && data.available && !data.open && (r.needsAnswer || r.noAction) && (
                  <button
                    className="btn btn-sm btn-soft"
                    disabled={busy}
                    onClick={() => update({
                      id: data.id, identity: r.identity, version: r.version, topic: "unit", note: "",
                      choice: r.noAction ? "undo_no_action" : "no_action",
                    })}
                  >
                    {r.noAction ? "Undo no action" : "No action today"}
                  </button>
                )}
              </div>
            </article>
            {selected === r.identity && (
              <div className="no-paper px-3 pb-3">
                <Editor
                  key={r.version}
                  r={r}
                  manager={manager}
                  editable={data.editable}
                  open={data.open}
                  busy={busy}
                  submit={(cmd, note) =>
                    update({ id: data.id, identity: r.identity, version: r.version, note, ...cmd })
                  }
                />
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
