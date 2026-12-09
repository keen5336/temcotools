"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { useApiRelays } from "@/components/api-relay/ApiRelayProvider";
import type { FinalsReportListEntry } from "@/lib/finals";
import { warehouseCalendarDay } from "@/lib/pick-waves-manifest-core";

type ManifestDateOption = {
  manifestDate: string;
  latestRevision: number;
  routeCount: number;
  latestCreatedAt: string;
};

type InventorySyncInfo = {
  id: string;
  filename: string;
  uniqueLpns: number;
  createdAt: string;
  syncedBy: string | null;
} | null;

type FinalsWorkspace = {
  reports: FinalsReportListEntry[];
  manifestDates: ManifestDateOption[];
  latestInventorySync: InventorySyncInfo;
};

function formatDateTime(value: string | null) {
  if (!value) return "—";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short" }).format(new Date(value));
}

export default function FinalsListClient({ initialWorkspace }: { initialWorkspace: FinalsWorkspace }) {
  const router = useRouter();
  const api = useApiRelays();
  const [reports, setReports] = useState(initialWorkspace.reports);
  const [inventorySync, setInventorySync] = useState(initialWorkspace.latestInventorySync);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [dispatchDate, setDispatchDate] = useState(
    initialWorkspace.manifestDates[0]?.manifestDate || warehouseCalendarDay(new Date()),
  );
  const [title, setTitle] = useState("");
  const [creating, setCreating] = useState(false);
  const [syncingInv, setSyncingInv] = useState(false);
  const [loadingList, setLoadingList] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const wmsConnection = useMemo(
    () => api.status?.connections.find((c) => c.relayId === "wms" && c.ready) ?? null,
    [api.status],
  );

  const selectedManifestMeta = useMemo(
    () => initialWorkspace.manifestDates.find((d) => d.manifestDate === dispatchDate) ?? null,
    [initialWorkspace.manifestDates, dispatchDate],
  );

  async function reloadList(nextIncludeArchived: boolean) {
    setLoadingList(true);
    try {
      const res = await fetch(`/api/finals?includeArchived=${nextIncludeArchived ? "true" : "false"}`);
      const json = (await res.json()) as {
        ok?: boolean;
        reports?: FinalsReportListEntry[];
        latestInventorySync?: InventorySyncInfo;
      };
      if (res.ok && json.ok && json.reports) {
        setReports(json.reports);
        if (json.latestInventorySync !== undefined) setInventorySync(json.latestInventorySync);
      }
    } finally {
      setLoadingList(false);
    }
  }

  async function handleUpdateInventory() {
    if (!wmsConnection || syncingInv) return;
    setSyncingInv(true);
    setError("");
    setMessage("");
    try {
      const res = await fetch("/api/wms-inventory/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId: wmsConnection.id }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; uniqueLpns?: number };
      if (!res.ok || !json.ok) throw new Error(json.error || "Inventory sync failed.");
      setMessage(`WMS Inventory synced (${(json.uniqueLpns ?? 0).toLocaleString()} unique LPNs).`);
      await reloadList(includeArchived);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to sync WMS Inventory.");
    } finally {
      setSyncingInv(false);
    }
  }

  async function handleCreateFinal(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dispatchDate || creating) return;
    setCreating(true);
    setError("");
    setMessage("");
    try {
      const res = await fetch("/api/finals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dispatchDate,
          ...(title.trim() ? { title: title.trim() } : {}),
          ...(wmsConnection ? { connectionId: wmsConnection.id } : {}),
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; report?: { id: string } };
      if (!res.ok || !json.ok || !json.report) {
        throw new Error(json.error || "Unable to create Finals report.");
      }
      router.push(`/tools/finals/${encodeURIComponent(json.report.id)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to create Finals report.");
      setCreating(false);
    }
  }

  return (
    <div className="space-y-6">
      {error && (
        <div role="alert" className="alert alert-error">
          <span>{error}</span>
        </div>
      )}
      {message && (
        <div role="status" className="alert alert-success">
          <span>{message}</span>
        </div>
      )}

      {/* Create Final Card */}
      <section className="card bg-base-100 border border-base-300 shadow-sm">
        <div className="card-body p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="card-title text-lg">Create Daily Final</h2>
              <p className="text-xs text-base-content/70 mt-0.5">
                Locks in the latest Route Manifest for the selected day, merges WMS Inventory LPNs (skipping parts &amp; service codes), and maps lanes from{" "}
                <strong>{wmsConnection ? "Live WMS + Staging Rules" : "Saved Staging Lanes Rules"}</strong>.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="text-xs text-right text-base-content/70">
                {inventorySync ? (
                  <>
                    <div>
                      Inventory: <strong>{inventorySync.uniqueLpns.toLocaleString()}</strong> LPNs
                    </div>
                    <div>Updated {formatDateTime(inventorySync.createdAt)}</div>
                  </>
                ) : (
                  <span className="text-error font-medium">Inventory not synced yet</span>
                )}
              </div>
              {wmsConnection ? (
                <button
                  type="button"
                  className="btn btn-sm btn-outline"
                  disabled={syncingInv || creating}
                  onClick={() => void handleUpdateInventory()}
                >
                  {syncingInv ? "Syncing…" : "Update Inventory"}
                </button>
              ) : (
                <Link href="/tools/inventory" className="btn btn-sm btn-ghost">
                  Inventory Manager
                </Link>
              )}
            </div>
          </div>

          {initialWorkspace.manifestDates.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-base-content/60">Loaded manifests:</span>
              {initialWorkspace.manifestDates.slice(0, 7).map((d) => (
                <button
                  key={d.manifestDate}
                  type="button"
                  className={`btn btn-xs ${dispatchDate === d.manifestDate ? "btn-primary" : "btn-ghost border border-base-300"}`}
                  onClick={() => setDispatchDate(d.manifestDate)}
                >
                  {d.manifestDate} (Rev #{d.latestRevision} · {d.routeCount} rts)
                </button>
              ))}
            </div>
          )}

          <form onSubmit={(e) => void handleCreateFinal(e)} className="flex flex-wrap items-end gap-3">
            <label className="form-control">
              <span className="label-text text-xs mb-1">Dispatch Date</span>
              <input
                type="date"
                className="input input-bordered input-sm"
                value={dispatchDate}
                onChange={(e) => setDispatchDate(e.target.value)}
                required
              />
            </label>

            <label className="form-control flex-1 min-w-52">
              <span className="label-text text-xs mb-1">Title (optional)</span>
              <input
                type="text"
                className="input input-bordered input-sm w-full"
                placeholder={`${dispatchDate || "YYYY-MM-DD"} Final`}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={120}
              />
            </label>

            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={creating || !dispatchDate || !selectedManifestMeta || !inventorySync}
            >
              {creating ? "Creating Final…" : "Create Final"}
            </button>
          </form>

          {!selectedManifestMeta && dispatchDate && (
            <div className="alert alert-warning py-2 text-xs">
              <span>
                No Route Manifest is loaded for <strong>{dispatchDate}</strong> yet. Load it in Route Planner using{" "}
                <strong>Connect Temco → Load Manifest</strong>, or pick one of the loaded manifest dates above.
              </span>
            </div>
          )}
        </div>
      </section>

      {/* Finals History List */}
      <section className="card bg-base-100 border border-base-300 shadow-sm">
        <div className="card-body p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="card-title text-lg">Finals Reports</h2>
              <p className="text-xs text-base-content/65">
                Click any Final to inspect lane progress, scan items in lane, view timestamps, or apply amendments.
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
                  setIncludeArchived(next);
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
                    href={`/tools/finals/${encodeURIComponent(report.id)}`}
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
                          {report.summary.finalizedCount}/{report.summary.totalItems} LPNs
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
