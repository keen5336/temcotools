"use client";
import CaseHeader from "./CaseHeader";
import { useState, useEffect, useRef } from "react";
import { readSafety } from "@/lib/warning-reader";
import { safetyRows, safetyPreview, type SafetyRow } from "@/lib/safety-report";
import {
  areas,
  manualAreas,
  manualLevels,
  manual,
  evidenceVersion,
  needsReview,
  newDraft,
  levels,
  departments,
  site,
  formPath,
  formsOrigin,
  attendanceReview,
  history,
  incidentInfo,
  incidentKey,
  bundleDraft,
  byNewest,
  incidentDate,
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
  if (!response.ok) throw Error(data.error || "Check your TemcoTools session.");
  return data;
}
function message(e: unknown) {
  return e instanceof Error ? e.message : "Check your session and reload.";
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
  const [selected, select] = useState(new Set<SafetyRow>());
  const [saved, remember] = useState<string[]>([]);
  const choices = safetyPreview(rows, board, saved);
  const ready = choices.filter((c) => !c.issue);
  const included = ready.filter((c) => selected.has(c.r));
  const skipped = choices.filter((c) => c.duplicate).length;
  const incomplete = rows.length - ready.length - skipped;
  function change(i: number, patch: Partial<SafetyRow> | null) {
    const next = [...rows];
    if (patch) next[i] = { ...rows[i], ...patch };
    else next.splice(i, 1);
    set(next);
    // Any edit requires a fresh selection, including rows that became duplicates.
    select(
      new Set(
        safetyPreview(next, board, saved)
          .filter((c) => !c.issue && selected.has(c.r))
          .map((c) => c.r),
      ),
    );
  }
  async function save() {
    if (!included.length || busy) return;
    wait(true);
    try {
      const { count } = await request({
        op: "import",
        rows: included.map((c) => c.incident),
      });
      const msg =
        count +
        (count === 1
          ? " new safety alert saved."
          : " new safety alerts saved.");
      if (included.length === ready.length && !incomplete) {
        done(msg + " Select an employee to build a case.");
      } else {
        remember([...saved, ...included.map((c) => c.key)]);
        select(new Set());
        say(msg + " You can keep reviewing the remaining alerts.");
      }
    } catch (e) {
      say(message(e));
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <button
        className="btn btn-ghost"
        disabled={busy}
        onClick={() => done("")}
      >
        ← Cases
      </button>
      <div className="bg-base-100 rounded-box p-4 space-y-3">
        <h2 className="font-semibold text-lg">Review safety alerts</h2>
        <p>
          Choose a Samsara Safety Events by Driver PDF. It stays in your
          browser. Check the employee and Eastern time, then select the alerts
          to save. You can match missing employees separately.
        </p>
        <fieldset disabled={busy} className="min-w-0 space-y-3">
          <div className="flex flex-wrap gap-2">
            <label
              className={
                rows.length ? "btn btn-outline btn-disabled" : "btn btn-outline"
              }
            >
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
                      data.length
                        ? `${data.length} rows read. Check names, times and potential duplicates.`
                        : "This report contains no safety alerts.",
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
              disabled={rows.length >= 1000}
              onClick={() => {
                say("");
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
                ]);
              }}
            >
              Add manually
            </button>
            <button
              className="btn btn-ghost"
              onClick={() => {
                set([]);
                select(new Set());
                say("");
              }}
            >
              Clear preview
            </button>
          </div>
          <div className="sticky top-0 z-10 bg-base-100 py-2 border-b border-base-300">
            <p role="status" className="text-sm">
              {busy ? "Working…" : notice}
            </p>
            {!!rows.length && (
              <div className="flex flex-wrap items-center gap-2 mt-2">
                <div className="grow text-sm" aria-live="polite">
                  <strong>
                    {included.length} selected · {ready.length} ready
                  </strong>
                  {incomplete > 0 && (
                    <div>{incomplete} missing a match or details</div>
                  )}
                  {skipped > 0 && (
                    <div>{skipped} already saved or repeated</div>
                  )}
                  {skipped === rows.length && <div>No new alerts to save.</div>}
                </div>
                <button
                  className="btn btn-sm btn-outline"
                  disabled={!ready.length}
                  onClick={() =>
                    select(
                      new Set(
                        included.length === ready.length
                          ? []
                          : ready.map((c) => c.r),
                      ),
                    )
                  }
                >
                  {included.length && included.length === ready.length
                    ? "Clear selection"
                    : "Select all ready"}
                </button>
                <button
                  className="btn btn-sm btn-primary"
                  disabled={!included.length}
                  onClick={save}
                >
                  Save selected ({included.length})
                </button>
              </div>
            )}
          </div>
          {choices.map(({ r, issue }, i) => (
            <div
              key={i}
              className="border-b border-base-300 pb-3 grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-3 md:grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)_auto] md:items-center"
            >
              <input
                type="checkbox"
                className="checkbox checkbox-primary"
                aria-label={`Select alert ${i + 1} for ${r.driver} ${r.date} ${r.time}`}
                disabled={!!issue}
                checked={!issue && selected.has(r)}
                onChange={(e) => {
                  const next = new Set(selected);
                  if (e.target.checked) next.add(r);
                  else next.delete(r);
                  select(next);
                }}
              />
              <div className="min-w-0 wrap-anywhere">
                <div className="font-semibold">{r.driver}</div>
                <div className="text-sm text-base-content/70">{r.status}</div>
                {r.status === "Manual" ? (
                  (["date", "time", "vehicle", "behavior"] as const).map(
                    (k) => (
                      <input
                        key={k}
                        className="input input-sm max-w-full w-40"
                        aria-label={k}
                        placeholder={k}
                        type={k === "date" || k === "time" ? k : "text"}
                        value={r[k]}
                        onChange={(e) => change(i, { [k]: e.target.value })}
                      />
                    ),
                  )
                ) : (
                  <span>
                    {r.date} · {r.time} ET · {r.vehicle} · {r.behavior}
                  </span>
                )}
              </div>
              <div className="col-span-full md:col-auto">
                <select
                  className="select select-sm w-full"
                  aria-label={`Employee for alert ${i + 1}`}
                  value={
                    board.employees.some((e) => e.code === r.code) ? r.code : ""
                  }
                  onChange={(e) => change(i, { code: e.target.value })}
                >
                  <option value="">Match employee…</option>
                  {board.employees.map((e) => (
                    <option key={e.code} value={e.code}>
                      {e.code} · {e.name}
                    </option>
                  ))}
                </select>
                {issue && (
                  <div className="text-sm font-medium mt-1">{issue}</div>
                )}
              </div>
              <button
                className="btn btn-sm col-start-3 row-start-1 md:col-start-4"
                onClick={() => change(i, null)}
              >
                Remove
              </button>
            </div>
          ))}
        </fieldset>
      </div>
    </>
  );
}

