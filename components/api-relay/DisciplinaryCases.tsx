"use client";
import Link from "next/link";
import { useState, useEffect, useRef } from "react";
import { readSafety } from "@/lib/warning-reader";
import { safetyRows, type SafetyRow } from "@/lib/safety-report";
import {
  areas,
  levels,
  departments,
  site,
  formPath,
  formsOrigin,
  attendanceReview,
  history,
  incidentInfo,
  incidentKey,
  newDraft,
  type Board,
  type Employee,
  type Review,
  type Incident,
  type Draft,
} from "@/lib/disciplinary";

const endpoint = "/api/admin/disciplinary-cases";
async function request(body?: object) {
  const response = await fetch(endpoint, {
    cache: "no-store",
    ...(body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  const data = await response.json();
  if (!response.ok)
    throw Error(data.error || "Check your administrator session.");
  return data;
}
function message(e: unknown) {
  return e instanceof Error ? e.message : "Check your session and reload.";
}
function localDay() {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/Chicago",
  }).format(new Date());
}
type Item = {
  e: Employee;
  incident?: Incident;
  c?: Review;
  group: string;
  label: string;
};
function worklist(board: Board) {
  const items: Item[] = [];
  for (const e of board.employees) {
    const a = attendanceReview(e),
      saved = board.cases.filter((c) => c.incident.code === e.code);
    const pending = a.later.find(
      (p) =>
        !saved.some(
          (c) => c.incident.source === "Attendance" && c.incident.key === p.key,
        ),
    );
    // Show one attendance review per employee, not a new case for every point.
    const last = saved.find(
      (c) =>
        c.incident.source === "Attendance" &&
        c.incident.key === a.later[0]?.key,
    );
    if (!last)
      items.push({
        e,
        incident: pending
          ? { source: "Attendance", code: e.code, key: pending.key }
          : undefined,
        group: a.group,
        label: `Attendance · ${a.total ?? "—"} pts · ${pending?.date ?? "Check history"}`,
      });
    for (const c of saved) {
      const i = c.incident,
        info = incidentInfo(e, i);
      items.push({
        e,
        incident: i,
        c,
        group: c.state,
        label:
          i.source === "Safety"
            ? `${i.behavior} · ${i.date} · ${i.status}`
            : `Attendance · ${info?.date ?? "Recheck points"}`,
      });
    }
  }
  return items;
}
function safetyIncident(r: SafetyRow) {
  return {
    source: "Safety",
    code: r.code,
    date: r.date,
    time: r.time,
    vehicle: r.vehicle.trim(),
    behavior: r.behavior.trim(),
    status: r.status,
  } as Incident;
}
function SafetyImport({
  board,
  done,
}: {
  board: Board;
  done: (s: string) => void;
}) {
  const [rows, set] = useState<SafetyRow[]>([]),
    [busy, wait] = useState(false),
    [notice, say] = useState("");
  const existing = new Set(board.cases.map((c) => incidentKey(c.incident)));
  const batch = new Set<string>();
  const choices = rows.map((r, i) => {
    const key = incidentKey(safetyIncident(r)),
      duplicate = batch.has(key) || existing.has(key);
    batch.add(key);
    return {
      r,
      i,
      duplicate,
      ok:
        board.employees.some((e) => e.code === r.code) &&
        r.date &&
        r.time &&
        r.vehicle.trim() &&
        r.behavior.trim() &&
        !duplicate,
    };
  });
  const valid = choices.filter((c) => c.ok);
  function change(i: number, patch: Partial<SafetyRow>) {
    set(rows.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  }
  return (
    <div className="bg-base-100 rounded-box p-4 space-y-3">
      <h2 className="font-semibold text-lg">Review safety alerts</h2>
      <p>
        Choose a Samsara Safety Events by Driver PDF. It stays in your browser.
        Match missing employee codes manually. Times are Eastern. Remove any
        rows you don’t want to keep.
      </p>
      <fieldset disabled={busy} className="space-y-3">
        <div className="flex flex-wrap gap-2">
          <label className="btn btn-outline">
            Read PDF
            <input
              hidden
              type="file"
              accept="application/pdf"
              disabled={rows.length > 0}
              onChange={async (ev) => {
                const file = ev.target.files?.[0];
                ev.target.value = "";
                if (!file) return;
                wait(true);
                try {
                  const data = safetyRows(await readSafety(file));
                  set(data);
                  say(
                    `${data.length} rows read. Check names, times and potential duplicates.`,
                  );
                } catch (e) {
                  say(message(e));
                } finally {
                  wait(false);
                }
              }}
            />
          </label>
          <button
            className="btn"
            onClick={() =>
              set([
                ...rows,
                {
                  driver: "Manual",
                  date: "",
                  time: "",
                  vehicle: "",
                  behavior: "",
                  status: "Manual",
                  code: "",
                },
              ])
            }
          >
            Add manually
          </button>
          <button
            className="btn btn-ghost"
            onClick={() => {
              set([]);
              say("");
            }}
          >
            Clear preview
          </button>
        </div>
        <p role="status">{notice}</p>
        {choices.map(({ r, i, duplicate, ok }) => (
          <div
            key={i}
            className="border-t border-base-300 py-2 flex flex-wrap items-center gap-2"
          >
            <div className="w-56">
              <b>{r.driver}</b> · {r.status}
            </div>
            <select
              className="select select-sm"
              aria-label="Employee"
              value={r.code}
              onChange={(e) => change(i, { code: e.target.value })}
            >
              <option value="">Match employee…</option>
              {board.employees.map((e) => (
                <option key={e.code} value={e.code}>
                  {e.code} · {e.name}
                </option>
              ))}
            </select>
            {r.status === "Manual" ? (
              (["date", "time", "vehicle", "behavior"] as const).map((k) => (
                <input
                  key={k}
                  className="input input-sm w-40"
                  aria-label={k}
                  placeholder={k}
                  type={k === "date" || k === "time" ? k : "text"}
                  value={r[k]}
                  onChange={(e) => change(i, { [k]: e.target.value })}
                />
              ))
            ) : (
              <span>
                {r.date} · {r.time} ET · {r.vehicle} · {r.behavior}
              </span>
            )}
            {!ok && (
              <b className="text-warning">
                {duplicate ? "Duplicate · skipped" : "Match or remove"}
              </b>
            )}
            <button
              className="btn btn-sm ml-auto"
              onClick={() => set(rows.filter((_, n) => n !== i))}
            >
              Remove
            </button>
          </div>
        ))}
        {rows.length > 0 && (
          <button
            className="btn btn-primary"
            disabled={
              !valid.length || choices.some((c) => !c.ok && !c.duplicate)
            }
            onClick={async () => {
              wait(true);
              try {
                const { count } = await request({
                  op: "import",
                  rows: valid.map((c) => safetyIncident(c.r)),
                });
                done(
                  `${count} new safety drafts saved. Existing cases preserved.`,
                );
              } catch (e) {
                say(message(e));
              } finally {
                wait(false);
              }
            }}
          >
            Save {valid.length} reviewed alerts as drafts
          </button>
        )}
      </fieldset>
    </div>
  );
}

function Editor({
  item,
  board,
  save,
  busy,
  relay,
  send,
}: {
  item: Item;
  board: Board;
  save: (b: object) => void;
  busy: boolean;
  relay: boolean;
  send: (c: Review) => void;
}) {
  const { e } = item,
    a = attendanceReview(e);
  const [event, setEvent] = useState(item.incident);
  const c = event
    ? board.cases.find((x) => incidentKey(x.incident) === incidentKey(event))
    : undefined;
  const safety = event?.source === "Safety";
  const past = history(e, safety ? "Safety" : "Attendance");
  const changed = !!c && c.evidenceVersion !== e.version;
  const info = event && incidentInfo(e, event);
  const [edit, setEdit] = useState<Draft | null>(null);
  const draft =
    edit ??
    (c?.draft?.details !== undefined
      ? { ...c.draft, verified: !changed && c.draft.verified }
      : event
        ? newDraft(e, event)
        : undefined);
  const locked = c?.state === "Handled" || c?.state === "Dismissed";
  function write(state: Review["state"]) {
    if (!draft || !event) return;
    save({
      op: "save",
      incident: event,
      state,
      draft,
      revision: c?.revision ?? 0,
      version: e.version,
    });
  }
  function patch(fields: Partial<Draft>) {
    if (draft) setEdit({ ...draft, verified: false, ...fields });
  }
  return (
    <section className="bg-base-100 rounded-box p-5 space-y-4 min-w-0">
      <div>
        <div className="text-primary font-semibold">
          {safety ? "Safety" : "Attendance"} · {e.code} {c && " · " + c.state}
        </div>
        <h2 className="font-bold text-xl">{e.name}</h2>
        {c && (
          <p className="text-xs">
            Last saved {new Date(c.updatedAt).toLocaleString()} · Revision{" "}
            {c.revision}
          </p>
        )}
      </div>
      {changed && (
        <div className="alert alert-warning">
          Paycom changed since this draft. Check dates and amounts and verify
          again. Saved wording is unchanged.
        </div>
      )}
      {safety ? (
        <div className="bg-base-200 rounded-box p-3">
          <b>{event.behavior}</b> · {event.status}
          <p>
            {event.date} · {event.time} ET · Vehicle {event.vehicle}
          </p>
          <p>
            Verify video, driver and follow-up. Start with coaching only for an
            outstanding verified event. Check whether prior paperwork covers
            this behavior.
          </p>
        </div>
      ) : (
        <>
          <div className="bg-base-200 rounded-box p-3">
            <b>{a.total ?? "Unknown"} annual points</b>{" "}
            {a.previous &&
              `· ${a.since} since ${a.previous.formDate ?? "undated form"}`}
            <p>Review group · {a.group}</p>
            <p className="text-sm">
              {e.points
                ? `Paycom through ${e.points.throughDate}`
                : "No saved points"}{" "}
              {e.points &&
                e.points.throughDate !== localDay() &&
                " · Check for a newer report"}
            </p>
            {a.flags.map((f) => (
              <p key={f} className="text-sm">
                {f}
              </p>
            ))}
          </div>
          <details>
            <summary className="cursor-pointer">
              Point details · {a.all.length} entries
            </summary>
            <p className="text-sm">
              0.5–3.5 coaching · 4–6.5 warning · 7–9.5 final · 10+ HR review.
              Start at coaching and advance at most one step for new points.
              Check excused time, prior notice and corrections.
            </p>
            <div className="max-h-60 overflow-auto">
              {a.all.map((row) => (
                <div className="border-b border-base-300 py-1" key={row.key}>
                  {row.date} · {row.kind} ·{" "}
                  {row.value === null ? "Unknown" : row.value / 100}
                  {row.overridden && " · Overridden"}
                </div>
              ))}
            </div>
          </details>
        </>
      )}
      <details open={past.length > 0}>
        <summary className="cursor-pointer">
          Previous {safety ? "safety and tobacco" : "attendance"} forms ·{" "}
          {past.length}
        </summary>
        {past.map((w, i) => (
          <p key={i} className="text-sm">
            {w.formDate ?? "Undated"} · {w.disciplineType ?? "Unknown"} ·
            Incident {w.instanceDate ?? "unknown"} · {w.area}
          </p>
        ))}
      </details>
      {!safety && !!a.later.length && (
        <label className="block">
          Incident after last form
          <select
            className="select w-full"
            value={event?.key ?? ""}
            onChange={(ev) => {
              if (edit && !confirm("Discard unsaved edits?")) return;
              setEvent({
                source: "Attendance",
                code: e.code,
                key: ev.target.value,
              });
              setEdit(null);
            }}
          >
            {!info && (
              <option value={event?.key ?? ""}>
                Previously selected entry no longer eligible
              </option>
            )}
            {a.later.map((row) => (
              <option key={row.key} value={row.key}>
                {row.date} · {row.kind} · +{(row.value ?? 0) / 100}
              </option>
            ))}
          </select>
        </label>
      )}
      {!info && (
        <p>
          There is no eligible new incident. Check the source history before
          proceeding.
        </p>
      )}
      {draft && event && (
        <>
          <fieldset disabled={busy || locked || relay} className="space-y-3">
            <h3 className="font-bold">Form 195 · {site}</h3>
            {(["department", "area", "level"] as const).map((k, i) => (
              <label className="block" key={k}>
                {["EE Department", "Area", "Discipline / Document Type"][i]}
                <select
                  className="select w-full"
                  value={draft[k]}
                  onChange={(ev) => patch({ [k]: ev.target.value })}
                >
                  <option value="">Choose…</option>
                  {(k === "department"
                    ? departments
                    : k === "level"
                      ? levels
                      : safety
                        ? areas.slice(1)
                        : areas.slice(0, 1)
                  ).map((o) => (
                    <option key={o}>{o}</option>
                  ))}
                </select>
              </label>
            ))}
            {(["details", "action"] as const).map((k) => (
              <label key={k} className="block">
                {k === "details"
                  ? "Details"
                  : "List coaching, PIP or disciplinary action"}
                <textarea
                  maxLength={2000}
                  className="textarea w-full"
                  rows={3}
                  value={draft[k]}
                  onChange={(ev) => patch({ [k]: ev.target.value })}
                />
              </label>
            ))}
            {!relay && !locked && (
              <>
                <button
                  className="btn btn-sm"
                  onClick={() => patch(newDraft(e, event))}
                >
                  Reset wording and fields
                </button>
                <label className="flex gap-2 items-start">
                  <input
                    type="checkbox"
                    className="checkbox"
                    checked={draft.verified}
                    onChange={(ev) => patch({ verified: ev.target.checked })}
                  />
                  I verified the employee, incident, prior actions, department,
                  site, form eligibility and selected level.
                </label>
                <div className="flex flex-wrap gap-2">
                  <button className="btn" onClick={() => write("Draft")}>
                    Save draft
                  </button>
                  <button
                    className="btn btn-primary"
                    disabled={
                      !info ||
                      !draft.verified ||
                      !draft.level ||
                      !draft.area ||
                      !draft.department ||
                      !draft.details.trim() ||
                      !draft.action.trim()
                    }
                    onClick={() => write("Ready")}
                  >
                    Mark ready for Form 195
                  </button>
                </div>
              </>
            )}
          </fieldset>
          {!relay && (
            <div className="flex gap-2 flex-wrap">
              {locked ? (
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => write("Draft")}
                >
                  Reopen draft
                </button>
              ) : (
                <>
                  <button
                    className="btn btn-outline"
                    disabled={busy}
                    onClick={() => {
                      if (
                        confirm(
                          "Mark as handled outside this worksheet? This does not submit a form.",
                        )
                      )
                        write("Handled");
                    }}
                  >
                    Mark handled
                  </button>
                  <button
                    className="btn btn-ghost"
                    disabled={busy}
                    onClick={() => {
                      if (confirm("Close this review with no action?"))
                        write("Dismissed");
                    }}
                  >
                    No action
                  </button>
                </>
              )}
            </div>
          )}
          {c?.state === "Ready" &&
            !changed &&
            !edit &&
            info &&
            (relay ? (
              <button
                disabled={busy}
                className="btn btn-primary"
                onClick={() => send(c)}
              >
                Fill this draft in Form 195
              </button>
            ) : (
              <p>
                <a
                  href={formsOrigin + formPath}
                  target="_blank"
                  rel="noreferrer"
                  className="link link-primary"
                >
                  Open Form 195 ↗
                </a>{" "}
                and run Connect Temco. Choose this case there.
              </p>
            ))}
          <p className="text-sm text-base-content/70">
            Check the completed fields and enter form date and management
            contacts. The employee provides their commitment. Signatures and
            submission stay manual. Mark handled only after follow-up.
          </p>
        </>
      )}
    </section>
  );
}

export default function DisciplinaryCases() {
  const [board, setBoard] = useState<Board>({ employees: [], cases: [] });
  const [notice, say] = useState("Loading saved records…"),
    [busy, wait] = useState(false),
    [nonce, setNonce] = useState(""),
    [importing, showImport] = useState(false);
  const [selected, select] = useState(""),
    [filter, group] = useState(""),
    [query, search] = useState("");
  const timer = useRef<number | undefined>(undefined);
  async function reload(msg: string) {
    try {
      setBoard(await request());
      say(msg);
    } catch (e) {
      say(message(e));
      setBoard({ employees: [], cases: [] });
    }
  }
  useEffect(() => {
    const token = location.hash.match(/^#form195=([a-f0-9-]{36})$/)?.[1];
    let active = true;
    function receive(e: MessageEvent) {
      if (
        !token ||
        e.origin !== formsOrigin ||
        e.source !== window.opener ||
        e.data?.nonce !== token ||
        e.data.type !== "temco-daf-result"
      )
        return;
      clearTimeout(timer.current);
      wait(false);
      say(
        e.data.ok
          ? "Draft filled. Review it on the Forms tab. Nothing submitted."
          : "Check the Forms tab for the error. Reconnect before retrying.",
      );
      setBoard({ employees: [], cases: [] });
    }
    window.addEventListener("message", receive);
    void request()
      .then((data: Board) => {
        if (!active) return;
        if (token) setNonce(token);
        setBoard(data);
        say("");
      })
      .catch((error) => {
        if (active) say(message(error));
      });
    return () => {
      active = false;
      clearTimeout(timer.current);
      window.removeEventListener("message", receive);
    };
  }, []);
  const relay = !!nonce;
  async function save(body: object) {
    wait(true);
    try {
      await request(body);
      select("");
      await reload("Case saved. No form submitted.");
    } catch (e) {
      say(message(e));
    } finally {
      wait(false);
    }
  }
  async function send(c: Review) {
    if (!window.opener || window.opener.closed) {
      say("Reconnect from Form 195.");
      return;
    }
    wait(true);
    try {
      const fields = await request({
        op: "fill",
        id: c.id,
        revision: c.revision,
      });
      window.opener.postMessage(
        { type: "temco-daf-fill", nonce, fields },
        formsOrigin,
      );
      say("Waiting for Form 195…");
      timer.current = window.setTimeout(() => {
        say("No confirmation. Check the form before reconnecting.");
        setBoard({ employees: [], cases: [] });
        wait(false);
      }, 18000);
    } catch (e) {
      say(message(e));
      wait(false);
    }
  }
  const items = worklist(board).filter(
    (x) =>
      !relay ||
      (x.c?.state === "Ready" &&
        x.c.evidenceVersion === x.e.version &&
        incidentInfo(x.e, x.c.incident)),
  );
  const filtered = items.filter(
    (x) =>
      (!filter || x.group === filter) &&
      [x.e.code, x.e.name, x.label]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const key = (x: Item) => x.c?.id ?? x.e.code;
  const item = filtered.find((x) => key(x) === selected) ?? filtered[0];
  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center flex-wrap gap-2">
        <div>
          <span className="text-primary font-semibold">
            Administrator · Confidential
          </span>
          <h1 className="text-3xl font-bold">
            {relay ? "Choose a reviewed case" : "Disciplinary cases"}
          </h1>
        </div>
        {!relay && (
          <div className="flex gap-2 flex-wrap">
            <Link href="/admin/employee-warnings" className="btn">
              Employee Warnings
            </Link>
            <button
              className="btn btn-primary"
              onClick={() => showImport(!importing)}
            >
              {importing ? "Back to cases" : "Add safety alerts"}
            </button>
          </div>
        )}
      </div>
      {notice && (
        <div className="alert sticky top-2 z-10" role="status">
          {notice}
        </div>
      )}
      {importing && !relay ? (
        <SafetyImport
          board={board}
          done={(msg) => {
            showImport(false);
            select("");
            search("");
            group("Draft");
            void reload(msg);
          }}
        />
      ) : (
        <>
          <p>
            {relay
              ? "Only this selected draft will be sent. Review all fields before signing."
              : "Select a record to review. Attendance groups follow the saved point history. Verify the facts and choose the level yourself. Save edits before changing records."}
          </p>
          <div className="grid md:grid-cols-[minmax(260px,35%)_1fr] items-start gap-4">
            <aside className="bg-base-100 rounded-box p-3 space-y-2 md:sticky md:top-2">
              <input
                type="search"
                className="input w-full"
                placeholder="Find employee, code or alert"
                aria-label="Find case"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
              {!relay && (
                <select
                  className="select w-full"
                  aria-label="Review group"
                  value={filter}
                  onChange={(e) => group(e.target.value)}
                >
                  <option value="">All reviews ({items.length})</option>
                  {[
                    ...new Set([
                      ...items.map((x) => x.group),
                      ...(filter ? [filter] : []),
                    ]),
                  ]
                    .sort()
                    .map((g) => (
                      <option key={g} value={g}>
                        {g} ({items.filter((x) => x.group === g).length})
                      </option>
                    ))}
                </select>
              )}
              <div className="max-h-56 md:max-h-[65vh] overflow-auto">
                {filtered.map((x) => (
                  <button
                    key={key(x)}
                    aria-current={x === item}
                    className={`block w-full text-left p-3 rounded-lg ${x === item ? "bg-primary text-primary-content" : "hover:bg-base-200"}`}
                    onClick={() => select(key(x))}
                  >
                    <b className="text-sm">{x.e.name}</b>
                    <div className="text-xs">{x.label}</div>
                    <div className="text-xs font-semibold mt-1">{x.group}</div>
                  </button>
                ))}
              </div>
            </aside>
            {item ? (
              <Editor
                key={key(item) + (item.c?.revision ?? 0)}
                item={item}
                board={board}
                relay={relay}
                busy={busy}
                save={save}
                send={send}
              />
            ) : (
              <p>
                {relay
                  ? "No matching ready drafts. Mark a case ready in TemcoTools, then reconnect."
                  : "No matching records. Check the filters or import Paycom records in Employee Warnings."}
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
