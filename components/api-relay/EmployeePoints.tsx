"use client";

import type { PointEvent, PointHistory, PointReport } from "@/lib/employee-points";

const central = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  dateStyle: "medium",
  timeStyle: "short",
});
export const pointsLabel = (value: number | null) => (value === null ? "No total" : String(value / 100) + " pts");

function status(change: PointEvent["changes"][number]) {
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
  return (
    <section className="bg-base-100 rounded-box p-4 space-y-3">
      <h2 className="text-lg font-bold">Review attendance points</h2>
      <p>
        {report.start} through {report.end} · {report.rows.length} employees ·{" "}
        {report.rows.filter((row) => row.total === null).length} without a reported total
      </p>
      <div className="overflow-auto max-h-72">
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
            {report.rows.map((row) => {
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
      </div>
      <p className="text-sm">
        Save dated exceptions and totals to the admin lookup. Prior amounts stay in history. Paycom will remain
        unchanged.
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
                <th>Last observed</th>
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
