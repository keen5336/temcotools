"use client";

import { useState } from "react";
import type { PointEvent, PointHistory, PointReport } from "@/lib/employee-points";

const central = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  dateStyle: "medium",
  timeStyle: "short",
});
export const pointsLabel = (value: number | null) => (value === null ? "No total" : String(value / 100) + " pts");

function status(change: Pick<PointEvent["changes"][number], "overridden" | "value"> & { missing?: boolean }) {
  if (change.missing) return "No longer listed";
  if (change.overridden)
    return change.value === null ? "Overridden · amount unavailable" : "Overridden · " + pointsLabel(change.value);
  return pointsLabel(change.value);
}

export function PointsReview({
  report,
  existing,
  busy,
  save,
  cancel,
}: {
  report: PointReport;
  existing: Map<string, PointHistory>;
  busy: boolean;
  save: () => void;
  cancel: () => void;
}) {
  const [details, setDetails] = useState(true);
  const [query, setQuery] = useState("");
  const events = report.rows
    .flatMap((row) => row.events.map((event) => ({ row, event })))
    .sort((a, b) => b.event.date.localeCompare(a.event.date) || a.row.name.localeCompare(b.row.name));
  const matches = (...values: string[]) => values.join(" ").toLowerCase().includes(query.trim().toLowerCase());
  const filtered = events.filter(({ row, event }) => matches(row.name, row.code, event.kind, event.date));
  const employees = report.rows.filter(
    (row) => matches(row.name, row.code) || row.events.some((e) => matches(e.date, e.kind)),
  );
  return (
    <section className="bg-base-100 rounded-box p-4 space-y-3">
      <h2 className="text-lg font-bold">Review attendance points</h2>
      <p>
        {report.start} through {report.end} · {report.rows.length} employees ·{" "}
        {report.rows.filter((row) => row.total === null).length} without a reported total
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button
          className={"btn btn-sm " + (details ? "btn-primary" : "btn-outline")}
          aria-pressed={details}
          onClick={() => setDetails(true)}
        >
          Exceptions ({events.length})
        </button>
        <button
          className={"btn btn-sm " + (!details ? "btn-primary" : "btn-outline")}
          aria-pressed={!details}
          onClick={() => setDetails(false)}
        >
          Employee totals
        </button>
        <input
          type="search"
          className="input input-sm flex-1 min-w-48"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search points report"
          placeholder={details ? "Employee, exception or date" : "Find employee"}
        />
      </div>
      <div className="overflow-auto max-h-80" key={String(details)}>
        {details ? (
          <table className="table table-sm table-pin-rows">
            <thead>
              <tr>
                <th>Exception date</th>
                <th>Employee</th>
                <th>Exception</th>
                <th>Points</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(({ row, event }) => (
                <tr key={event.key}>
                  <td className="whitespace-nowrap">{event.date}</td>
                  <td>
                    {row.name} ({row.code})
                  </td>
                  <td>{event.kind}</td>
                  <td>{status(event)}</td>
                </tr>
              ))}
              {!filtered.length && (
                <tr>
                  <td colSpan={4}>{query ? "No matches" : "No exceptions reported"}</td>
                </tr>
              )}
            </tbody>
          </table>
        ) : (
          <table className="table table-sm table-pin-rows">
            <thead>
              <tr>
                <th>Employee</th>
                <th>Last saved</th>
                <th>Past year</th>
                <th>Overrides</th>
              </tr>
            </thead>
            <tbody>
              {!employees.length && (
                <tr>
                  <td colSpan={4}>No matches</td>
                </tr>
              )}
              {employees.map((row) => {
                const previous = existing.get(row.code);
                return (
                  <tr key={row.code}>
                    <td>
                      {row.name} ({row.code})
                    </td>
                    <td>{previous ? pointsLabel(previous.total) : "—"}</td>
                    <td>{pointsLabel(row.total)}</td>
                    <td>{row.events.filter((e) => e.overridden).length}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      <p className="text-sm">
        Saving includes all employees and zero-point exceptions, even when filtered. Prior amounts stay in history.
        Paycom will remain unchanged.
      </p>
      <div className="flex gap-2">
        <button className="btn btn-primary" disabled={busy} onClick={save}>
          Save points history
        </button>
        <button className="btn btn-ghost" disabled={busy} onClick={cancel}>
          Discard report
        </button>
      </div>
    </section>
  );
}

export function EmployeePoints({ history }: { history: PointHistory }) {
  return (
    <section className="mt-4 p-3 bg-base-200 rounded-box">
      <h3 className="font-bold">Paycom points · {pointsLabel(history.total)}</h3>
      <p className="text-sm">
        {history.startDate} through {history.throughDate} · Checked {central.format(new Date(history.observedAt))}{" "}
        CT
      </p>
      {history.total === null && <p className="text-sm">Paycom returned no total for this employee.</p>}
      {history.events.length > 0 && (
        <div className="overflow-auto mt-2 max-h-96">
          <table className="table table-sm table-pin-rows">
            <thead>
              <tr>
                <th>Exception date</th>
                <th>Exception</th>
                <th>Points</th>
                <th>Expiration</th>
                <th>History</th>
              </tr>
            </thead>
            <tbody>
              {history.events.map((event) => {
                const last = event.changes[event.changes.length - 1];
                return (
                  <tr key={event.key}>
                    <td className="whitespace-nowrap">{event.date}</td>
                    <td>
                      {event.kind}
                      {event.date < history.startDate && <div className="text-xs">Outside report period</div>}
                    </td>
                    <td>{status(last)}</td>
                    <td>{last.expires || "—"}</td>
                    <td>
                      <details>
                        <summary className="cursor-pointer">
                          {event.changes.length > 1 ? "Was " + status(event.changes[0]) : "First seen"}
                        </summary>
                        <ul>
                          {event.changes.map((change) => (
                            <li key={change.at}>
                              {central.format(new Date(change.at))} CT · {status(change)}
                              {change.expires && " · Expires " + change.expires}
                            </li>
                          ))}
                        </ul>
                      </details>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
