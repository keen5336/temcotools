"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  canVerifyWarning,
  missingWarningFields,
  setAllVerified,
  scanWarnings,
  ScanInterrupted,
  type Saved,
  type Draft,
  type ResponseData,
} from "@/lib/warning-scan";

import { EmployeePoints, PointsReview, pointsLabel } from "./EmployeePoints";
import type { PointHistory, PointReport } from "@/lib/employee-points";

const endpoint = "/api/admin/employee-warnings";
const paycom = "https://www.paycomonline.net";

async function request(method = "GET", data?: object) {
  const response = await fetch(endpoint, {
    method,
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (response.status === 400)
    throw Error("Check the discipline type, area, department and dates on the selected rows.");
  if (response.status === 409) throw Error("A saved warning changed during review. Scan again.");
  if (!response.ok)
    throw Error("Could not access Employee Warnings. Check your TemcoTools session and the entered fields.");
  return response.json();
}

function bridge(port: MessagePort) {
  let receive: ((data: ResponseData) => void) | undefined;
  port.onmessage = (e) => receive?.(e.data);
  return {
    ask(message: object) {
      return new Promise<ResponseData>((resolve, reject) => {
        const timer = setTimeout(() => {
          receive = undefined;
          port.close();
          reject(new ScanInterrupted("Connection timed out. Reopen Employee Warnings from Paycom."));
        }, 80000);
        receive = (data) => {
          clearTimeout(timer);
          receive = undefined;
          if (data.type === "disconnected" || data.fatal)
            reject(new ScanInterrupted(data.error || "Paycom disconnected."));
          else if (data.error) reject(Error(data.error));
          else resolve(data);
        };
        port.postMessage(message);
      });
    },
    close() {
      receive?.({ type: "disconnected" });
      port.close();
    },
  };
}

function WarningPdf({ source }: { source: Blob }) {
  const link = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(source);
    if (link.current) link.current.href = url;
    return () => URL.revokeObjectURL(url);
  }, [source]);
  return (
    <a ref={link} target="_blank" rel="noopener noreferrer" className="btn btn-sm btn-outline">
      Open PDF ↗
    </a>
  );
}