type Source = Incident["source"];
const empty: Board = { employees: [], cases: [], alerts: [] };
function person(board: Board, e: Employee) {
  const cases = board.cases.filter((c) => c.incidents[0].code === e.code);
  const open = cases.filter((c) => c.state === "Draft" || c.state === "Ready");
  const closed = cases.filter((c) => !open.includes(c));
  const claimed = new Set(cases.flatMap((c) => c.incidents.map(incidentKey)));
  const a = attendanceReview(e);
  const attendance = a.later
    .map((p) => ({ source: "Attendance" as const, key: p.key, code: e.code }))
    .filter((i) => !claimed.has(incidentKey(i)));
  const safety = board.alerts.filter((i) => i.code === e.code);
  const pending = attendance.length + safety.length;
  return { e, a, attendance, safety, pending, open, closed, cases };
}
type Person = ReturnType<typeof person>;
function incidentLabel(e: Employee, i: Incident) {
  if (i.source === "Manual") return i.title;
  if (i.source === "Safety")
    return (
      i.behavior + " · " + i.time + " ET · " + i.vehicle + " · " + i.status
    );
  const p = e.points?.events.find((v) => v.key === i.key);
  const last = p?.changes.at(-1);
  return (
    (p?.kind ?? "Past entry") +
    " · " +
    (last?.value == null || last.missing
      ? "Check history"
      : last.value / 100 + " pts")
  );
}
function latestIncidentDate(e: Employee, items: Incident[]) {
  return incidentDate(e, byNewest(e, items)[0]) || "Date unavailable";
}
function brief(c: Review) {
  if (c.incidents[0].source === "Manual")
    return "Manual · " + c.incidents[0].title;
  return (
    c.incidents[0].source +
    " · " +
    c.incidents.length +
    (c.incidents.length === 1 ? " incident" : " incidents")
  );
}
function RecordHistory({
  p,
  openCase,
}: {
  p: Person;
  openCase: (c: Review) => void;
}) {
  return (
    <div className="space-y-5">
      <div>
        <h3 className="font-bold mb-2">Saved cases</h3>
        {!p.cases.length && <p>No cases yet.</p>}
        {p.cases.map((c) => (
          <details key={c.id} className="py-3 border-t border-base-300">
            <summary className="cursor-pointer">
              {brief(c)} · {latestIncidentDate(p.e, c.incidents)} ·{" "}
              <b>{c.state === "Dismissed" ? "No action" : c.state}</b>
            </summary>
            <div className="text-sm p-3 space-y-2">
              <p>
                {c.draft.level} · Saved{" "}
                {new Date(c.updatedAt).toLocaleDateString()} · Revision{" "}
                {c.revision}
              </p>
              {c.incidents.map((i) => (
                <div key={incidentKey(i)}>
                  {incidentDate(p.e, i)} · {incidentLabel(p.e, i)}
                </div>
              ))}
              <p className="whitespace-pre-wrap">{c.draft.details}</p>
              <p>{c.draft.action}</p>
              <button className="btn btn-sm" onClick={() => openCase(c)}>
                Open case →
              </button>
            </div>
          </details>
        ))}
      </div>
      <div>
        <h3 className="font-bold">Paycom forms</h3>
        {!p.e.warnings.length && <p>No forms saved.</p>}
        {p.e.warnings.map((w, i) => (
          <div className="border-b border-base-300 py-2 text-sm" key={i}>
            <b>
              {w.formDate ?? "No form date"} ·{" "}
              {w.disciplineType ?? "Unknown type"}
            </b>
            <div>
              {w.area} · Incident {w.instanceDate ?? "unknown"}
            </div>
          </div>
        ))}
      </div>
      <details>
        <summary className="font-semibold cursor-pointer">
          Paycom points · {p.a.all.length} entries including zeros
        </summary>
        {p.a.all.map((r) => (
          <div key={r.key} className="text-sm py-2 border-b border-base-300">
            {r.date} · {r.kind} ·{" "}
            {r.value == null ? "Unknown" : r.value / 100 + " pts"}{" "}
            {r.overridden && " · Overridden"}
          </div>
        ))}
      </details>
    </div>
  );
}
function ReadyCard({
  e,
  c,
  send,
  busy,
}: {
  e: Employee;
  c: Review;
  send: (c: Review) => void;
  busy: boolean;
}) {
  return (
    <div className="rounded-box bg-base-100 p-5 space-y-3">
      <h2 className="font-bold text-lg">
        {e.name} · {e.code}
      </h2>
      <p>
        {brief(c)} · {c.draft.department}
      </p>
      <p className="text-sm">
        Date of instance · {latestIncidentDate(e, c.incidents)} · Form date ·
        Today (Central)
      </p>
      <strong>
        {c.draft.level} · {c.draft.area}
      </strong>
      <p className="whitespace-pre-wrap">{c.draft.details}</p>
      <p>{c.draft.action}</p>
      <button
        className="btn btn-primary"
        disabled={busy}
        onClick={() => send(c)}
      >
        Fill this draft in Form 195
      </button>
    </div>
  );
}
function CaseEditor({
  p,
  area,
  c,
  busy,
  save,
  onDirty,
}: {
  p: Person;
  area: Source;
  c?: Review;
  busy: boolean;
  save: (b: object) => void;
  onDirty: (v: boolean) => void;
}) {
  const { e, a } = p,
    attendance = area === "Attendance";
  const locked = c?.state === "Handled" || c?.state === "Dismissed";
  const standalone = area === "Manual";
  const [entry, setEntry] = useState(() => {
    const incident = c?.incidents[0];
    if (incident?.source === "Manual") return incident;
    return {
      source: "Manual" as const,
      key: standalone ? crypto.randomUUID() : "",
      code: e.code,
      title: "",
      date: "",
    };
  });
  const options = byNewest(e, [
    ...(c?.incidents ?? []),
    ...(locked || standalone ? [] : attendance ? p.attendance : p.safety),
  ]);
  const [keys, choose] = useState(
    () => new Set(c?.incidents.map(incidentKey) ?? []),
  );
  const selected = standalone
    ? [entry]
    : options.filter((i) => keys.has(incidentKey(i)));
  const [editing, edit] = useState(!!c || standalone);
  const [fields, change] = useState<Draft | undefined>(c?.draft);
  const [changed, mark] = useState(false);
  const stale = !!c && needsReview(e, c);

  const prior = history(e, area)[0];
  const draft =
    fields ??
    (standalone
      ? newDraft(e, entry)
      : selected.length
        ? bundleDraft(e, selected)
        : undefined);
  const validEntry = !standalone || manual.safeParse(entry).success;
  const usable = validEntry && selected.every((i) => incidentInfo(e, i));
  function patch(v: Partial<Draft>) {
    if (!draft) return;
    mark(true);
    onDirty(true);
    change({ ...draft, verified: false, ...v });
  }
  function pick(next: Set<string>) {
    const original = selected.length ? bundleDraft(e, selected) : undefined;
    if (
      fields &&
      (fields.action !== original?.action ||
        fields.details !== original?.details) &&
      !confirm(
        "Changing incidents regenerates the details and action. Keep the department and level and continue?",
      )
    )
      return;
    const items = options.filter((i) => next.has(incidentKey(i)));
    if (fields && items.length)
      change({
        ...bundleDraft(e, items),
        department: fields.department,
        level: fields.level,
      });
    else change(undefined);
    mark(true);
    onDirty(true);
    choose(next);
  }
  function write(state: Review["state"]) {
    if (!draft || !selected.length || !validEntry) return;
    save({
      op: "save",
      state,
      incidents: selected,
      draft: { ...draft, verified: state === "Ready" && draft.verified },
      version: evidenceVersion(e, area),
      revision: c?.revision ?? 0,
      caseId: c?.id,
    });
  }
  const ready = c?.state === "Ready" && !changed && !stale && usable;
  return (
    <div className="space-y-4">
      {standalone ? (
        <fieldset
          disabled={busy || locked}
          className="grid sm:grid-cols-[1fr_12rem] gap-3"
        >
          <label className="text-sm font-semibold">
            Case title
            <input
              className="input w-full mt-1"
              placeholder="Short title for the reviewed case list"
              value={entry.title}
              maxLength={120}
              onChange={(ev) => {
                setEntry({ ...entry, title: ev.target.value });
                patch({});
              }}
            />
          </label>
          <label className="text-sm font-semibold">
            Date of instance
            <input
              type="date"
              className="input w-full mt-1"
              value={entry.date}
              onChange={(ev) => {
                setEntry({ ...entry, date: ev.target.value });
                patch({});
              }}
            />
          </label>
          {!locked && (
            <p className="sm:col-span-2 text-sm text-base-content/70">
              Enter a title and date to save a draft. The title stays in
              TemcoTools.
            </p>
          )}
        </fieldset>
      ) : (
        <div className="rounded-lg bg-base-200 p-4 text-sm space-y-1">
          {attendance ? (
            <>
              <b>Annual balance · {a.total ?? "Unknown"} pts</b>{" "}
              {a.previous && ` · ${a.since} pts after the last form`}
              <p>
                Paycom through {e.points?.throughDate ?? "unknown"} · Review
                group · {a.group}
              </p>
              {a.flags.map((f) => (
                <p key={f}>{f}</p>
              ))}
            </>
          ) : (
            <p>
              Check the driver, video and any prior coaching for the same
              behavior. Times are Eastern.
            </p>
          )}
          {prior && (
            <p>
              Last form · {prior.formDate ?? "Undated"} ·{" "}
              {prior.disciplineType ?? "Unknown type"}
            </p>
          )}
        </div>
      )}
      {stale && (
        <p className="alert alert-warning">
          {standalone
            ? "Employee details changed. Confirm the employee before verifying again."
            : "Paycom changed. Check the included incidents and refresh the wording before verifying again."}
        </p>
      )}
      {ready && (
        <div className="alert alert-success">
          <span>
            Ready · Run Connect Temco on the blank form and choose this case.
          </span>
          <a
            href={formsOrigin + formPath}
            rel="noreferrer"
            className="btn btn-sm"
            target="_blank"
          >
            Open Form 195 ↗
          </a>
        </div>
      )}
      {locked && (
        <div className="flex justify-between items-center">
          <b>{c.state === "Handled" ? "Handled" : "No action"}</b>
          <button
            className="btn btn-sm"
            disabled={busy}
            onClick={() => write("Draft")}
          >
            Reopen case
          </button>
        </div>
      )}
      {!standalone && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-semibold mr-auto">
              {selected.length} of {options.length} incidents selected
            </h3>
            {!!options.length && !locked && (
              <button
                className="btn btn-sm btn-ghost"
                disabled={busy}
                onClick={() =>
                  pick(
                    keys.size === options.length
                      ? new Set()
                      : new Set(options.map(incidentKey)),
                  )
                }
              >
                {keys.size === options.length
                  ? "Clear selection"
                  : "Select all"}
              </button>
            )}
          </div>
          {!options.length ? (
            <p>
              No open {area.toLowerCase()} incidents. Past records are in
              History.
            </p>
          ) : (
            <div className="max-h-72 overflow-y-auto border border-base-300 rounded-xl">
              {options.map((i) => {
                const key = incidentKey(i);
                return (
                  <label
                    key={key}
                    className={`flex items-center gap-3 px-3 py-3 cursor-pointer border-b last:border-b-0 border-base-300 ${keys.has(key) ? "bg-primary/10" : "hover:bg-base-200"}`}
                  >
                    <input
                      className="checkbox checkbox-primary checkbox-sm"
                      type="checkbox"
                      disabled={locked || busy}
                      checked={keys.has(key)}
                      onChange={(ev) => {
                        const next = new Set(keys);
                        if (ev.target.checked) next.add(key);
                        else next.delete(key);
                        pick(next);
                      }}
                    />
                    <span className="text-sm">
                      <b className="mr-3">
                        {incidentDate(e, i) || "Unknown date"}
                      </b>
                      {incidentLabel(e, i)}{" "}
                      {!incidentInfo(e, i) && " · No longer eligible"}
                    </span>
                  </label>
                );
              })}
            </div>
          )}
        </>
      )}
      {!!selected.length && draft && (
        <>
          {!editing ? (
            <div className="flex flex-wrap items-center gap-2">
              <button className="btn btn-primary" onClick={() => edit(true)}>
                Prepare one case ({selected.length})
              </button>
              <button
                className="btn btn-ghost"
                disabled={busy}
                onClick={() => {
                  if (confirm("Close the selected incidents without action?"))
                    write("Dismissed");
                }}
              >
                No action
              </button>
            </div>
          ) : (
            <fieldset className="space-y-4" disabled={busy || locked}>
              <div className="flex flex-wrap justify-between items-center">
                <h3 className="font-bold">
                  Form 195{!locked && " · Dated when filled (Central time)"}
                </h3>
                <span className="text-sm">
                  {site}
                  {!standalone &&
                    " · Date of instance · " + latestIncidentDate(e, selected)}
                </span>
              </div>
              <div className="grid gap-3 md:grid-cols-3">
                {(["level", "area", "department"] as const).map((k, i) => (
                  <label key={k} className="text-sm font-semibold min-w-0">
                    {["Discipline type", "Area", "EE Department"][i]}
                    <select
                      className="select w-full mt-1"
                      value={draft[k]}
                      onChange={(ev) => patch({ [k]: ev.target.value })}
                    >
                      <option value="">Choose…</option>
                      {(k === "level"
                        ? standalone
                          ? manualLevels
                          : levels
                        : k === "area"
                          ? standalone
                            ? manualAreas
                            : attendance
                              ? [areas[0]]
                              : areas.slice(1)
                          : departments
                      ).map((o) => (
                        <option key={o} value={o}>
                          {o === areas[1] ? "Safety" : o}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
              {(["details", "action"] as const).map((k) => (
                <label key={k} className="block text-sm font-semibold">
                  {k === "details" ? "Details" : "Coaching or action"}
                  <textarea
                    className="textarea block w-full mt-1 font-normal"
                    rows={k === "details" ? 4 : 2}
                    value={draft[k]}
                    onChange={(ev) => patch({ [k]: ev.target.value })}
                  />
                  {draft[k].length > 2000 && (
                    <span className="text-error">
                      Shorten to 2,000 characters.
                    </span>
                  )}
                </label>
              ))}
              {!locked && (
                <>
                  {!standalone && (
                    <button
                      className="btn btn-sm btn-ghost"
                      onClick={() => {
                        const fresh = bundleDraft(e, selected);
                        patch({ action: fresh.action, details: fresh.details });
                      }}
                    >
                      Regenerate wording
                    </button>
                  )}
                  <label className="flex gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="checkbox checkbox-sm"
                      checked={draft.verified && (!stale || changed)}
                      onChange={(ev) => patch({ verified: ev.target.checked })}
                    />
                    {standalone
                      ? "I verified the employee, incident date and write-up."
                      : "I verified this employee, all selected incidents, earlier actions and form fields."}
                  </label>
                  <fieldset
                    disabled={
                      !validEntry ||
                      draft.details.length > 2000 ||
                      draft.action.length > 2000
                    }
                    className="flex flex-wrap gap-2"
                  >
                    <button className="btn" onClick={() => write("Draft")}>
                      Save draft
                    </button>
                    <button
                      className="btn btn-primary"
                      disabled={
                        !usable ||
                        !draft.verified ||
                        (stale && !changed) ||
                        !draft.level ||
                        !draft.area ||
                        !draft.department ||
                        !draft.details.trim() ||
                        !draft.action.trim()
                      }
                      onClick={() => write("Ready")}
                    >
                      Mark ready
                    </button>
                    <button
                      className="btn btn-outline"
                      onClick={() => {
                        if (
                          confirm(
                            "Mark this case as handled outside TemcoTools?",
                          )
                        )
                          write("Handled");
                      }}
                    >
                      Mark handled
                    </button>
                    <button
                      className="btn btn-ghost"
                      onClick={() => {
                        if (confirm("Close this case without action?"))
                          write("Dismissed");
                      }}
                    >
                      No action
                    </button>
                  </fieldset>
                  <p className="text-xs">
                    The employee commitment, signatures and submission stay
                    manual.
                  </p>
                </>
              )}
            </fieldset>
          )}
        </>
      )}
    </div>
  );
}
const filters = ["To review", "Drafts", "Ready", "History", "All"] as const;
function matches(p: Person, f: string) {
  switch (f) {
    case "To review":
      return !!p.pending;
    case "History":
      return !!(p.closed.length || p.e.warnings.length || p.a.all.length);
    default:
      return true;
  }
}
export default function DisciplinaryCases({ admin }: { admin: boolean }) {
  const [board, setBoard] = useState<Board>(empty);
  const [notice, say] = useState("Loading saved records…"),
    [busy, wait] = useState(false),
    [nonce, setNonce] = useState(""),
    [importing, showImport] = useState(false),
    [creating, showPicker] = useState(false);
  const [selected, select] = useState(""),
    [filter, group] = useState("To review"),
    [query, search] = useState("");
  const [area, tab] = useState<Source | "History">("Attendance"),
    [current, focusCase] = useState("");
  const dirty = useRef(false);
  function leave() {
    if (dirty.current && !confirm("Discard unsaved changes?")) return false;
    dirty.current = false;
    return true;
  }
  const timer = useRef<number | undefined>(undefined);
  async function reload(msg: string) {
    try {
      setBoard(await request());
      say(msg);
    } catch (e) {
      say(message(e));
      setBoard(empty);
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
          : typeof e.data.reason === "string" && e.data.reason
            ? e.data.reason +
              " Choose a reviewed case again from the Forms tab."
            : "Check the Forms tab for the error. Reconnect before retrying.",
      );
      setBoard(empty);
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
      const response = await request(body);
      dirty.current = false;
      focusCase(response.caseId);
      const { state } = body as { state: Review["state"] };
      group(
        state === "Draft" ? "Drafts" : state === "Ready" ? "Ready" : "History",
      );
      search("");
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
        setBoard(empty);
        wait(false);
      }, 18000);
    } catch (e) {
      say(message(e));
      wait(false);
    }
  }
  const people = board.employees.map((e) => person(board, e));
  const term = query.trim().toLowerCase();
  const employeeMatches = (p: Person) =>
    [p.e.code, p.e.name].join(" ").toLowerCase().includes(term);
  const caseMatches = (p: Person, c: Review) =>
    employeeMatches(p) ||
    [
      brief(c),
      latestIncidentDate(p.e, c.incidents),
      c.draft.area,
      c.draft.level,
    ]
      .join(" ")
      .toLowerCase()
      .includes(term);
  const filtered = people.filter(
    (x) =>
      matches(x, filter) &&
      (employeeMatches(x) || x.cases.some((c) => caseMatches(x, c))),
  );
  const cases = people
    .flatMap((x) =>
      x.open.map((c) => ({
        x,
        c,
        ready:
          c.state === "Ready" &&
          !needsReview(x.e, c) &&
          c.incidents.every((i) => incidentInfo(x.e, i)),
      })),
    )
    .sort((a, b) => b.c.updatedAt.localeCompare(a.c.updatedAt));
  const caseList = filter === "Drafts" || filter === "Ready";
  const visibleCases = cases.filter(
    ({ x, c, ready }) => ready === (filter === "Ready") && caseMatches(x, c),
  );
  const p = people.find((p) => p.e.code === selected);
  const review =
    p?.cases.find((c) => c.id === current) ??
    (area === "Manual"
      ? undefined
      : p?.open.find((c) => c.incidents[0].source === area));
  function open(x: Person, dest: Source | "History", id = "") {
    if (!leave()) return;
    select(x.e.code);
    tab(dest);
    focusCase(id);
  }
  function openRow(x: Person) {
    if (filter === "History") return open(x, "History");
    const c = x.open.find((c) => caseMatches(x, c));
    if (c && filter !== "To review")
      return open(x, c.incidents[0].source, c.id);
    open(
      x,
      x.attendance.length
        ? "Attendance"
        : x.safety.length
          ? "Safety"
          : "History",
    );
  }
  const ready = relay
    ? cases
        .filter((r) => r.ready && caseMatches(r.x, r.c))
        .map(({ x, c }) => (
          <ReadyCard key={c.id} e={x.e} c={c} send={send} busy={busy} />
        ))
    : [];
  const lookup = (
    <input
      className="input min-w-0 w-full sm:max-w-sm"
      type="search"
      placeholder={
        creating
          ? "Find employee or code"
          : "Employee, code, case title or date"
      }
      aria-label="Search employees and cases"
      value={query}
      onChange={(ev) => search(ev.target.value)}
    />
  );
  return (
    <div className="space-y-5">
      {!relay && !creating && !importing && !p && (
        <CaseHeader admin={admin} view="cases" />
      )}
      {notice && (
        <div role="status" className="alert sticky top-2 z-10">
          {notice}
        </div>
      )}
      {relay ? (
        notice && !board.employees.length ? null : (
          <>
            <h1 className="text-2xl font-bold">Choose a reviewed case</h1>
            {lookup}
            {ready.length ? ready : <p>No matching ready cases.</p>}
          </>
        )
      ) : creating ? (
        <section className="mx-auto max-w-2xl space-y-4">
          <button
            className="btn btn-ghost"
            onClick={() => {
              showPicker(false);
              search("");
            }}
          >
            ← Cases
          </button>
          <h1 className="font-bold text-2xl">New manual case</h1>
          <p>Choose an employee from Paycom records.</p>
          {lookup}
          <div className="rounded-box bg-base-100 divide-y divide-base-300">
            {people.filter(employeeMatches).map((x) => (
              <button
                key={x.e.code}
                className="w-full flex text-left justify-between p-4 gap-2 hover:bg-base-200"
                onClick={() => {
                  showPicker(false);
                  search("");
                  open(x, "Manual");
                }}
              >
                <span className="font-semibold">{x.e.name}</span>
                <span>{x.e.code} →</span>
              </button>
            ))}
            {!people.some(employeeMatches) && (
              <p className="p-4">
                No matching employee. Check the code or refresh Paycom records.
              </p>
            )}
          </div>
        </section>
      ) : importing ? (
        <SafetyImport
          board={board}
          done={(msg) => {
            showImport(false);
            if (msg) {
              group("To review");
              search("");
            }
            void reload(msg);
          }}
        />
      ) : p ? (
        <div className="max-w-4xl mx-auto space-y-4">
          <button
            className="btn btn-ghost"
            disabled={busy}
            onClick={() => {
              if (leave()) {
                select("");
                say("");
              }
            }}
          >
            ← Back to cases
          </button>
          <div className="bg-base-100 rounded-box p-4 sm:p-6 space-y-4">
            <div>
              <p className="text-sm text-base-content/65">
                {p.e.code} · Confidential
              </p>
              <h1 className="font-bold text-2xl">{p.e.name}</h1>
            </div>
            <div className="tabs tabs-border flex-nowrap overflow-x-auto">
              {(["Attendance", "Safety", "Manual", "History"] as const).map(
                (t) => {
                  const saved =
                    t === "Manual"
                      ? undefined
                      : p.open.find((x) => x.incidents[0].source === t);
                  const count =
                    t === "History"
                      ? null
                      : t === "Manual"
                        ? p.open.filter(
                            (x) => x.incidents[0].source === "Manual",
                          ).length
                        : (t === "Attendance" ? p.attendance : p.safety).length;
                  return (
                    <button
                      key={t}
                      disabled={busy}
                      className={`tab px-2 sm:px-4 ${t === area ? "tab-active" : ""}`}
                      onClick={() => {
                        if (t !== area) open(p, t);
                      }}
                    >
                      {t}
                      {saved
                        ? " · " + saved.state
                        : count
                          ? " (" + count + ")"
                          : ""}
                    </button>
                  );
                },
              )}
            </div>
            {area === "Manual" && (
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-bold mr-auto">
                  {review ? "Manual case" : "New manual case"}
                </h2>
                {p.open.some((c) => c.incidents[0].source === "Manual") && (
                  <select
                    className="select max-w-full"
                    value={review?.id ?? ""}
                    disabled={busy}
                    aria-label="Choose manual case"
                    onChange={(ev) => open(p, "Manual", ev.target.value)}
                  >
                    <option value="">+ New manual case</option>
                    {p.cases
                      .filter(
                        (c) =>
                          c.incidents[0].source === "Manual" &&
                          (p.open.includes(c) || c === review),
                      )
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {incidentLabel(p.e, c.incidents[0])} ·{" "}
                          {latestIncidentDate(p.e, c.incidents)} · {c.state}
                        </option>
                      ))}
                  </select>
                )}
              </div>
            )}
            {area === "History" ? (
              <RecordHistory
                p={p}
                openCase={(c) => open(p, c.incidents[0].source, c.id)}
              />
            ) : (
              <CaseEditor
                key={area + (review?.id ?? "new") + review?.revision}
                p={p}
                area={area}
                c={review}
                onDirty={(v) => (dirty.current = v)}
                busy={busy}
                save={save}
              />
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="bg-base-100 rounded-box overflow-hidden">
            <div className="flex flex-col gap-3 p-3 sm:p-4 sm:flex-row sm:items-center sm:justify-between">
              {lookup}
              <div
                role="group"
                aria-label="Case actions"
                className="grid grid-cols-2 gap-2 sm:flex sm:shrink-0"
              >
                <button
                  className="btn btn-primary px-1 text-xs sm:text-sm sm:px-4"
                  onClick={() => {
                    search("");
                    showPicker(true);
                  }}
                >
                  + Manual case
                </button>
                <button
                  className="btn btn-outline px-1 text-xs sm:text-sm sm:px-4"
                  onClick={() => showImport(true)}
                >
                  Add safety alerts
                </button>
              </div>
            </div>
            <div className="flex flex-wrap gap-1 px-3 pb-3 sm:px-4 sm:pb-4">
              {filters.map((f) => (
                <button
                  key={f}
                  className={`btn btn-sm ${f === filter ? "btn-primary" : "btn-ghost"}`}
                  aria-pressed={filter === f}
                  onClick={() => group(f)}
                >
                  {f}{" "}
                  {f === "Ready" || f === "Drafts"
                    ? cases.filter((r) => r.ready === (f === "Ready")).length
                    : people.filter((x) => matches(x, f)).length}
                </button>
              ))}
            </div>
            {caseList ? (
              <>
                {visibleCases.map(({ x, c }) => (
                  <button
                    key={c.id}
                    className="w-full text-left grid sm:grid-cols-[1fr_1.25fr_auto] items-center gap-2 p-4 sm:px-5 border-t border-base-300 hover:bg-primary/5"
                    onClick={() => open(x, c.incidents[0].source, c.id)}
                  >
                    <span>
                      <span className="block font-semibold">{x.e.name}</span>
                      <span className="text-sm text-base-content/65">
                        {x.e.code} · {latestIncidentDate(x.e, c.incidents)}
                      </span>
                    </span>
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      <span className="font-semibold">{brief(c)}</span>
                      <span className="block text-sm text-base-content/70">
                        {c.draft.level || "Level pending"}
                        {c.draft.area &&
                          " · " +
                            (c.draft.area === areas[1]
                              ? "Safety"
                              : c.draft.area)}
                      </span>
                    </span>
                    <span className="text-primary">
                      {needsReview(x.e, c) ? "Recheck" : "Open"} →
                    </span>
                  </button>
                ))}
                {!visibleCases.length && (
                  <p className="p-5">
                    No matching {filter === "Ready" ? "ready cases" : "drafts"}.
                  </p>
                )}
              </>
            ) : (
              <>
                <div className="hidden sm:grid grid-cols-[2fr_1fr_1fr_1fr_auto] items-center text-sm bg-base-200/60 px-5 py-3 font-medium">
                  <span>Employee</span>
                  <span>Attendance</span>
                  <span>Safety</span>
                  <span>Open cases</span>
                  <span className="invisible">→</span>
                </div>
                {filtered.map((x) => (
                  <button
                    key={x.e.code}
                    className="w-full text-left grid grid-cols-2 sm:grid-cols-[2fr_1fr_1fr_1fr_auto] gap-y-2 items-center p-4 sm:px-5 border-t border-base-300 hover:bg-primary/5"
                    onClick={() => openRow(x)}
                  >
                    <span className="col-span-2 sm:col-span-1 pr-2">
                      <span className="font-semibold block">{x.e.name}</span>
                      <span className="text-xs text-base-content/60">
                        {x.e.code}
                      </span>
                    </span>
                    <span className="text-sm">
                      {x.a.total == null ? "No total" : x.a.total + " pts"}
                      <span className="block text-xs text-base-content/65">
                        {x.attendance.length} to review
                      </span>
                    </span>
                    <span className="text-sm">
                      {x.safety.length}{" "}
                      {x.safety.length === 1 ? "alert" : "alerts"}
                      <span className="block text-xs text-base-content/65">
                        to review
                      </span>
                    </span>
                    <span className="flex flex-wrap gap-1">
                      {x.open.length
                        ? x.open.map((c) => (
                            <span
                              key={c.id}
                              className="badge badge-sm badge-soft badge-primary"
                            >
                              {!needsReview(x.e, c) ? c.state : "Recheck"}
                            </span>
                          ))
                        : "—"}
                    </span>
                    <span className="text-right text-primary">→</span>
                  </button>
                ))}
                {!filtered.length && (
                  <div className="p-8 text-center">
                    No employees in this view.{" "}
                    <button
                      className="link link-primary"
                      onClick={() => {
                        group("All");
                        search("");
                      }}
                    >
                      View all employees
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
