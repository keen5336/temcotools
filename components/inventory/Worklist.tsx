"use client";
import { useState } from "react";
import type { Task, Worklist as List, WorkInput } from "@/lib/property-work";
import { followUps, type FollowUp } from "@/lib/property-topics";
import FollowUps from "./FollowUps";

const topics: Record<string, string> = {
  ...followUps,
  age: "Storage review",
  date: "Delivery date",
  mars: "Move to MARS",
  stage: "Staging",
};
const choices = {
  note: "Add note",
  plan: "Assign & schedule",
  resolve: "Complete task",
  reopen: "Reopen",
  snooze: "Snooze",
  mars: "Send to MARS",
  moved: "Confirm move to MARS",
  undo: "Undo MARS decision",
  refer: "Create follow-up tasks",
  short_ship: "Confirm short shipment",
};
const time = (date: string) =>
  new Date(date).toLocaleString("en-US", {
    timeZone: "America/Chicago",
    dateStyle: "medium",
    timeStyle: "short",
  }) + " CT";
const states = ["Open", "Overdue", "Snoozed", "Resolved", "All"] as const;
type Status = (typeof states)[number];
function matches(s: Status, t: Task) {
  return s === "All" || (s === "Overdue" ? t.overdue : t.state === s);
}
function Editor({
  t,
  manager,
  busy,
  save,
}: {
  t: Task;
  manager: boolean;
  busy: boolean;
  save: (data: WorkInput) => void;
}) {
  const [choice, setChoice] = useState<WorkInput["choice"]>("note");
  const [note, setNote] = useState(""),
    [owner, setOwner] = useState(t.owner),
    [due, setDue] = useState(t.due);
  const [priority, setPriority] = useState(t.priority === "High" ? ("High" as const) : ("Normal" as const));
  const [hours, setHours] = useState<WorkInput["hours"]>(24);
  const [tasks, setTasks] = useState<FollowUp[]>([]);
  const options: WorkInput["choice"][] = ["note"];
  if (manager) {
    if (t.state !== "Resolved") {
      options.push("plan");
      if (t.topic === "dock") options.push("refer", "short_ship");
      else options.push("snooze");
      if (t.topic !== "age" && t.topic !== "mars") options.push("resolve");
      if (t.eligible && t.lpn && !t.manual && !t.automatic && t.topic !== "mars") options.push("mars");
    }
    if (t.state !== "Open" && !t.resolved) options.push("reopen");
    if (t.eligible && t.topic === "mars" && (t.manual || t.resolved)) options.push("undo");
  }
  if (t.eligible && t.topic === "mars" && t.observed && !t.resolved && (t.automatic || t.manual))
    options.push("moved");
  const required = choice !== "moved" && choice !== "plan";
  return (
    <div className="mt-4 border-t border-base-300 pt-4 space-y-4 text-sm">
      <div className="flex flex-wrap gap-2 items-center">
        <a className="link" href={"/tools/reconciliation?id=" + t.auditId}>
          Source count · {t.day}
        </a>
        {t.serialNumber && <span>S/N {t.serialNumber}</span>}
        {t.trackingNumber && <span>Tracking {t.trackingNumber}</span>}
      </div>
      {t.history.length > 0 && (
        <ol className="border-l-2 border-primary/50 pl-3 space-y-3 max-h-56 overflow-auto">
          {t.history.map((h) => (
            <li key={h.id}>
              <strong>
                {h.action === "refer"
                  ? "Sent to Worklist"
                  : choices[h.action as keyof typeof choices] || h.action}
              </strong>{" "}
              · {h.by} · {time(h.at)}
              {!!h.tasks.length && <p>{h.tasks.join(" · ")}</p>}
              {h.action === "plan" && (
                <div>
                  {h.owner} · {h.priority} priority · {h.due || "No due date"}
                </div>
              )}
              {h.until && <div>Until {time(h.until)}</div>}
              <p className="whitespace-pre-wrap">{h.note}</p>
            </li>
          ))}
        </ol>
      )}
      <fieldset disabled={busy} className="space-y-3">
        <div className="flex flex-wrap gap-2">
          {options.map((c) => (
            <button
              key={c}
              className={"btn btn-sm " + (choice === c ? "btn-primary" : "btn-outline")}
              aria-pressed={choice === c}
              onClick={() => setChoice(c)}
            >
              {choices[c]}
            </button>
          ))}
        </div>
        {choice === "plan" && (
          <div className="flex gap-3 flex-wrap">
            <label>
              Owner
              <input
                className="input block w-full"
                maxLength={80}
                value={owner}
                onChange={(e) => setOwner(e.target.value)}
              />
            </label>
            <label>
              Priority
              <select
                className="select block"
                value={priority}
                onChange={(e) => setPriority(e.target.value === "High" ? "High" : "Normal")}
              >
                <option>Normal</option>
                <option>High</option>
              </select>
            </label>
            <label>
              Due date
              <input
                type="date"
                className="input block"
                value={due}
                onChange={(e) => setDue(e.target.value)}
              />
            </label>
          </div>
        )}
        {choice === "snooze" && (
          <label className="block">
            Check again in
            <select
              className="select block"
              value={hours}
              onChange={(e) => setHours(Number(e.target.value) as WorkInput["hours"])}
            >
              {[24, 48, ...(t.topic === "age" ? [168, 336, 720] : [])].map((h) => (
                <option key={h} value={h}>
                  {h > 48 ? h / 24 + " days" : h + " hours"}
                </option>
              ))}
            </select>
          </label>
        )}
        {choice === "refer" && (
          <>
            <p>Finish this dock check and assign the next steps to the Router.</p>
            <FollowUps dock={false} selected={tasks} change={setTasks} />
          </>
        )}
        {choice === "short_ship" && <p>Close the dock check and record why this shipment arrived short.</p>}
        {choice === "mars" && <p>This replaces staging instructions with a MARS label on the next scan.</p>}
        {choice === "moved" && <p>Confirm the unit is physically in MARS. Submit the return separately.</p>}
        {choice === "undo" && t.automatic && <p>The DMP cancellation still requires MARS.</p>}
        <textarea
          aria-label="Task note"
          className="textarea w-full"
          maxLength={1000}
          placeholder={required ? "Explain what happened or what needs to happen next" : "Optional note"}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <button
          className="btn btn-primary"
          disabled={
            (required && !note.trim()) ||
            (choice === "plan" && !owner.trim()) ||
            (choice === "refer" && !tasks.length)
          }
          onClick={() =>
            save({
              id: t.id,
              version: t.version,
              choice,
              note,
              ...(choice === "refer" && { tasks: tasks.filter((k) => k !== "dock") }),
              ...(choice === "plan" && { owner, priority, due }),
              ...(choice === "snooze" && { hours }),
            })
          }
        >
          {choice === "refer"
            ? "Close check & create tasks"
            : choice === "plan"
              ? "Save assignment"
              : choice === "note"
                ? "Save note"
                : choices[choice]}
        </button>
      </fieldset>
    </div>
  );
}

