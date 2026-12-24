"use client";

import { ManifestCheck } from "./ManifestCheck";

import { useExperience } from "@/components/ExperienceProvider";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { useApiRelays } from "@/components/api-relay/ApiRelayProvider";
import type { FinalsReportDetail } from "@/lib/finals";
import type { FinalsItemLike } from "@/lib/finals-core";

function formatDateTime(value: string | null) {
  if (!value) return "—";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short" }).format(new Date(value));
}

function formatTime(value: string | null) {
  if (!value) return "—";
  return new Intl.DateTimeFormat(undefined, {
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date(value));
}

type StatusFilter = "all_active" | "remaining" | "finalized" | "scanned" | "manual_ui" | "removed";

export default function FinalsReportClient({
  initialReport,
  canDelete,
}: {
  initialReport: FinalsReportDetail;
  canDelete: boolean;
}) {
  const { mobile } = useExperience();
  const router = useRouter();
  const api = useApiRelays();
  const [report, setReport] = useState(initialReport);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all_active");
  const [laneFilter, setLaneFilter] = useState("ALL");
  const [search, setSearch] = useState("");
  const [selectedItem, setSelectedItem] = useState<FinalsItemLike | null>(null);
  const [manualNote, setManualNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const wmsConnection = useMemo(
    () => api.status?.connections.find((c) => c.relayId === "wms" && c.ready) ?? null,
    [api.status],
  );

  const filteredItems = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return report.items.filter((item) => {
      if (statusFilter === "removed") {
        if (item.removedInAmendment === null) return false;
      } else {
        if (item.removedInAmendment !== null) return false;
        if (statusFilter === "remaining" && item.finalizedAt) return false;
        if (statusFilter === "finalized" && !item.finalizedAt) return false;
        if (statusFilter === "scanned" && item.finalizedMethod !== "scan" && item.finalizedMethod !== "camera") return false;
        if (statusFilter === "manual_ui" && item.finalizedMethod !== "manual_ui") return false;
      }
      if (laneFilter !== "ALL" && item.lane !== laneFilter) return false;
      if (!needle) return true;
      return [
        item.lane,
        item.routeCode,
        item.lpn,
        item.customerOrderNumber,
        item.clientName,
        item.sku,
        item.description,
        item.trackingNumber,
        item.finalizedBy,
        item.manualNote,
      ].some((v) => v?.toLowerCase().includes(needle));
    });
  }, [report.items, statusFilter, laneFilter, search]);

  async function refreshReport() {
    const res = await fetch(`/api/finals/${encodeURIComponent(report.id)}`);
    const json = (await res.json()) as { ok?: boolean; report?: FinalsReportDetail };
    if (res.ok && json.ok && json.report) {
      setReport(json.report);
    }
  }

  async function handleAmend() {
    if (busy || report.archivedAt) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const res = await fetch(`/api/finals/${encodeURIComponent(report.id)}/amend`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(wmsConnection ? { connectionId: wmsConnection.id } : {}),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        changed?: boolean;
        amendment?: {
          amendmentNumber: number;
          fromManifestRevision: number;
          toManifestRevision: number;
          addedCount: number;
          removedCount: number;
          movedLaneCount: number;
        } | null;
        report?: FinalsReportDetail;
        error?: string;
      };
      if (!res.ok || !json.ok) throw new Error(json.error || "Failed to amend Finals report.");
      if (json.report) setReport(json.report);
      if (!json.changed) {
        setMessage("Already up to date with the latest manifest and inventory.");
      } else if (json.amendment) {
        setMessage(
          `Applied Amendment #${json.amendment.amendmentNumber} (Rev #${json.amendment.fromManifestRevision} → #${json.amendment.toManifestRevision}): +${json.amendment.addedCount} added, -${json.amendment.removedCount} removed, ${json.amendment.movedLaneCount} lane changes. Existing scans preserved.`,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to amend Finals report.");
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleArchive() {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const res = await fetch(`/api/finals/${encodeURIComponent(report.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ archived: !report.archivedAt }),
      });
      const json = (await res.json()) as { ok?: boolean; report?: FinalsReportDetail; error?: string };
      if (!res.ok || !json.ok || !json.report) throw new Error(json.error || "Failed to update Finals report.");
      setReport(json.report);
      setMessage(json.report.archivedAt ? "Archived Finals report." : "Restored Finals report.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update Finals report.");
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete() {
    if (busy || !canDelete) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/finals/${encodeURIComponent(report.id)}`, { method: "DELETE" });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) throw new Error(json.error || "Failed to delete Finals report.");
      router.push("/tools/finals");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete Finals report.");
      setBusy(false);
    }
  }

  async function handleManualToggle(item: FinalsItemLike, finalized: boolean) {
    if (busy || report.archivedAt) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const res = await fetch(
        `/api/finals/${encodeURIComponent(report.id)}/items/${encodeURIComponent(item.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            finalized,
            ...(finalized && manualNote.trim() ? { manualNote: manualNote.trim() } : {}),
          }),
        },
      );
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) throw new Error(json.error || "Failed to update item.");
      await refreshReport();
      setSelectedItem(null);
      setManualNote("");
      setMessage(
        finalized
          ? `Marked ${item.lpn} as Finalized (Manual UI).`
          : `Returned ${item.lpn} to Remaining.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update item.");
    } finally {
      setBusy(false);
    }
  }

  if (mobile) return <div className="space-y-3">
    <Link className="link link-primary text-sm" href="/tools/finals">← All Finals</Link>
    {!report.archivedAt && <Link className="btn btn-sm btn-outline ml-3" href={"/tools/parts?id=" + encodeURIComponent(report.id)}>Parts</Link>}
    <h1 className="text-xl font-bold break-words">{report.title}</h1>
    <p>{report.archivedAt ? "Archived" : "Choose a lane"} · {report.summary.remainingCount} checks left</p>
    {report.summary.lanes.length === 0 && <p>No lanes in this Final.</p>}
    {report.summary.lanes.map(lane =>
      <Link key={lane.lane} href={"/tools/finals/" + encodeURIComponent(report.id) + "/lanes/" + encodeURIComponent(lane.lane)}
        className="flex justify-between items-center gap-3 rounded-xl border border-base-300 bg-base-100 p-3">
        <div className="min-w-0"><h2 className="font-mono text-lg font-bold">{lane.lane}</h2>
          <span className="text-sm break-words">{lane.routes.join(", ")}</span></div>
        <div className="text-right text-sm shrink-0">
          <strong className={lane.completed ? "text-success" : "text-primary"}>{lane.completed ? "Complete" : lane.remainingCount + " left"}</strong>
          <div>{lane.finalizedCount}/{lane.totalItems} finalized</div>
        </div>
      </Link>)}
  </div>;

  const statusBadge = report.archivedAt
    ? { label: "Archived", cls: "badge-neutral" }
    : report.summary.completed
      ? { label: "Completed", cls: "badge-success" }
      : { label: "In Progress", cls: "badge-info" };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href="/tools/finals" className="link link-primary text-sm">
            ← All Finals
          </Link>
          <Link className="btn btn-sm btn-primary ml-3" href={`/tools/finals/${encodeURIComponent(report.id)}/board`}>Finals Board →</Link>
          {!report.archivedAt && <Link className="btn btn-sm btn-outline ml-3" href={"/tools/parts?id=" + encodeURIComponent(report.id)}>Parts</Link>}
          <div className="flex flex-wrap items-center gap-2 mt-1.5">
            <h1 className="text-2xl font-semibold">{report.title}</h1>
            <span className={`badge ${statusBadge.cls}`}>{statusBadge.label}</span>
            {report.amendmentCount > 0 && (
              <span className="badge badge-secondary badge-outline">Amended ×{report.amendmentCount}</span>
            )}
          </div>
          <p className="text-xs text-base-content/70 mt-1">
            Dispatch <strong>{report.dispatchDate}</strong> · Locked Manifest{" "}
            <strong>Rev #{report.manifestRevision}</strong> · Lanes via{" "}
            <strong>{report.laneSource === "wms" ? "WMS" : "Staging Rules"}</strong> · Created{" "}
            {formatDateTime(report.createdAt)}
            {report.createdBy ? ` by ${report.createdBy}` : ""}
            {report.completedAt ? ` · Completed ${formatDateTime(report.completedAt)}` : ""}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!report.archivedAt && (
            <button
              type="button"
              className={`btn btn-sm ${report.hasNewerManifest ? "btn-warning" : "btn-outline"}`}
              disabled={busy}
              onClick={() => void handleAmend()}
            >
              {report.hasNewerManifest
                ? `Amend to Manifest Rev #${report.latestManifestRevision}`
                : "Check for Amendments"}
            </button>
          )}
          <a
            href={`/api/finals/${encodeURIComponent(report.id)}/export`}
            className="btn btn-sm btn-outline"
          >
            Export CSV
          </a>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={busy}
            onClick={() => void handleToggleArchive()}
          >
            {report.archivedAt ? "Restore" : "Archive"}
          </button>
          {canDelete &&
            (confirmDelete ? (
              <div className="flex items-center gap-1">
                <button type="button" className="btn btn-sm btn-error" disabled={busy} onClick={() => void handleDelete()}>
                  Confirm Delete
                </button>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setConfirmDelete(false)}>
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="btn btn-sm btn-ghost text-error"
                onClick={() => setConfirmDelete(true)}
              >
                Delete
              </button>
            ))}
        </div>
      </div>

      {error && (
        <div role="alert" className="alert alert-error text-sm">
          <span>{error}</span>
        </div>
      )}
      {message && (
        <div role="status" className="alert alert-success text-sm">
          <span>{message}</span>
        </div>
      )}
      {report.hasNewerManifest && !report.archivedAt && (
        <div className="alert alert-warning text-sm flex flex-wrap justify-between gap-2">
          <span>
            A newer Route Manifest (<strong>Rev #{report.latestManifestRevision}</strong>) has been loaded for{" "}
            <strong>{report.dispatchDate}</strong>. This Final is currently locked to{" "}
            <strong>Rev #{report.manifestRevision}</strong>.
          </span>
          <button type="button" className="btn btn-sm btn-warning" disabled={busy} onClick={() => void handleAmend()}>
            Apply Amendment
          </button>
        </div>
      )}

      {/* Overall Status & Percentage Card */}
      <section className="card bg-base-100 border border-base-300 shadow-sm">
        <div className="card-body p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-baseline gap-3">
              <span className="text-4xl sm:text-5xl font-black leading-none">
                {report.summary.percentComplete}%
              </span>
              <div>
                <div className="text-sm font-semibold">
                  {report.summary.finalizedCount} of {report.summary.totalItems} checks complete
                </div>
                <div className="text-xs text-base-content/65">
                  {report.summary.completedLaneCount} of {report.summary.laneCount} lanes complete ·{" "}
                  {report.summary.remainingCount} remaining
                </div>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <div className="rounded-lg border border-success/40 bg-success/10 px-3 py-1.5 text-center">
                <div className="text-lg font-bold text-success leading-tight">{report.summary.scannedCount}</div>
                <div className="text-[11px] text-base-content/70">Scanned</div>
              </div>
              <div className="rounded-lg border border-warning/50 bg-warning/10 px-3 py-1.5 text-center">
                <div className="text-lg font-bold text-warning leading-tight">{report.summary.manualUiCount}</div>
                <div className="text-[11px] text-base-content/70">Manual (UI)</div>
              </div>
              <div className="rounded-lg border border-base-300 bg-base-200 px-3 py-1.5 text-center">
                <div className="text-lg font-bold leading-tight">{report.summary.remainingCount}</div>
                <div className="text-[11px] text-base-content/70">Remaining</div>
              </div>
            </div>
          </div>

          <progress
            className={`progress h-3 w-full ${report.summary.completed ? "progress-success" : "progress-primary"}`}
            value={report.summary.percentComplete}
            max={100}
          />

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-base-content/65">
            <span>
              Skipped {report.skippedServiceCount} service/accessory lines
              {report.skippedNoLpnCount > 0 ? ` · ${report.skippedNoLpnCount} manifest lines to verify` : ""}
              {report.summary.removedCount > 0 ? ` · ${report.summary.removedCount} removed by amendment` : ""}
            </span>
            {report.inventorySync && (
              <span>
                Inventory snapshot: {report.inventorySync.uniqueLpns.toLocaleString()} LPNs (
                {formatDateTime(report.inventorySync.createdAt)})
              </span>
            )}
          </div>
        </div>
      </section>

      {/* Available Lanes Grid */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold">Lanes ({report.summary.lanes.length})</h2>
            <p className="text-xs text-base-content/65">
              Open a lane to review items or mark them finalized.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
          {report.summary.lanes.map((lane) => (
            <Link
              key={lane.lane}
              href={`/tools/finals/${encodeURIComponent(report.id)}/lanes/${encodeURIComponent(lane.lane)}`}
              className={`block rounded-xl border p-4 transition hover:shadow-md ${
                lane.completed
                  ? "border-success/50 bg-success/5 hover:border-success"
                  : lane.finalizedCount > 0
                    ? "border-primary/40 bg-base-100 hover:border-primary"
                    : "border-base-300 bg-base-100 hover:border-primary"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-mono font-bold text-lg leading-tight">{lane.lane}</div>
                  <div className="text-xs font-medium text-base-content/80 truncate">
                    {lane.routes.join(", ")}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div
                    className={`text-2xl font-black leading-none ${
                      lane.completed ? "text-success" : ""
                    }`}
                  >
                    {lane.percentComplete}%
                  </div>
                  <div className="text-[11px] text-base-content/60 mt-0.5">
                    {lane.finalizedCount}/{lane.totalItems}
                  </div>
                </div>
              </div>

              {lane.drivers.length > 0 && (
                <div className="text-[11px] text-base-content/60 truncate mt-1" title={lane.drivers.join(", ")}>
                  {lane.drivers[0]}
                </div>
              )}

              <progress
                className={`progress w-full mt-2.5 ${lane.completed ? "progress-success" : "progress-primary"}`}
                value={lane.percentComplete}
                max={100}
              />

              <div className="flex flex-wrap items-center justify-between gap-1 mt-2 text-[11px]">
                <div className="flex flex-wrap gap-1">
                  {lane.completed ? (
                    <span className="badge badge-xs badge-success">Complete</span>
                  ) : (
                    <span className="badge badge-xs badge-ghost">{lane.remainingCount} left</span>
                  )}
                  {lane.manualUiCount > 0 && (
                    <span className="badge badge-xs badge-warning">{lane.manualUiCount} Manual UI</span>
                  )}
                </div>
                {lane.lastFinalizedAt && (
                  <span className="text-base-content/55">{formatTime(lane.lastFinalizedAt)}</span>
                )}
              </div>
            </Link>
          ))}
        </div>
      </section>

      {/* Full Finals Report Table */}
      <section className="card bg-base-100 border border-base-300 shadow-sm">
        <div className="card-body p-4 space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="card-title text-lg">Final Report Items</h2>
              <p className="text-xs text-base-content/65">
                Showing {filteredItems.length} item(s). Items marked manually in the UI are highlighted in amber.
                Tap any active row to view details or toggle status.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Filter by status"
                className="select select-bordered select-xs"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
              >
                <option value="all_active">All Active ({report.summary.totalItems})</option>
                <option value="remaining">Remaining ({report.summary.remainingCount})</option>
                <option value="finalized">Finalized ({report.summary.finalizedCount})</option>
                <option value="scanned">Scanned Only ({report.summary.scannedCount})</option>
                <option value="manual_ui">Manual UI Only ({report.summary.manualUiCount})</option>
                {report.summary.removedCount > 0 && (
                  <option value="removed">Removed by Amendment ({report.summary.removedCount})</option>
                )}
              </select>

              <select
                aria-label="Filter by lane"
                className="select select-bordered select-xs"
                value={laneFilter}
                onChange={(e) => setLaneFilter(e.target.value)}
              >
                <option value="ALL">All Lanes</option>
                {report.summary.lanes.map((l) => (
                  <option key={l.lane} value={l.lane}>
                    {l.lane} ({l.routes.join(",")}) — {l.percentComplete}%
                  </option>
                ))}
              </select>

              <input
                type="search"
                className="input input-bordered input-xs w-48"
                placeholder="Search LPN, order, SKU…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          </div>

          <div className="overflow-x-auto max-h-[60vh] border border-base-200 rounded-xl">
            <table className="table table-xs table-pin-rows">
              <thead>
                <tr>
                  <th>Lane</th>
                  <th>Route</th>
                  <th>Stop</th>
                  <th>LPN</th>
                  <th>Order</th>
                  <th>Client</th>
                  <th>Item</th>
                  <th>Status / Method</th>
                  <th>Finalized At</th>
                  <th>By</th>
                </tr>
              </thead>
              <tbody>
                {filteredItems.map((item) => {
                  if (item.manifestCheck) return <tr key={item.id}>
                    <td>{item.lane}</td><td colSpan={9}><ManifestCheck id={report.id} item={item} archived={!!report.archivedAt}/></td>
                  </tr>;
                  const isRemoved = item.removedInAmendment !== null;
                  return (
                    <tr
                      key={item.id}
                      className={`${
                        isRemoved
                          ? "opacity-55 line-through"
                          : "cursor-pointer hover:bg-base-200"
                      } ${item.finalizedMethod === "manual_ui" && !isRemoved ? "bg-warning/5" : ""}`}
                      onClick={() => {
                        if (isRemoved) return;
                        setSelectedItem(item);
                        setManualNote(item.manualNote || "");
                      }}
                    >
                      <td className="font-mono font-semibold whitespace-nowrap">{item.lane}</td>
                      <td className="font-mono">{item.routeCode}</td>
                      <td>{item.stopNumber}</td>
                      <td className="font-mono font-semibold whitespace-nowrap">
                        {item.lpn}
                        {item.addedInAmendment > 0 && (
                          <span className="badge badge-xs badge-secondary badge-outline ml-1">
                            +A{item.addedInAmendment}
                          </span>
                        )}
                      </td>
                      <td className="font-mono">{item.customerOrderNumber}</td>
                      <td className="max-w-36 truncate" title={item.clientName}>
                        {item.clientName}
                      </td>
                      <td className="min-w-52">
                        <div className="font-mono text-[11px] text-base-content/70">{item.sku}</div>
                        <div className="truncate max-w-xs" title={item.description}>
                          {item.description}
                        </div>
                      </td>
                      <td className="whitespace-nowrap">
                        {isRemoved ? (
                          <span className="badge badge-xs badge-error badge-outline">
                            Removed A{item.removedInAmendment}
                          </span>
                        ) : item.finalizedMethod === "manual_ui" ? (
                          <span className="badge badge-xs badge-warning" title={item.manualNote || "Marked via UI"}>
                            Manual (UI)
                          </span>
                        ) : item.finalizedMethod === "camera" ? (
                          <span className="badge badge-sm badge-info">Camera OCR</span>
                        ) : item.finalizedMethod === "scan" ? (
                          <span className="badge badge-xs badge-success">Scanned</span>
                        ) : (
                          <span className="badge badge-xs badge-ghost">Remaining</span>
                        )}
                        {item.manualNote && !isRemoved && (
                          <div className="text-[10px] text-warning-content/80 truncate max-w-32" title={item.manualNote}>
                            {item.manualNote}
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap font-mono text-[11px]">
                        {formatTime(item.finalizedAt)}
                      </td>
                      <td className="whitespace-nowrap text-[11px]">{item.finalizedBy || "—"}</td>
                    </tr>
                  );
                })}
                {filteredItems.length === 0 && (
                  <tr>
                    <td colSpan={10} className="text-center py-6 text-base-content/60">
                      No items match the current filters.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Amendment History */}
      {report.amendments.length > 0 && (
        <section className="card bg-base-100 border border-base-300 shadow-sm">
          <div className="card-body p-4 space-y-2">
            <h2 className="card-title text-base">Amendment History</h2>
            <div className="overflow-x-auto">
              <table className="table table-xs">
                <thead>
                  <tr>
                    <th>Amendment</th>
                    <th>Manifest Rev</th>
                    <th>Added</th>
                    <th>Removed</th>
                    <th>Lane Moves</th>
                    <th>By</th>
                    <th>Applied At</th>
                  </tr>
                </thead>
                <tbody>
                  {report.amendments.map((a) => (
                    <tr key={a.id}>
                      <td className="font-semibold">#{a.amendmentNumber}</td>
                      <td>
                        Rev #{a.fromManifestRevision} → Rev #{a.toManifestRevision}
                      </td>
                      <td className="text-success font-semibold">+{a.addedCount}</td>
                      <td className="text-error font-semibold">-{a.removedCount}</td>
                      <td>{a.movedLaneCount}</td>
                      <td>{a.createdBy || "—"}</td>
                      <td>{formatDateTime(a.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {/* Tap-to-Finalize / Detail Modal */}
      {selectedItem && (
        <div
          className="fixed inset-0 z-50 bg-black/60 p-4 grid place-items-center"
          onClick={() => setSelectedItem(null)}
        >
          <div
            className="card bg-base-100 w-full max-w-lg shadow-2xl border border-base-300"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="card-body p-5 space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-xs uppercase text-base-content/60">
                    {selectedItem.lane} · {selectedItem.routeCode} · Stop #{selectedItem.stopNumber}
                  </div>
                  <h3 className="text-xl font-mono font-bold">{selectedItem.lpn}</h3>
                </div>
                <button type="button" className="btn btn-xs btn-ghost" onClick={() => setSelectedItem(null)}>
                  ✕
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <div className="text-base-content/60">Order</div>
                  <div className="font-mono font-semibold">{selectedItem.customerOrderNumber}</div>
                </div>
                <div>
                  <div className="text-base-content/60">Client</div>
                  <div className="font-semibold">{selectedItem.clientName}</div>
                </div>
                <div>
                  <div className="text-base-content/60">SKU</div>
                  <div className="font-mono">{selectedItem.sku}</div>
                </div>
                <div>
                  <div className="text-base-content/60">WMS Status</div>
                  <div>{selectedItem.inventoryStatus || "—"}</div>
                </div>
                <div className="col-span-2">
                  <div className="text-base-content/60">Description</div>
                  <div className="font-medium">{selectedItem.description}</div>
                </div>
                {selectedItem.finalizedAt && (
                  <>
                    <div>
                      <div className="text-base-content/60">Finalized At</div>
                      <div className="font-mono font-semibold">{formatDateTime(selectedItem.finalizedAt)}</div>
                    </div>
                    <div>
                      <div className="text-base-content/60">Method / By</div>
                      <div>
                        <span
                          className={`badge badge-xs mr-1 ${
                            selectedItem.finalizedMethod === "manual_ui" ? "badge-warning" : "badge-success"
                          }`}
                        >
                          {selectedItem.finalizedMethod === "manual_ui" ? "Manual (UI)" : selectedItem.finalizedMethod === "camera" ? "Camera OCR" : "Scanned"}
                        </span>
                        {selectedItem.finalizedBy || ""}
                      </div>
                    </div>
                  </>
                )}
              </div>

              {!report.archivedAt &&
                (selectedItem.finalizedAt ? (
                  <div className="flex flex-wrap justify-between items-center gap-2 pt-2 border-t border-base-200">
                    <button
                      type="button"
                      className="btn btn-sm btn-outline btn-error"
                      disabled={busy}
                      onClick={() => void handleManualToggle(selectedItem, false)}
                    >
                      Unmark / Return to Remaining
                    </button>
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => setSelectedItem(null)}>
                      Close
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3 pt-2 border-t border-base-200">
                    <label className="form-control">
                      <span className="label-text text-xs mb-1">Optional Note (shown on report for Manual UI)</span>
                      <input
                        type="text"
                        className="input input-bordered input-sm w-full"
                        placeholder="e.g. Barcode damaged, verified visually"
                        value={manualNote}
                        onChange={(e) => setManualNote(e.target.value)}
                        maxLength={300}
                      />
                    </label>
                    <div className="flex flex-wrap justify-end gap-2">
                      <button type="button" className="btn btn-sm btn-ghost" onClick={() => setSelectedItem(null)}>
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-warning"
                        disabled={busy}
                        onClick={() => void handleManualToggle(selectedItem, true)}
                      >
                        {busy ? "Saving…" : "Mark Finalized (Manual UI)"}
                      </button>
                    </div>
                  </div>
                ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