export default function EmployeeWarnings({ admin }: { admin: boolean }) {
  const [rows, setRows] = useState<Saved[]>([]);
  const [histories, setHistories] = useState<PointHistory[]>([]);
  const [report, setReport] = useState<PointReport | null>(null);
  const pointsByCode = new Map(histories.map((history) => [history.employeeCode, history]));
  const [connected, setConnected] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [issues, setIssues] = useState<string[]>([]);
  const stop = useRef(false);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [query, search] = useState("");
  const [busy, setBusy] = useState(true);
  const [message, say] = useState("Opening lookup…");
  const [problem, warn] = useState("");
  const channel = useRef<ReturnType<typeof bridge> | null>(null);
  useEffect(() => {
    let active = true;
    let pointsPort: MessagePort | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function open() {
      try {
        const saved = await request();
        if (!active) return;
        setRows(saved.rows);
        setHistories(saved.points ?? []);
        if (location.hash === "#points" && window.opener) {
          const { port1, port2 } = new MessageChannel();
          pointsPort = port1;
          say("Waiting for the Paycom report…");
          timer = setTimeout(() => {
            port1.close();
            say("Reopen the report from Points in Paycom.");
          }, 15000);
          port1.onmessage = ({ data }) => {
            clearTimeout(timer);
            port1.close();
            if (!active) return;
            setReport(data);
            say("");
          };
          window.opener.postMessage({ type: "temco-points-ready" }, paycom, [port2]);
          return;
        }
        if (location.hash !== "#paycom" || !window.opener) {
          say("To import, run Connect Temco in Paycom and choose Employee Warnings or Points.");
          return;
        }
        const { port1, port2 } = new MessageChannel();
        const link = bridge(port1);
        channel.current = link;
        window.opener.postMessage({ type: "temco-warnings-ready" }, paycom, [port2]);
        setConnected(true);
        say("Leave the Paycom tab open during the scan.");
      } catch (e) {
        if (active) {
          say("");
          warn((e as Error).message);
        }
      } finally {
        if (active) setBusy(false);
      }
    }
    void open();
    return () => {
      active = false;
      clearTimeout(timer);
      pointsPort?.close();
      channel.current?.close();
      channel.current = null;
    };
  }, []);

  async function savePoints() {
    if (!report || busy) return;
    setBusy(true);
    warn("");
    try {
      const result = await fetch("/api/admin/employee-points", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(report),
      });
      const body = await result.json();
      if (!result.ok) throw Error(body.error || "Could not save points.");
      setReport(null);
      say("Saved points history for " + body.count + " employees.");
      setHistories((await request()).points);
    } catch (error) {
      warn((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function load() {
    const link = channel.current;
    if (!link || busy || drafts.length) return;
    stop.current = false;
    setBusy(true);
    warn("");
    setIssues([]);
    setProgress({ done: 0, total: 0 });
    say("Loading active employees…");
    try {
      const saved = await request();
      if (channel.current !== link) return;
      setRows(saved.rows);
      const result = await scanWarnings({
        ask: link.ask,
        rows: saved.rows,
        stopped: () => stop.current || channel.current !== link,
        progress: (text, done, total) => {
          say(text);
          setProgress({ done, total });
        },
      });
      if (channel.current !== link) return;
      setDrafts(result.drafts);
      setIssues(result.issues);
      warn(result.interruption);
      say(
        (stop.current ? "Stopped · " : "") +
          result.checked +
          " of " +
          result.total +
          " employee lists checked · " +
          result.found +
          " warnings found · " +
          result.unchanged +
          " unchanged · " +
          result.drafts.length +
          " to review",
      );
    } catch (e) {
      warn((e as Error).message);
      say("");
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }
  const eligible = drafts.filter(canVerifyWarning);
  const chosen = eligible.filter((row) => row.checked);
  const incomplete = drafts.length - eligible.length;
  const manualChecks = eligible.filter((row) => !row.verifiedCode).length;
  function edit(id: string, update: Partial<Draft>) {
    setDrafts((all) => all.map((d) => (d.id === id ? { ...d, ...update } : d)));
  }
  async function save() {
    setBusy(true);
    warn("");
    try {
      let saved = 0;
      for (let i = 0; i < chosen.length; i += 100) {
        const payload = chosen
          .slice(i, i + 100)
          .map(
            ({
              id,
              revision,
              previousRevision,
              employeeCode,
              employeeName,
              disciplineType,
              area,
              department,
              formDate,
              instanceDate,
            }) => ({
              id,
              revision,
              previousRevision,
              employeeCode,
              employeeName,
              disciplineType,
              area,
              department: department?.trim() || null,
              formDate,
              instanceDate,
            }),
          );
        const { count } = await request("POST", { rows: payload });
        saved += count;
        const ids = new Set(payload.map((r) => r.id));
        setDrafts((all) => all.filter((r) => !ids.has(r.id)));
        setRows((await request()).rows);
        say(
          saved + " saved to Paycom records in TemcoTools · " + (Math.min(i + 100, chosen.length) - saved) + " already saved",
        );
      }
    } catch (e) {
      warn((e as Error).message + " Refresh to verify before trying again.");
    } finally {
      setBusy(false);
    }
  }
  async function remove(row: Saved) {
    if (!confirm("Remove this warning from the Temco lookup? Paycom will keep the original.")) return;
    setBusy(true);
    warn("");
    try {
      await request("DELETE", { id: row.id });
      setRows(rows.filter((r) => r.id !== row.id));
      say("Removed from lookup.");
    } catch (e) {
      warn((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const term = query.trim().toLowerCase();
  const matchingPoints = histories.filter((h) =>
    [h.employeeName, h.employeeCode, ...h.events.flatMap((e) => [e.date, e.kind])]
      .join(" ")
      .toLowerCase()
      .includes(term),
  );
  const matches = rows.filter((r) =>
    [r.employeeCode, r.employeeName, r.disciplineType, r.area, r.department, r.formDate, r.instanceDate]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const employees = new Map<
    string,
    { name: string; warnings: Saved[]; types: Map<string, number>; areas: Map<string, number> }
  >();
  for (const h of matchingPoints)
    employees.set(h.employeeCode, { name: h.employeeName, warnings: [], types: new Map(), areas: new Map() });
  for (const row of matches) {
    const group = employees.get(row.employeeCode) ?? {
      name: row.employeeName,
      warnings: [] as Saved[],
      types: new Map<string, number>(),
      areas: new Map<string, number>(),
    };
    group.warnings.push(row);
    if (row.disciplineType) group.types.set(row.disciplineType, (group.types.get(row.disciplineType) ?? 0) + 1);
    group.areas.set(row.area, (group.areas.get(row.area) ?? 0) + 1);
    employees.set(row.employeeCode, group);
  }
  return (
    <div className="space-y-5">
      <div>
        <div className="text-sm font-semibold text-primary">Confidential · {admin ? "Administrator" : "Driver Manager"}</div>
        <h1 className="text-3xl font-bold">Paycom records</h1>
        <Link className="btn btn-primary btn-sm mt-3" href="/admin/disciplinary-cases">Review disciplinary cases</Link>
      </div>
      {report && (
        <PointsReview
          report={report}
          existing={pointsByCode}
          busy={busy}
          save={savePoints}
          cancel={() => {
            setReport(null);
            say("Report discarded.");
          }}
        />
      )}
      {connected && (
        <div className="bg-base-100 rounded-box p-4 space-y-3">
          <div className="flex gap-3 flex-wrap items-center">
            {progress ? (
              <>
                <button
                  className="btn btn-outline"
                  onClick={() => {
                    stop.current = true;
                    say("Stopping after the current request…");
                  }}
                >
                  Stop scan
                </button>
                {!!progress.total && (
                  <>
                    <progress
                      className="progress progress-primary w-48"
                      value={progress.done}
                      max={progress.total}
                    />
                    <span>
                      {progress.done} / {progress.total}
                    </span>
                  </>
                )}
              </>
            ) : (
              <button className="btn btn-primary" disabled={busy || !!drafts.length} onClick={load}>
                Scan active employees
              </button>
            )}
          </div>
          <p className="text-sm">
            PDFs stay in your browser. Save selected adds verified rows to the TemcoTools lookup.
          </p>
          <a className="link link-primary inline-block" href="#saved-warnings">
            View saved warnings ({rows.length})
          </a>
        </div>
      )}
      {!!issues.length && (
        <details className="rounded-box p-3 bg-base-200">
          <summary className="cursor-pointer font-semibold">{issues.length} checks need attention</summary>
          <ul>
            {issues.map((issue, i) => (
              <li key={i}>{issue}</li>
            ))}
          </ul>
        </details>
      )}
      <div role="status">{message}</div>
      {problem && (
        <p role="alert" className="alert alert-warning">
          {problem}
        </p>
      )}
      {!!drafts.length && (
        <fieldset disabled={busy} className="bg-base-100 p-5 rounded-box space-y-4">
          <div className="sticky top-0 z-10 bg-base-100 py-2 space-y-2 border-b border-base-300">
            <div className="flex flex-wrap gap-2 items-center">
              <h2 className="text-lg font-bold mr-auto">Review warnings ({drafts.length})</h2>
              <button
                type="button"
                className="btn btn-outline"
                disabled={chosen.length === eligible.length}
                onClick={() => setDrafts((all) => setAllVerified(all, true))}
              >
                Verify all
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={!chosen.length}
                onClick={() => setDrafts((all) => setAllVerified(all, false))}
              >
                Clear selection
              </button>
              <button type="button" className="btn btn-primary" disabled={!chosen.length} onClick={save}>
                Save selected ({chosen.length})
              </button>
            </div>
            <p className="text-sm" aria-live="polite">
              {chosen.length} of {eligible.length} eligible selected
              {incomplete > 0 && " · " + incomplete + " incomplete"}
              {manualChecks > 0 && " · Check employee identity manually for " + manualChecks}
            </p>
          </div>
          <datalist id="discipline-types">
            <option value="COACHING / DOCUMENT" />
            <option value="WRITTEN WARNING" />
            <option value="WRITTEN FINAL" />
          </datalist>
          {drafts.map((d, i) => (
            <div key={d.id} className="border-t border-base-300 pt-3 space-y-2">
              <div className="font-semibold">
                {d.employeeName} ({d.employeeCode}){" "}
                <span className="badge">{d.previousRevision ? "Updated" : "New"}</span>
              </div>
              {d.previousRevision &&
                rows
                  .filter((r) => r.id === d.id)
                  .map((r) => (
                    <p key={r.id} className="text-sm">
                      Previously saved · {r.disciplineType || "—"} · {r.area}
                    </p>
                  ))}
              <div className="text-sm">
                {d.modified ? "Modified " + d.modified : "Warning " + (i + 1)} ·{" "}
                {d.verifiedCode ? "Employee code matched" : "Verify employee manually"}
              </div>
              {d.source && <WarningPdf source={d.source} />}
              {!canVerifyWarning(d) && (
                <p className="text-warning text-sm">
                  {!d.hasText && "No readable PDF text. "}
                  Enter {missingWarningFields(d).join(" and ")} from the warning form to verify this row.
                </p>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                <label>
                  Discipline Type
                  <input
                    className="input w-full"
                    list="discipline-types"
                    autoComplete="off"
                    maxLength={240}
                    value={d.disciplineType}
                    onChange={(e) => edit(d.id, { disciplineType: e.target.value, checked: false })}
                  />
                </label>
                <label className="sm:col-span-2">
                  Area
                  <textarea
                    className="textarea w-full min-h-10"
                    rows={d.area.length > 55 ? 2 : 1}
                    maxLength={240}
                    value={d.area}
                    onChange={(e) => edit(d.id, { area: e.target.value.replace(/[\r\n]+/g, " "), checked: false })}
                  />
                </label>
                <label>
                  EE Department
                  <input
                    className="input w-full"
                    maxLength={240}
                    value={d.department ?? ""}
                    onChange={(e) => edit(d.id, { department: e.target.value || null, checked: false })}
                  />
                </label>
                <label>
                  Form Date
                  <input
                    type="date"
                    className="input w-full"
                    value={d.formDate ?? ""}
                    onChange={(e) => edit(d.id, { formDate: e.target.value || null, checked: false })}
                  />
                </label>
                <label>
                  Date of Instance
                  <input
                    type="date"
                    className="input w-full"
                    value={d.instanceDate ?? ""}
                    onChange={(e) => edit(d.id, { instanceDate: e.target.value || null, checked: false })}
                  />
                </label>
                <label className="flex gap-2 py-2 items-center">
                  <input
                    type="checkbox"
                    className="checkbox checkbox-primary"
                    checked={d.checked}
                    disabled={!canVerifyWarning(d)}
                    onChange={(e) => edit(d.id, { checked: e.target.checked })}
                  />
                  Verified
                </label>
              </div>
            </div>
          ))}
          <div className="flex gap-3">
            <button
              className="btn btn-ghost"
              onClick={() => {
                if (!confirm("Discard all remaining unsaved warnings?")) return;
                setDrafts([]);
                say("Review cleared.");
              }}
            >
              Discard remaining
            </button>
          </div>
        </fieldset>
      )}
      <section id="saved-warnings" className="rounded-box bg-base-100 p-4 scroll-mt-4">
        <div className="flex gap-4 flex-wrap items-center justify-between mb-4">
          <h2 className="font-bold text-xl">Saved warnings ({matches.length})</h2>
          {histories.length > 0 && (
            <span className="text-sm">
              Points for {matchingPoints.length} employees · Past year as of each report
            </span>
          )}
          <input
            type="search"
            className="input"
            autoComplete="off"
            aria-label="Search saved warnings"
            placeholder="Employee, exception, type, area or date"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </div>
        {Array.from(employees)
          .sort(([, a], [, b]) => a.name.localeCompare(b.name))
          .map(([code, group]) => {
            const history = pointsByCode.get(code);
            return (
              <details key={code} className="border-t border-base-300 py-3">
                <summary className="cursor-pointer">
                  <span className="font-bold">
                    {group.name} ({code}) · {group.warnings.length}{" "}
                    {group.warnings.length === 1 ? "warning" : "warnings"}
                  </span>
                  {history && (
                    <span className="badge badge-outline ml-2">
                      {pointsLabel(history.total)} · through {history.throughDate}
                    </span>
                  )}
                  <span className="flex flex-wrap gap-2 mt-2">
                    {Array.from(group.types, ([type, count]) => (
                      <span key={type} className="badge badge-primary h-auto whitespace-normal text-xs py-1">
                        {type} × {count}
                      </span>
                    ))}
                    {Array.from(group.areas, ([area, count]) => (
                      <span key={area} className="badge badge-outline h-auto whitespace-normal text-xs py-1">
                        {area} × {count}
                      </span>
                    ))}
                  </span>
                </summary>
                {history && <EmployeePoints history={history} />}
                {group.warnings.length > 0 && (
                  <div className="overflow-auto mt-2">
                    <table className="table table-sm">
                      <thead>
                        <tr>
                          <th>Form Date</th>
                          <th>Date of Instance</th>
                          <th>EE Department</th>
                          <th>Discipline Type</th>
                          <th>Area</th>
                          {admin && <th />}
                        </tr>
                      </thead>
                      <tbody>
                        {group.warnings
                          .sort((a, b) => (b.formDate ?? "").localeCompare(a.formDate ?? ""))
                          .map((r) => (
                            <tr key={r.id}>
                              <td className="whitespace-nowrap">{r.formDate || "—"}</td>
                              <td className="whitespace-nowrap">{r.instanceDate || "—"}</td>
                              <td>{r.department || "—"}</td>
                              <td>{r.disciplineType || "—"}</td>
                              <td>{r.area}</td>
                              {admin && <td>
                                <button
                                  className="btn btn-sm btn-ghost"
                                  disabled={busy || drafts.some((d) => d.id === r.id)}
                                  onClick={() => remove(r)}
                                >
                                  Remove
                                </button>
                              </td>}
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </details>
            );
          })}
        {!employees.size && !busy && (
          <p className="p-3 text-sm">
            {rows.length || histories.length ? "No matches." : "No saved warnings or points."}
          </p>
        )}
      </section>
    </div>
  );
}