export default function Worklist({ initial, manager }: { initial: List; manager: boolean }) {
  const [data, setData] = useState(initial),
    [status, setStatus] = useState<Status>("Open");
  const [search, setSearch] = useState(""),
    [topic, setTopic] = useState(""),
    [owner, setOwner] = useState("");
  const [selected, select] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [message, setMessage] = useState("");
  const rows = data.tasks.filter(
    (t) =>
      (!topic || t.topic === topic) &&
      (!owner || owner === t.owner) &&
      [t.orderNumber, t.lpn, t.serialNumber, t.trackingNumber, t.sku, t.reason, t.owner]
        .join(" ")
        .toUpperCase()
        .includes(search.trim().toUpperCase()),
  );
  const visible = rows.filter((t) => matches(status, t));
  async function update(input?: WorkInput) {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const res = await fetch("/api/worklist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input ? { ...input, action: "save" } : { action: "refresh" }),
      });
      const result = await res.json();
      if (!res.ok) throw Error(result.error);
      setData(result);
      select("");
      setMessage(
        input?.choice === "refer"
          ? "Dock check closed. Follow-up tasks saved."
          : input
            ? "Task updated."
            : "Worklist refreshed.",
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Refresh to verify the saved task.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2 items-center">
        <h1 className="text-3xl font-bold mr-auto">Worklist</h1>
        <a className="btn btn-ghost btn-sm" href="/tools/reconciliation">
          Reconciliation
        </a>
        <button className="btn btn-sm" disabled={busy} onClick={() => update()}>
          Refresh
        </button>
      </div>
      <p>Track follow-up across audits. Tasks stay separate from daily progress.</p>
      <p className="text-sm">
        {data.asOf ? "Latest completed count · " + time(data.asOf) : "Finish a warehouse count to start."}
      </p>
      <div className="flex flex-wrap gap-2">
        {states.map((s) => (
          <button
            key={s}
            aria-pressed={status === s}
            className={"btn btn-sm " + (status === s ? "btn-primary" : "bg-base-100")}
            onClick={() => setStatus(s)}
          >
            {s} · {rows.filter((t) => matches(s, t)).length}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <input
          type="search"
          aria-label="Search tasks"
          className="input grow min-w-0"
          placeholder="LPN, order, SKU, serial or tracking"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          aria-label="Task type"
          className="select w-full sm:w-56"
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
        >
          <option value="">All tasks</option>
          {Object.entries(topics).map(([id, title]) => (
            <option key={id} value={id}>
              {title}
            </option>
          ))}
        </select>
        <select
          aria-label="Owner"
          className="select w-full sm:w-48"
          value={owner}
          onChange={(e) => setOwner(e.target.value)}
        >
          <option value="">All owners</option>
          {[...new Set([...data.tasks.map((t) => t.owner), owner])]
            .filter(Boolean)
            .sort()
            .map((o) => (
              <option key={o}>{o}</option>
            ))}
        </select>
      </div>
      {message && (
        <p role="status" className="alert alert-success">
          {message}
        </p>
      )}
      {error && (
        <p role="alert" className="sticky top-2 z-10 alert alert-error">
          {error}
          <button className="btn btn-sm" onClick={() => update()}>
            Refresh
          </button>
        </p>
      )}
      {!visible.length && <p className="rounded-xl bg-base-100 p-6 text-center">No tasks in this view.</p>}
      <div className="space-y-2">
        {visible.map((t) => (
          <article
            key={t.id}
            className="rounded-xl border border-base-300 p-4 bg-base-100 [overflow-wrap:anywhere]"
          >
            <button
              className="text-left cursor-pointer w-full grid gap-2 md:grid-cols-[1fr_1.35fr_1fr_auto] items-center"
              aria-expanded={selected === t.id}
              onClick={() => select(selected === t.id ? "" : t.id)}
            >
              <span>
                <strong className="block">{topics[t.topic] || t.topic}</strong>
                {t.priority === "High" && t.state === "Open" && (
                  <span className="text-xs font-bold text-error">High priority · </span>
                )}
                {t.owner}
              </span>
              <span>
                {[t.lpn, t.orderNumber, t.sku].filter(Boolean).join(" · ") || t.detail}
                <span className="block text-xs">
                  {[
                    t.age != null ? t.age + " days at count" : "",
                    t.date ? "Delivery " + t.date : "",
                    t.route,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
                {t.reason !== topics[t.topic] && <span className="block text-sm">{t.reason}</span>}
              </span>
              <span className="text-sm">
                {t.overdue && <b className="text-error">Overdue · </b>}
                {t.state}
                {t.due && " · Due " + t.due}
                {t.state === "Snoozed" && " until " + time(t.until)}
              </span>
              <span className="text-primary font-semibold">{selected === t.id ? "Close" : "Details"}</span>
            </button>
            {selected === t.id && (
              <Editor key={t.version} t={t} manager={manager} busy={busy} save={update} />
            )}
          </article>
        ))}
      </div>
    </div>
  );
}
