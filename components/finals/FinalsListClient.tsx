"use client";

import { useExperience } from "@/components/ExperienceProvider";
import Link from "next/link";
import { useState } from "react";
import type { FinalsReportListEntry } from "@/lib/finals";

type FinalsWorkspace = { reports: FinalsReportListEntry[] };

function formatDateTime(value: string | null) {
  if (!value) return "—";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short" }).format(new Date(value));
}

export default function FinalsListClient({ initialWorkspace }: { initialWorkspace: FinalsWorkspace }) {
  const { mobile } = useExperience();
  const [reports, setReports] = useState(initialWorkspace.reports);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [loadingList, setLoadingList] = useState(false);
  const [error, setError] = useState("");

  async function reloadList(next: boolean) {
    setLoadingList(true);
    setError("");
    try {
      const res = await fetch("/api/finals?includeArchived=" + next, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Unable to load Finals.");
      setReports(data.reports);
      setIncludeArchived(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load Finals.");
    } finally {
      setLoadingList(false);
    }
  }

  if (mobile) {
    const active = reports.filter(report => !report.archivedAt);
    return <div className="space-y-3">
      <h1 className="text-2xl font-bold">Finals</h1>
      {active.length === 0 && <p>No active Finals. Create a Final on Desktop to begin.</p>}
      {active.map(report => <Link key={report.id} href={"/tools/finals/" + encodeURIComponent(report.id)}
        className="block rounded-xl border border-base-300 bg-base-100 p-4">
        <h2 className="font-bold break-words">{report.title}</h2>
        <p className="text-sm">{report.dispatchDate} · {report.summary.remainingCount} checks left</p>
        <progress className="progress progress-primary" value={report.summary.percentComplete} max={100}/>
        <div className="flex justify-between text-sm">{report.summary.completedLaneCount}/{report.summary.laneCount} lanes done
          <strong className="text-primary">Choose lane →</strong>
        </div>
        {report.skippedNoLpnCount > 0 && <p className="mt-2 text-sm">{report.skippedNoLpnCount} manifest lines to verify in lane</p>}
      </Link>)}
    </div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold mb-1">Finals</h1>
          <p className="text-base-content/70">Open a Finals Board to check route progress, review WMS status or manage missing LPNs.</p>
        </div>
        <Link href="/tools/finals/create" className="btn btn-primary">Create Final →</Link>
      </div>
      {error && <p role="alert" className="alert alert-error">{error}</p>}
      {/* Finals History List */}
      <section className="card bg-base-100 border border-base-300 shadow-sm">
        <div className="card-body p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="card-title text-lg">Finals Boards</h2>
              <p className="text-xs text-base-content/65">
                Choose a board by dispatch date. The full report and amendments are available from the board.
              </p>
            </div>
            <label className="label cursor-pointer gap-2">
              <span className="label-text text-xs">Show archived</span>
              <input
                type="checkbox"
                className="checkbox checkbox-xs"
                checked={includeArchived}
                disabled={loadingList}
                onChange={(e) => {
                  const next = e.target.checked;
                  void reloadList(next);
                }}
              />
            </label>
          </div>

          {reports.length === 0 ? (
            <div className="rounded-xl border border-dashed border-base-300 p-8 text-center text-sm text-base-content/65">
              No Finals reports yet. Create one above from a loaded Route Manifest.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {reports.map((report) => {
                const statusBadge = report.archivedAt
                  ? { label: "Archived", cls: "badge-neutral" }
                  : report.summary.completed
                    ? { label: "Completed", cls: "badge-success" }
                    : { label: "In Progress", cls: "badge-info" };
                return (
                  <Link
                    key={report.id}
                    href={`/tools/finals/${encodeURIComponent(report.id)}/board`}
                    className="block rounded-xl border border-base-300 bg-base-100 hover:border-primary hover:shadow-md transition p-4 space-y-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <h3 className="font-semibold text-base truncate">{report.title}</h3>
                          <span className={`badge badge-xs ${statusBadge.cls}`}>{statusBadge.label}</span>
                          {report.amendmentCount > 0 && (
                            <span className="badge badge-xs badge-secondary badge-outline">
                              Amended ×{report.amendmentCount}
                            </span>
                          )}
                          {report.hasNewerManifest && !report.archivedAt && (
                            <span className="badge badge-xs badge-warning">
                              Rev #{report.latestManifestRevision} available
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-base-content/65 mt-0.5">
                          Dispatch {report.dispatchDate} · Manifest Rev #{report.manifestRevision} · Created{" "}
                          {formatDateTime(report.createdAt)}
                          {report.createdBy ? ` by ${report.createdBy}` : ""}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="text-2xl font-black leading-none">{report.summary.percentComplete}%</div>
                        <div className="text-[11px] text-base-content/60 mt-0.5">
                          {report.summary.finalizedCount}/{report.summary.totalItems} checks
                        </div>
                      </div>
                    </div>

                    <progress
                      className={`progress w-full ${report.summary.completed ? "progress-success" : "progress-primary"}`}
                      value={report.summary.percentComplete}
                      max={100}
                    />

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex flex-wrap gap-1.5">
                        <span className="badge badge-xs badge-ghost">
                          {report.summary.completedLaneCount}/{report.summary.laneCount} lanes done
                        </span>
                        <span className="badge badge-xs badge-success badge-outline">
                          {report.summary.scannedCount} scanned
                        </span>
                        {report.summary.manualUiCount > 0 && (
                          <span className="badge badge-xs badge-warning">
                            {report.summary.manualUiCount} Manual (UI)
                          </span>
                        )}
                        {report.summary.remainingCount > 0 && (
                          <span className="badge badge-xs badge-outline">
                            {report.summary.remainingCount} remaining
                          </span>
                        )}
                      </div>
                      {report.completedAt && (
                        <span className="text-[11px] text-success font-medium">
                          Done {formatDateTime(report.completedAt)}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2 justify-between items-center text-sm">
                      <strong className="text-primary">Open Finals Board →</strong>
                      {report.skippedNoLpnCount > 0 && <span className="badge badge-warning">{report.skippedNoLpnCount} manifest lines to verify</span>}
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
