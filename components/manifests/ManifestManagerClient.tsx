"use client";

import { useCallback, useMemo, useState } from "react";
import type {
  ManifestDateGroup,
  ManifestDiffResult,
  ManifestSnapshotDetail,
  ManifestSnapshotSummary,
} from "@/lib/manifests";

type DiffBundle = {
  from: { id: string; manifestDate: string; revision: number; createdAt: string; createdBy: string | null };
  to: { id: string; manifestDate: string; revision: number; createdAt: string; createdBy: string | null };
  diff: ManifestDiffResult;
};

type Props = {
  canDelete: boolean;
  initialDates: ManifestDateGroup[];
  initialSelectedDate: string;
  initialSnapshots: ManifestSnapshotSummary[];
  initialSnapshot: ManifestSnapshotDetail | null;
  initialDiff: DiffBundle | null;
};

const warehouseTime = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function formatDateTime(iso: string) {
  return `${warehouseTime.format(new Date(iso))} CT`;
}

export default function ManifestManagerClient({
  canDelete,
  initialDates,
  initialSelectedDate,
  initialSnapshots,
  initialSnapshot,
  initialDiff,
}: Props) {
  const [dates, setDates] = useState<ManifestDateGroup[]>(initialDates);
  const [selectedDate, setSelectedDate] = useState(initialSelectedDate);
  const [snapshots, setSnapshots] = useState<ManifestSnapshotSummary[]>(initialSnapshots);
  const [activeSnapshot, setActiveSnapshot] = useState<ManifestSnapshotDetail | null>(initialSnapshot);
  const [diffBundle, setDiffBundle] = useState<DiffBundle | null>(initialDiff);
  const [tab, setTab] = useState<"manifest" | "diff" | "history">("manifest");
  const [hideServices, setHideServices] = useState(true);
  const [routeFilter, setRouteFilter] = useState("ALL");
  const [search, setSearch] = useState("");
  const [diffFromId, setDiffFromId] = useState(initialDiff?.from.id ?? initialSnapshots[1]?.id ?? "");
  const [diffToId, setDiffToId] = useState(initialDiff?.to.id ?? initialSnapshots[0]?.id ?? "");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const loadDate = useCallback(async (manifestDate: string) => {
    setLoading(true);
    setError("");
    try {
      const [datesRes, dayRes] = await Promise.all([
        fetch("/api/manifests", { cache: "no-store" }),
        fetch(`/api/manifests?date=${encodeURIComponent(manifestDate)}`, { cache: "no-store" }),
      ]);
      const datesJson = await datesRes.json();
      const dayJson = await dayRes.json();
      if (!dayRes.ok || !dayJson.ok) throw new Error(dayJson.error || "Failed to load manifest date.");
      if (datesRes.ok && datesJson.ok && Array.isArray(datesJson.dates)) {
        setDates(datesJson.dates);
      }
      setSelectedDate(manifestDate);
      const nextSnaps: ManifestSnapshotSummary[] = dayJson.snapshots ?? [];
      setSnapshots(nextSnaps);
      setActiveSnapshot(dayJson.latest ?? null);
      setDiffBundle(dayJson.latestDiff ?? null);
      setDiffFromId(dayJson.latestDiff?.from?.id ?? nextSnaps[1]?.id ?? "");
      setDiffToId(dayJson.latestDiff?.to?.id ?? nextSnaps[0]?.id ?? "");
      setRouteFilter("ALL");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load manifests.");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadSnapshotById = useCallback(async (id: string) => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/manifests/${encodeURIComponent(id)}`, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok || !json.ok || !json.snapshot) throw new Error(json.error || "Failed to load snapshot.");
      setActiveSnapshot(json.snapshot);
      setRouteFilter("ALL");
      setTab("manifest");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load snapshot.");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadDiff = useCallback(async (fromId: string, toId: string) => {
    if (!fromId || !toId) return;
    setLoading(true);
    setError("");
    try {
      const res = await fetch(
        `/api/manifests/diff?from=${encodeURIComponent(fromId)}&to=${encodeURIComponent(toId)}`,
        { cache: "no-store" },
      );
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "Failed to diff snapshots.");
      setDiffFromId(fromId);
      setDiffToId(toId);
      setDiffBundle({ from: json.from, to: json.to, diff: json.diff });
      setTab("diff");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to compute diff.");
    } finally {
      setLoading(false);
    }
  }, []);

  const handleDeleteSnapshot = useCallback(
    async (snap: ManifestSnapshotSummary) => {
      if (!window.confirm(`Delete ${snap.manifestDate} Rev #${snap.revision}?`)) return;
      setLoading(true);
      setError("");
      try {
        const res = await fetch(`/api/manifests/${encodeURIComponent(snap.id)}`, { method: "DELETE" });
        const json = await res.json();
        if (!res.ok || !json.ok) throw new Error(json.error || "Failed to delete snapshot.");
        await loadDate(snap.manifestDate);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to delete snapshot.");
        setLoading(false);
      }
    },
    [loadDate],
  );

  const filteredItems = useMemo(() => {
    if (!activeSnapshot) return [];
    const q = search.trim().toLowerCase();
    return activeSnapshot.items.filter((item) => {
      if (hideServices && item.isServiceOrAccessory) return false;
      if (routeFilter !== "ALL" && item.routeCode !== routeFilter) return false;
      if (!q) return true;
      return (
        item.routeCode.toLowerCase().includes(q) ||
        item.customerOrderNumber.toLowerCase().includes(q) ||
        (item.dwoNumber || "").toLowerCase().includes(q) ||
        item.clientName.toLowerCase().includes(q) ||
        item.sku.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        (item.lpn || "").toLowerCase().includes(q)
      );
    });
  }, [activeSnapshot, hideServices, routeFilter, search]);

  const filteredDiff = useMemo(() => {
    if (!diffBundle) return null;
    const filterList = <T extends { isServiceOrAccessory: boolean }>(arr: T[]) =>
      hideServices ? arr.filter((x) => !x.isServiceOrAccessory) : arr;
    return {
      added: filterList(diffBundle.diff.added),
      removed: filterList(diffBundle.diff.removed),
      moved: filterList(diffBundle.diff.moved),
      changed: filterList(diffBundle.diff.changed),
      driverChanges: diffBundle.diff.driverChanges,
    };
  }, [diffBundle, hideServices]);

  if (dates.length === 0) {
    return (
      <div className="card bg-base-100 shadow-sm border border-base-300">
        <div className="card-body space-y-3">
          <h2 className="card-title text-lg">No Route Manifests Loaded Yet</h2>
          <p className="text-base-content/70">
            Open a <strong>Home Depot Route Manifest</strong> in Route Planner, click your{" "}
            <strong>Connect Temco</strong> bookmarklet, and press <strong>Load Manifest</strong> inside the floating
            widget. Each load is filed automatically under the manifest’s date with full revision history and diffs.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left sidebar: Dates */}
      <aside className="lg:col-span-3 card bg-base-100 shadow-sm border border-base-300">
        <div className="card-body p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold text-sm uppercase tracking-wide text-base-content/70">Manifest Dates</h2>
            <button
              className="btn btn-xs btn-ghost"
              disabled={loading}
              onClick={() => {
                if (selectedDate) void loadDate(selectedDate);
              }}
            >
              Refresh
            </button>
          </div>
          <div className="space-y-1.5">
            {dates.map((d) => {
              const active = d.manifestDate === selectedDate;
              return (
                <button
                  key={d.manifestDate}
                  type="button"
                  onClick={() => void loadDate(d.manifestDate)}
                  className={`w-full text-left p-3 rounded-lg border transition ${
                    active
                      ? "bg-primary/10 border-primary text-base-content"
                      : "bg-base-100 border-base-300 hover:bg-base-200"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold font-mono text-sm">{d.manifestDate}</span>
                    <span className="badge badge-sm badge-neutral">Rev #{d.latestRevision}</span>
                  </div>
                  <div className="text-xs text-base-content/70 mt-1">
                    Last Synced <time dateTime={d.latestLoadedAt}>{formatDateTime(d.latestLoadedAt)}</time>
                  </div>
                  <div className="text-xs text-base-content/70 mt-0.5">
                    {d.routeCount} routes · {d.stopCount} stops · {d.physicalCount} phys
                  </div>
                  <div className="text-xs text-base-content/60 mt-0.5 flex flex-wrap items-center gap-1.5">
                    <span>{d.revisionCount} {d.revisionCount === 1 ? "snapshot" : "snapshots"}</span>
                    {d.latestRevision > 1 && (
                      <>
                        {d.addedCount > 0 && <span className="text-success font-medium">+{d.addedCount}</span>}
                        {d.removedCount > 0 && <span className="text-error font-medium">-{d.removedCount}</span>}
                        {d.movedCount > 0 && <span className="text-warning font-medium">⇄{d.movedCount}</span>}
                      </>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </aside>

      {/* Main panel */}
      <section className="lg:col-span-9 space-y-4">
        {error && (
          <div className="alert alert-error">
            <span>{error}</span>
          </div>
        )}

        {/* Top controls */}
        <div className="card bg-base-100 shadow-sm border border-base-300">
          <div className="card-body p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-xl font-semibold font-mono">{selectedDate}</h2>
                {activeSnapshot && (
                  <span className="badge badge-primary">
                    Rev #{activeSnapshot.revision}
                    {snapshots[0]?.id === activeSnapshot.id ? " (Latest)" : ""}
                  </span>
                )}
                {loading && <span className="loading loading-spinner loading-xs" />}
              </div>
              {activeSnapshot && (
                <div className="mt-2 space-y-1 text-xs text-base-content/70">
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    <span>
                      <strong className="text-base-content">Last Synced</strong>{" "}
                      <time dateTime={activeSnapshot.loadedAt}>{formatDateTime(activeSnapshot.loadedAt)}</time>
                    </span>
                    <span>
                      <strong className="text-base-content">Revision Created</strong>{" "}
                      <time dateTime={activeSnapshot.createdAt}>{formatDateTime(activeSnapshot.createdAt)}</time>
                      {activeSnapshot.createdBy ? ` by ${activeSnapshot.createdBy}` : ""}
                    </span>
                  </div>
                  <p>
                    {activeSnapshot.routeCount} routes · {activeSnapshot.stopCount} stops · {activeSnapshot.physicalCount} physical /{" "}
                    {activeSnapshot.serviceCount} svc &amp; acc
                  </p>
                </div>
              )}
            </div>

            <div className="flex items-center gap-3 flex-wrap">
              <label className="label cursor-pointer gap-2 py-0">
                <input
                  type="checkbox"
                  className="checkbox checkbox-sm checkbox-primary"
                  checked={hideServices}
                  onChange={(e) => setHideServices(e.target.checked)}
                />
                <span className="label-text text-sm">Hide Services / Accessories</span>
              </label>

              <div role="tablist" className="tabs tabs-box tabs-sm">
                <button
                  role="tab"
                  className={`tab ${tab === "manifest" ? "tab-active" : ""}`}
                  onClick={() => setTab("manifest")}
                >
                  Manifest
                </button>
                <button
                  role="tab"
                  className={`tab ${tab === "diff" ? "tab-active" : ""}`}
                  onClick={() => setTab("diff")}
                >
                  Diff
                  {filteredDiff &&
                    filteredDiff.added.length +
                      filteredDiff.removed.length +
                      filteredDiff.moved.length +
                      filteredDiff.changed.length >
                      0 && (
                      <span className="badge badge-xs badge-warning ml-1.5">
                        {filteredDiff.added.length +
                          filteredDiff.removed.length +
                          filteredDiff.moved.length +
                          filteredDiff.changed.length}
                      </span>
                    )}
                </button>
                <button
                  role="tab"
                  className={`tab ${tab === "history" ? "tab-active" : ""}`}
                  onClick={() => setTab("history")}
                >
                  History ({snapshots.length})
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* TAB 1: Manifest View */}
        {tab === "manifest" && activeSnapshot && (
          <div className="card bg-base-100 shadow-sm border border-base-300">
            <div className="card-body p-4 space-y-4">
              <div className="flex flex-col sm:flex-row gap-2">
                <select
                  className="select select-bordered select-sm sm:w-56"
                  value={routeFilter}
                  onChange={(e) => setRouteFilter(e.target.value)}
                >
                  <option value="ALL">All Routes ({activeSnapshot.routes.length})</option>
                  {activeSnapshot.routes.map((r) => (
                    <option key={r.routeCode} value={r.routeCode}>
                      {r.routeCode} — {r.stopCount} stops ({hideServices ? r.physicalCount : r.itemCount} items)
                    </option>
                  ))}
                </select>

                <input
                  type="text"
                  className="input input-bordered input-sm flex-1"
                  placeholder="Search order #, DWO #, customer, SKU, description, LPN…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />

                <span className="text-xs text-base-content/70 self-center whitespace-nowrap">
                  Showing {filteredItems.length} lines
                </span>
              </div>

              <div className="overflow-x-auto max-h-[68vh]">
                <table className="table table-xs table-pin-rows">
                  <thead>
                    <tr>
                      <th>Route</th>
                      <th>Stop</th>
                      <th>Order #</th>
                      <th>Customer</th>
                      <th>Service</th>
                      <th className="text-right">Qty</th>
                      <th>SKU</th>
                      <th>Description</th>
                      <th>LPN</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredItems.map((item) => (
                      <tr key={item.id} className={item.isServiceOrAccessory ? "opacity-65" : ""}>
                        <td className="font-mono font-semibold whitespace-nowrap">{item.routeCode}</td>
                        <td className="font-mono">{item.stopNumber}</td>
                        <td className="font-mono whitespace-nowrap">
                          <div>{item.customerOrderNumber}</div>
                          {item.dwoNumber && item.dwoNumber !== item.customerOrderNumber && (
                            <div className="text-[10px] text-base-content/60">{item.dwoNumber}</div>
                          )}
                        </td>
                        <td>
                          <div className="font-medium max-w-[180px] truncate" title={item.clientName}>
                            {item.clientName}
                          </div>
                          <div className="text-[10px] text-base-content/60 max-w-[180px] truncate" title={item.address}>
                            {item.address}
                          </div>
                        </td>
                        <td className="whitespace-nowrap">
                          <span className="badge badge-ghost badge-xs">{item.serviceType || item.stopType}</span>
                        </td>
                        <td className="text-right font-mono font-semibold">{item.qty}</td>
                        <td className="font-mono whitespace-nowrap">
                          {item.sku}
                          {item.isServiceOrAccessory && (
                            <span className="badge badge-ghost badge-xs ml-1">Svc</span>
                          )}
                        </td>
                        <td className="max-w-[320px] truncate" title={item.description}>
                          {item.description}
                        </td>
                        <td className="font-mono text-xs text-base-content/60">{item.lpn || "—"}</td>
                      </tr>
                    ))}
                    {filteredItems.length === 0 && (
                      <tr>
                        <td colSpan={9} className="text-center py-8 text-base-content/60">
                          No manifest items match the current filters.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: Diff View */}
        {tab === "diff" && (
          <div className="space-y-4">
            {snapshots.length < 2 ? (
              <div className="card bg-base-100 shadow-sm border border-base-300">
                <div className="card-body p-6 text-base-content/70">
                  Only 1 revision has been loaded for {selectedDate}. Load another snapshot later in the day from Route
                  Planner to compare changes.
                </div>
              </div>
            ) : (
              <>
                <div className="card bg-base-100 shadow-sm border border-base-300">
                  <div className="card-body p-4 flex flex-col sm:flex-row sm:items-end gap-3">
                    <label className="form-control flex-1">
                      <span className="label-text text-xs mb-1">From (Base Revision)</span>
                      <select
                        className="select select-bordered select-sm"
                        value={diffFromId}
                        onChange={(e) => setDiffFromId(e.target.value)}
                      >
                        {snapshots.map((s) => (
                          <option key={s.id} value={s.id}>
                            Rev #{s.revision} — Created {formatDateTime(s.createdAt)} ({s.physicalCount} phys / {s.itemCount}{" "}
                            total)
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="form-control flex-1">
                      <span className="label-text text-xs mb-1">To (Compare Revision)</span>
                      <select
                        className="select select-bordered select-sm"
                        value={diffToId}
                        onChange={(e) => setDiffToId(e.target.value)}
                      >
                        {snapshots.map((s) => (
                          <option key={s.id} value={s.id}>
                            Rev #{s.revision} — Created {formatDateTime(s.createdAt)} ({s.physicalCount} phys / {s.itemCount}{" "}
                            total)
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      className="btn btn-primary btn-sm"
                      disabled={loading || !diffFromId || !diffToId || diffFromId === diffToId}
                      onClick={() => void loadDiff(diffFromId, diffToId)}
                    >
                      Compare
                    </button>
                  </div>
                </div>

                {filteredDiff && diffBundle && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <div className="stat bg-base-100 rounded-box border border-base-300 py-3 px-4">
                        <div className="stat-title text-xs">Added</div>
                        <div className="stat-value text-2xl text-success">+{filteredDiff.added.length}</div>
                      </div>
                      <div className="stat bg-base-100 rounded-box border border-base-300 py-3 px-4">
                        <div className="stat-title text-xs">Removed</div>
                        <div className="stat-value text-2xl text-error">-{filteredDiff.removed.length}</div>
                      </div>
                      <div className="stat bg-base-100 rounded-box border border-base-300 py-3 px-4">
                        <div className="stat-title text-xs">Moved Routes</div>
                        <div className="stat-value text-2xl text-warning">{filteredDiff.moved.length}</div>
                      </div>
                      <div className="stat bg-base-100 rounded-box border border-base-300 py-3 px-4">
                        <div className="stat-title text-xs">Changed</div>
                        <div className="stat-value text-2xl text-info">{filteredDiff.changed.length}</div>
                      </div>
                    </div>

                    {filteredDiff.driverChanges.length > 0 && (
                      <div className="alert alert-info">
                        <div className="text-sm">
                          <strong>Driver Assignments Changed:</strong>{" "}
                          {filteredDiff.driverChanges
                            .map(
                              (dc) =>
                                `${dc.routeCode} (${dc.previousDriverName || "Unassigned"} → ${dc.driverName || "Unassigned"})`,
                            )
                            .join(" · ")}
                        </div>
                      </div>
                    )}

                    {filteredDiff.added.length === 0 &&
                      filteredDiff.removed.length === 0 &&
                      filteredDiff.moved.length === 0 &&
                      filteredDiff.changed.length === 0 && (
                        <div className="card bg-base-100 shadow-sm border border-base-300">
                          <div className="card-body p-6 text-center text-base-content/70">
                            No {hideServices ? "physical " : ""}item differences between Rev #{diffBundle.from.revision}{" "}
                            and Rev #{diffBundle.to.revision}.
                          </div>
                        </div>
                      )}

                    {filteredDiff.added.length > 0 && (
                      <div className="card bg-base-100 shadow-sm border border-success/40">
                        <div className="card-body p-4">
                          <h3 className="font-semibold text-success mb-2">Added Items ({filteredDiff.added.length})</h3>
                          <div className="overflow-x-auto">
                            <table className="table table-xs">
                              <thead>
                                <tr>
                                  <th>Route</th>
                                  <th>Stop</th>
                                  <th>Order #</th>
                                  <th>Customer</th>
                                  <th className="text-right">Qty</th>
                                  <th>SKU</th>
                                  <th>Description</th>
                                </tr>
                              </thead>
                              <tbody>
                                {filteredDiff.added.map((it) => (
                                  <tr key={it.itemKey}>
                                    <td className="font-mono font-semibold">{it.routeCode}</td>
                                    <td className="font-mono">{it.stopNumber}</td>
                                    <td className="font-mono">{it.customerOrderNumber}</td>
                                    <td>{it.clientName}</td>
                                    <td className="text-right font-mono">{it.qty}</td>
                                    <td className="font-mono">{it.sku}</td>
                                    <td>{it.description}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      </div>
                    )}

                    {filteredDiff.removed.length > 0 && (
                      <div className="card bg-base-100 shadow-sm border border-error/40">
                        <div className="card-body p-4">
                          <h3 className="font-semibold text-error mb-2">
                            Removed Items ({filteredDiff.removed.length})
                          </h3>
                          <div className="overflow-x-auto">
                            <table className="table table-xs">
                              <thead>
                                <tr>
                                  <th>Route</th>
                                  <th>Stop</th>
                                  <th>Order #</th>
                                  <th>Customer</th>
                                  <th className="text-right">Qty</th>
                                  <th>SKU</th>
                                  <th>Description</th>
                                </tr>
                              </thead>
                              <tbody>
                                {filteredDiff.removed.map((it) => (
                                  <tr key={it.itemKey}>
                                    <td className="font-mono font-semibold">{it.routeCode}</td>
                                    <td className="font-mono">{it.stopNumber}</td>
                                    <td className="font-mono">{it.customerOrderNumber}</td>
                                    <td>{it.clientName}</td>
                                    <td className="text-right font-mono">{it.qty}</td>
                                    <td className="font-mono">{it.sku}</td>
                                    <td>{it.description}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      </div>
                    )}

                    {filteredDiff.moved.length > 0 && (
                      <div className="card bg-base-100 shadow-sm border border-warning/40">
                        <div className="card-body p-4">
                          <h3 className="font-semibold text-warning mb-2">
                            Moved Between Routes ({filteredDiff.moved.length})
                          </h3>
                          <div className="overflow-x-auto">
                            <table className="table table-xs">
                              <thead>
                                <tr>
                                  <th>Route Move</th>
                                  <th>Order #</th>
                                  <th>Customer</th>
                                  <th className="text-right">Qty</th>
                                  <th>SKU</th>
                                  <th>Description</th>
                                </tr>
                              </thead>
                              <tbody>
                                {filteredDiff.moved.map((it) => (
                                  <tr key={it.itemKey}>
                                    <td className="font-mono font-semibold whitespace-nowrap">
                                      {it.previousRouteCode} → {it.routeCode}
                                    </td>
                                    <td className="font-mono">{it.customerOrderNumber}</td>
                                    <td>{it.clientName}</td>
                                    <td className="text-right font-mono">{it.qty}</td>
                                    <td className="font-mono">{it.sku}</td>
                                    <td>{it.description}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      </div>
                    )}

                    {filteredDiff.changed.length > 0 && (
                      <div className="card bg-base-100 shadow-sm border border-info/40">
                        <div className="card-body p-4">
                          <h3 className="font-semibold text-info mb-2">Changed Items ({filteredDiff.changed.length})</h3>
                          <div className="overflow-x-auto">
                            <table className="table table-xs">
                              <thead>
                                <tr>
                                  <th>Route</th>
                                  <th>Order #</th>
                                  <th>Customer</th>
                                  <th>SKU</th>
                                  <th>Changes</th>
                                  <th>Description</th>
                                </tr>
                              </thead>
                              <tbody>
                                {filteredDiff.changed.map((it) => (
                                  <tr key={it.itemKey}>
                                    <td className="font-mono font-semibold">{it.routeCode}</td>
                                    <td className="font-mono">{it.customerOrderNumber}</td>
                                    <td>{it.clientName}</td>
                                    <td className="font-mono">{it.sku}</td>
                                    <td className="font-medium text-info">{it.changes.join(", ")}</td>
                                    <td>{it.description}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* TAB 3: History */}
        {tab === "history" && (
          <div className="card bg-base-100 shadow-sm border border-base-300">
            <div className="card-body p-4">
              <div className="overflow-x-auto">
                <table className="table table-sm">
                  <thead>
                    <tr>
                      <th>Rev</th>
                      <th>Last Synced</th>
                      <th>Revision Created</th>
                      <th>Created By</th>
                      <th>Counts</th>
                      <th>Changes vs Prev</th>
                      <th className="text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {snapshots.map((snap, idx) => {
                      const prev = snapshots[idx + 1];
                      return (
                        <tr key={snap.id} className={activeSnapshot?.id === snap.id ? "bg-primary/5" : ""}>
                          <td className="font-mono font-semibold">
                            Rev #{snap.revision}
                            {idx === 0 && <span className="badge badge-primary badge-xs ml-1.5">Latest</span>}
                          </td>
                          <td className="whitespace-nowrap">{formatDateTime(snap.loadedAt)}</td>
                          <td className="whitespace-nowrap">{formatDateTime(snap.createdAt)}</td>
                          <td>{snap.createdBy || "—"}</td>
                          <td className="text-xs">
                            {snap.routeCount} routes · {snap.stopCount} stops · {snap.physicalCount} phys /{" "}
                            {snap.serviceCount} svc
                          </td>
                          <td className="text-xs">
                            {snap.revision === 1 ? (
                              <span className="text-base-content/60">Initial snapshot</span>
                            ) : (
                              <div className="flex flex-wrap gap-1">
                                <span className="badge badge-success badge-xs">+{snap.addedCount}</span>
                                <span className="badge badge-error badge-xs">-{snap.removedCount}</span>
                                {snap.movedCount > 0 && (
                                  <span className="badge badge-warning badge-xs">⇄{snap.movedCount}</span>
                                )}
                                {snap.changedCount > 0 && (
                                  <span className="badge badge-info badge-xs">~{snap.changedCount}</span>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="text-right whitespace-nowrap space-x-1">
                            <button
                              className="btn btn-xs btn-outline"
                              disabled={loading}
                              onClick={() => void loadSnapshotById(snap.id)}
                            >
                              View
                            </button>
                            {prev && (
                              <button
                                className="btn btn-xs btn-primary btn-outline"
                                disabled={loading}
                                onClick={() => void loadDiff(prev.id, snap.id)}
                              >
                                Diff vs #{prev.revision}
                              </button>
                            )}
                            {canDelete && (
                              <button
                                className="btn btn-xs btn-error btn-ghost"
                                disabled={loading}
                                onClick={() => void handleDeleteSnapshot(snap)}
                              >
                                Delete
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
