import { useMemo, useState } from "react";
import { matchesPaycom, paycomRoster } from "@/lib/paycom-roster";
import type { PointHistory } from "@/lib/employee-points";
import type { Saved, Draft } from "@/lib/warning-scan";
import { EmployeePoints } from "./EmployeePoints";

const columns =
  "grid grid-cols-[minmax(0,1fr)_4rem_5rem_1rem] md:grid-cols-[minmax(0,1.45fr)_6rem_6rem_minmax(0,1fr)_7rem_1rem] items-center gap-x-2 md:gap-x-5";
const label = (text: string) =>
  text
    .split(" (")[0]
    .toLowerCase()
    .replace(/(^|\s)\w/g, (c) => c.toUpperCase());

export default function SavedPaycomRecords({
  rows,
  histories,
  busy,
  remove,
  drafts,
}: {
  rows: Saved[];
  histories: PointHistory[];
  busy: boolean;
  remove?: (warning: Saved) => void;
  drafts: Draft[];
}) {
  const [query, search] = useState("");
  const [sort, order] = useState("name");
  const [expanded, expand] = useState("");
  const people = useMemo(
    () => paycomRoster(rows, histories),
    [rows, histories],
  );
  const visible = people.filter((p) => matchesPaycom(p, query));
  if (sort === "warnings")
    visible.sort((a, b) => b.warnings.length - a.warnings.length);
  if (sort === "points")
    visible.sort(
      (a, b) =>
        (b.history?.total ?? -Infinity) - (a.history?.total ?? -Infinity),
    );
  if (sort === "date")
    visible.sort((a, b) =>
      (b.warnings[0]?.formDate ?? "").localeCompare(
        a.warnings[0]?.formDate ?? "",
      ),
    );
  const dates = [...new Set(histories.map((h) => h.throughDate))];
  return (
    <section
      id="saved-warnings"
      className="rounded-box bg-base-100 scroll-mt-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5">
        <div>
          <h2 className="font-semibold text-lg">
            Employees ({query.trim() ? visible.length + " of " : ""}
            {people.length})
          </h2>
          <p className="text-sm text-base-content/70">
            {rows.length} saved warnings ·{" "}
            {dates.length === 1
              ? "Annual points through " + dates[0]
              : "Annual points by report date"}
          </p>
        </div>
        <div className="flex flex-wrap gap-2 w-full sm:w-auto">
          <input
            type="search"
            className="input min-w-0 w-full sm:w-72"
            autoComplete="off"
            aria-label="Search employee, exception, type, area or date"
            placeholder="Search employees or records"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          <select
            className="select w-auto"
            aria-label="Sort employees"
            value={sort}
            onChange={(e) => order(e.target.value)}
          >
            <option value="name">Name A–Z</option>
            <option value="points">Highest points</option>
            <option value="warnings">Most warnings</option>
            <option value="date">Latest form</option>
          </select>
        </div>
      </div>
      <div
        className={
          columns +
          " px-3 sm:px-5 py-3 text-xs sm:text-sm bg-base-200/60 text-base-content/75 font-semibold"
        }
      >
        <span>Employee</span>
        <span className="text-right">Points</span>
        <span className="text-right">Warnings</span>
        <span className="hidden md:block">Latest warning</span>
        <span className="hidden md:block">Form date</span>
      </div>
      {visible.map(({ name, code, warnings, history }) => {
        const open = expanded === code;
        const last = warnings[0]?.formDate ? warnings[0] : null;
        return (
          <div key={code} className="border-t border-base-300">
            <button
              type="button"
              aria-expanded={open}
              className={
                columns +
                " w-full text-left px-3 sm:px-5 py-3 hover:bg-base-200/60 aria-expanded:bg-primary/5"
              }
              onClick={() => expand(open ? "" : code)}
            >
              <span className="min-w-0">
                <span className="block font-semibold [overflow-wrap:anywhere]">
                  {name}
                </span>
                <span className="text-sm text-base-content/65">{code}</span>
              </span>
              <span className="text-right tabular-nums">
                {history?.total == null ? "—" : history.total / 100}
                {dates.length > 1 && history && (
                  <span className="block text-xs text-base-content/65">
                    {history.throughDate}
                  </span>
                )}
              </span>
              <span className="text-right tabular-nums">{warnings.length}</span>
              <span className="hidden md:block text-sm">
                {last
                  ? label(last.disciplineType || "Unspecified")
                  : warnings.length
                    ? "Undated"
                    : "—"}
                {last && (
                  <span className="block text-base-content/65">
                    {label(last.area)}
                  </span>
                )}
              </span>
              <span className="hidden md:block text-sm tabular-nums">
                {last?.formDate ?? "—"}
              </span>
              <svg
                aria-hidden="true"
                viewBox="0 0 20 20"
                className={open ? "rotate-90" : ""}
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path d="M7 4l6 6-6 6" />
              </svg>
            </button>
            {open && (
              <div className="px-3 sm:px-5 py-4 bg-base-200/30 space-y-5">
                <section>
                  <h3 className="font-semibold">Warning history</h3>
                  {!warnings.length ? (
                    <p className="text-sm">No saved warnings.</p>
                  ) : (
                    <div className="overflow-auto mt-2">
                      <table className="table table-sm">
                        <thead>
                          <tr>
                            <th>Form date</th>
                            <th>Instance date</th>
                            <th>Discipline type</th>
                            <th>Area</th>
                            <th>Department</th>
                            {remove && <th />}
                          </tr>
                        </thead>
                        <tbody>
                          {warnings.map((r) => (
                            <tr key={r.id}>
                              <td className="whitespace-nowrap">
                                {r.formDate || "—"}
                              </td>
                              <td className="whitespace-nowrap">
                                {r.instanceDate || "—"}
                              </td>
                              <td>{r.disciplineType || "—"}</td>
                              <td>{r.area}</td>
                              <td>{r.department || "—"}</td>
                              {remove && (
                                <td>
                                  <button
                                    className="btn btn-sm btn-ghost"
                                    disabled={
                                      busy || drafts.some((d) => d.id === r.id)
                                    }
                                    onClick={() => remove(r)}
                                  >
                                    Remove
                                  </button>
                                </td>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
                {history ? (
                  <EmployeePoints history={history} />
                ) : (
                  <p className="text-sm">No saved points report.</p>
                )}
              </div>
            )}
          </div>
        );
      })}
      {!visible.length && !busy && (
        <p className="p-5 text-sm">
          {people.length
            ? "No employees match this search."
            : "No saved warnings or points."}
        </p>
      )}
      <details className="px-5 py-4 border-t border-base-300 text-sm text-base-content/75">
        <summary className="cursor-pointer">
          How to import Paycom records
        </summary>
        <p className="mt-2">
          Run Connect Temco in your signed-in Paycom tab. Choose Points or
          Employee Warnings, then review and save the records here.
        </p>
      </details>
    </section>
  );
}
