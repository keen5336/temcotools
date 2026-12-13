"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useApiRelays } from "@/components/api-relay/ApiRelayProvider";
import type {
  StagingLaneConfigState,
  StagingLaneRuleState,
  StagingPlanResult,
} from "@/lib/staging-lanes";
import { computeStagingPlan, sortOpenLanes } from "@/lib/staging-lanes-core";
import type { ManifestRouteSummary } from "@/lib/manifests-core";

type PreviewManifestRoute = Pick<ManifestRouteSummary, "routeCode" | "driverName" | "totalDistance">;

type WorkspaceData = {
  config: StagingLaneConfigState;
  lanes: StagingLaneRuleState[];
  manifestDates: {
    manifestDate: string;
    latestRevision: number;
    routeCount: number;
    latestCreatedAt: string;
  }[];
  selectedDate: string;
  manifest: {
    id: string;
    manifestDate: string;
    revision: number;
    createdAt: string;
    createdBy: string | null;
    routeCount: number;
  } | null;
  previewPlan: StagingPlanResult | null;
};

type LivePlanResponse = {
  reviewId: string;
  dispatchDate: string;
  manifest: WorkspaceData["manifest"];
  wmsRouteCount: number;
  plan: StagingPlanResult;
};

export default function StagingLanesClient({ initialWorkspace }: { initialWorkspace: WorkspaceData }) {
  const api = useApiRelays();
  const [config, setConfig] = useState<StagingLaneConfigState>(initialWorkspace.config);
  const [lanes, setLanes] = useState<StagingLaneRuleState[]>(initialWorkspace.lanes);
  const [dirty, setDirty] = useState(false);
  const [selectedLane, setSelectedLane] = useState<string | null>(null);
  const [routeDraft, setRouteDraft] = useState("");
  const [selectedDate, setSelectedDate] = useState(initialWorkspace.selectedDate);
  const [activeManifest, setActiveManifest] = useState(initialWorkspace.manifest);
  const [manifestRoutes, setManifestRoutes] = useState<PreviewManifestRoute[] | null>(() =>
    initialWorkspace.previewPlan
      ? initialWorkspace.previewPlan.assignments
          .filter((a) => a.onManifest)
          .map((a) => ({
            routeCode: a.routeCode,
            driverName: a.driverName,
            totalDistance: a.distanceKm !== null ? String(a.distanceKm) : null,
          }))
      : null,
  );
  const [loadingDate, setLoadingDate] = useState(false);
  const [livePlan, setLivePlan] = useState<LivePlanResponse | null>(null);
  const [minLockRouteNum, setMinLockRouteNum] = useState(21);
  const [busy, setBusy] = useState(false);
  const [confirmApply, setConfirmApply] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const wmsConnection = useMemo(
    () => api.status?.connections.find((c) => c.relayId === "wms" && c.ready) ?? null,
    [api.status],
  );
  const wmsConnected = Boolean(wmsConnection);

  const openOrderMap = useMemo(() => {
    const ordered = sortOpenLanes(lanes, config);
    const map = new Map<string, number>();
    ordered.forEach((l, idx) => map.set(l.lane, idx + 1));
    return map;
  }, [lanes, config]);

  const doors = useMemo(() => {
    const byDoor = new Map<number, StagingLaneRuleState[]>();
    for (const lane of lanes) {
      const list = byDoor.get(lane.door);
      if (list) list.push(lane);
      else byDoor.set(lane.door, [lane]);
    }
    for (const list of byDoor.values()) list.sort((a, b) => a.letter.localeCompare(b.letter));
    return [...byDoor.entries()].sort((a, b) => a[0] - b[0]);
  }, [lanes]);

  const letters = useMemo(() => {
    const set = new Set<string>();
    for (const l of lanes) set.add(l.letter);
    return [...set].sort();
  }, [lanes]);

  const activeLaneObj = useMemo(
    () => (selectedLane ? lanes.find((l) => l.lane === selectedLane) ?? null : null),
    [lanes, selectedLane],
  );

  const counts = useMemo(() => {
    let open = 0, blocked = 0, locked = 0;
    for (const l of lanes) {
      if (l.lockedRoute) locked++;
      else if (l.blocked) blocked++;
      else open++;
    }
    return { open, blocked, locked };
  }, [lanes]);

  function openLaneEditor(lane: StagingLaneRuleState) {
    setSelectedLane(lane.lane);
    setRouteDraft(lane.lockedRoute || "");
    setError("");
  }

  function updateLane(laneName: string, patch: Partial<StagingLaneRuleState>) {
    setLanes((prev) =>
      prev.map((l) => {
        if (l.lane !== laneName) {
          // If locking a route to laneName, clear it from any other lane automatically
          if (patch.lockedRoute && l.lockedRoute === patch.lockedRoute) {
            return { ...l, lockedRoute: null };
          }
          return l;
        }
        const nextLocked = patch.lockedRoute !== undefined ? patch.lockedRoute : l.lockedRoute;
        const nextBlocked = nextLocked ? false : patch.blocked !== undefined ? patch.blocked : l.blocked;
        return { ...l, blocked: nextBlocked, lockedRoute: nextLocked };
      }),
    );
    setDirty(true);
    setLivePlan(null);
    setConfirmApply(false);
  }

  function toggleDoorBlocked(door: number, blockAll: boolean) {
    setLanes((prev) =>
      prev.map((l) => {
        if (l.door !== door) return l;
        // Never overwrite an explicitly locked route when blocking remaining open lanes on a door
        if (l.lockedRoute) return l;
        return { ...l, blocked: blockAll };
      }),
    );
    setDirty(true);
    setLivePlan(null);
    setConfirmApply(false);
  }

  async function saveConfiguration() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const res = await fetch("/api/staging-lanes", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          config,
          lanes: lanes.map((l) => ({
            lane: l.lane,
            blocked: l.blocked,
            lockedRoute: l.lockedRoute,
          })),
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        config?: StagingLaneConfigState;
        lanes?: StagingLaneRuleState[];
        error?: string;
      };
      if (!res.ok || !json.ok || !json.config || !json.lanes) {
        throw new Error(json.error || "Failed to save staging lane rules.");
      }
      setConfig(json.config);
      setLanes(json.lanes);
      setDirty(false);
      setMessage("Saved staging lane rules and locks.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save configuration.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSyncLocksFromWms() {
    if (!wmsConnection || busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const res = await fetch("/api/staging-lanes/sync-locks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId: wmsConnection.id, minRouteNumber: minLockRouteNum }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        config?: StagingLaneConfigState;
        lanes?: StagingLaneRuleState[];
        lockedAdded?: { routeNumber: string; lane: string }[];
        error?: string;
      };
      if (!res.ok || !json.ok || !json.lanes || !json.config) {
        throw new Error(json.error || "Failed to sync route locks from WMS.");
      }
      setConfig(json.config);
      setLanes(json.lanes);
      setDirty(false);
      setLivePlan(null);
      setMessage(
        `Locked ${json.lockedAdded?.length ?? 0} route(s) >= SH${minLockRouteNum} to their current WMS lanes.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to sync locks from WMS.");
    } finally {
      setBusy(false);
    }
  }

  async function handlePreviewLivePlan() {
    if (!wmsConnection || !selectedDate || busy) return;
    if (dirty) {
      setError("Save your configuration changes before previewing against WMS.");
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    setConfirmApply(false);
    try {
      const res = await fetch("/api/staging-lanes/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dispatchDate: selectedDate, connectionId: wmsConnection.id }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string } & Partial<LivePlanResponse>;
      if (!res.ok || !json.ok || !json.plan || !json.reviewId) throw new Error(json.error || "Failed to build staging plan.");
      setLivePlan({
        reviewId: json.reviewId,
        dispatchDate: json.dispatchDate || selectedDate,
        manifest: json.manifest ?? null,
        wmsRouteCount: json.wmsRouteCount ?? 0,
        plan: json.plan,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to preview plan.");
    } finally {
      setBusy(false);
    }
  }

  async function handleApplyPlan() {
    if (!wmsConnection || !selectedDate || busy || !livePlan || livePlan.dispatchDate !== selectedDate) return;
    setConfirmApply(false);
    setLivePlan(null);
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const res = await fetch("/api/staging-lanes/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reviewId: livePlan.reviewId, dispatchDate: selectedDate, connectionId: wmsConnection.id }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        verificationError?: string;
        appliedCount?: number;
        failedCount?: number;
        totalOperations?: number;
        results?: { routeNumber: string; ok: boolean; error?: string }[];
        error?: string;
      };
      if (!res.ok || !json.ok) throw new Error(json.error || "Failed to apply staging lanes.");
      const failed = (json.results || []).filter((r) => !r.ok);
      if (failed.length > 0) {
        setError(`Applied ${json.appliedCount}/${json.totalOperations}. Failures: ${failed.map((f) => `${f.routeNumber}: ${f.error}`).join("; ")}`);
      } else if (json.verificationError) {
        setError(json.verificationError);
      } else {
        setMessage(`Applied ${json.appliedCount} staging lane update(s) to WMS for ${selectedDate}.`);
      }
      setConfirmApply(false);
      // Re-preview so the table reflects the updated WMS state
      const refreshRes = await fetch("/api/staging-lanes/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dispatchDate: selectedDate, connectionId: wmsConnection.id }),
      });
      const refreshJson = (await refreshRes.json()) as { ok?: boolean } & Partial<LivePlanResponse>;
      if (refreshRes.ok && refreshJson.ok && refreshJson.plan && refreshJson.reviewId) {
        setLivePlan({
          reviewId: refreshJson.reviewId,
          dispatchDate: refreshJson.dispatchDate || selectedDate,
          manifest: refreshJson.manifest ?? null,
          wmsRouteCount: refreshJson.wmsRouteCount ?? 0,
          plan: refreshJson.plan,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to apply staging lanes.");
    } finally {
      setBusy(false);
    }
  }

  async function handleDateChange(nextDate: string) {
    setSelectedDate(nextDate);
    setLivePlan(null);
    setConfirmApply(false);
    if (!nextDate) {
      setActiveManifest(null);
      setManifestRoutes(null);
      return;
    }
    setLoadingDate(true);
    try {
      const res = await fetch(`/api/staging-lanes?date=${encodeURIComponent(nextDate)}`);
      const json = (await res.json()) as {
        ok?: boolean;
        manifest?: WorkspaceData["manifest"];
        previewPlan?: StagingPlanResult | null;
      };
      if (res.ok && json.ok) {
        setActiveManifest(json.manifest ?? null);
        setManifestRoutes(
          json.previewPlan
            ? json.previewPlan.assignments
                .filter((a) => a.onManifest)
                .map((a) => ({
                  routeCode: a.routeCode,
                  driverName: a.driverName,
                  totalDistance: a.distanceKm !== null ? String(a.distanceKm) : null,
                }))
            : null,
        );
      }
    } catch {
      // Ignore transient preview fetch errors
    } finally {
      setLoadingDate(false);
    }
  }

  const localPreviewPlan = useMemo(() => {
    if (!manifestRoutes) return null;
    return computeStagingPlan({
      rules: lanes,
      config,
      manifestRoutes,
    });
  }, [config, lanes, manifestRoutes]);

  const displayedPlan = livePlan?.plan ?? localPreviewPlan;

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

      {/* Rules & WMS Controls */}
      <section className="card bg-base-100 border border-base-300 shadow-sm">
        <div className="card-body p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className={`inline-block w-2.5 h-2.5 rounded-full ${wmsConnected ? "bg-success" : "bg-base-300"}`} />
              <span className="text-sm font-medium">
                {wmsConnected ? `WMS Connected (${wmsConnection?.dmpUser || "ready"})` : "WMS Relay not connected"}
              </span>
              {!wmsConnected && (
                <Link href="/configuration" className="link link-primary text-xs">
                  Connect WMS
                </Link>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1.5 text-xs">
                <span>Lock routes ≥ SH</span>
                <input
                  type="number"
                  min={1}
                  max={999}
                  className="input input-bordered input-xs w-16 font-mono"
                  value={minLockRouteNum}
                  onChange={(e) => setMinLockRouteNum(Math.max(1, Number(e.target.value) || 21))}
                />
              </label>
              <button
                type="button"
                className="btn btn-xs btn-outline btn-secondary"
                disabled={!wmsConnected || busy}
                onClick={() => void handleSyncLocksFromWms()}
              >
                Lock From Current WMS Lanes
              </button>
              <button
                type="button"
                className={`btn btn-sm ${dirty ? "btn-primary" : "btn-outline"}`}
                disabled={busy || !dirty}
                onClick={() => void saveConfiguration()}
              >
                {busy ? "Saving…" : dirty ? "Save Rules & Locks" : "Saved"}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2 border-t border-base-200">
            <label className="form-control">
              <span className="label-text text-xs font-semibold mb-1">Dynamic Fill Order (Furthest Distance First)</span>
              <select
                className="select select-bordered select-sm"
                value={config.fillStrategy}
                onChange={(e) => {
                  setConfig((c) => ({ ...c, fillStrategy: e.target.value as StagingLaneConfigState["fillStrategy"] }));
                  setDirty(true);
                  setLivePlan(null);
                }}
              >
                <option value="letter_first">Lane Letter First (All A&apos;s, then B&apos;s, C&apos;s, D&apos;s)</option>
                <option value="door_first">Door First (A→B→C→D per door)</option>
              </select>
            </label>

            <label className="form-control">
              <span className="label-text text-xs font-semibold mb-1">Door Direction</span>
              <select
                className="select select-bordered select-sm"
                value={config.doorDirection}
                onChange={(e) => {
                  setConfig((c) => ({ ...c, doorDirection: e.target.value as StagingLaneConfigState["doorDirection"] }));
                  setDirty(true);
                  setLivePlan(null);
                }}
              >
                <option value="asc">Low → High Doors (e.g. 9 → 12)</option>
                <option value="desc">High → Low Doors (e.g. 12 → 9)</option>
              </select>
            </label>

            <label className="label cursor-pointer justify-start gap-3 self-end py-1">
              <input
                type="checkbox"
                className="checkbox checkbox-sm checkbox-primary"
                checked={config.clearInactiveRoutes}
                onChange={(e) => {
                  setConfig((c) => ({ ...c, clearInactiveRoutes: e.target.checked }));
                  setDirty(true);
                  setLivePlan(null);
                }}
              />
              <span className="label-text text-sm">Clear staging lane on inactive unlocked routes</span>
            </label>
          </div>
        </div>
      </section>

      {/* Interactive Floor Grid */}
      <section className="card bg-base-100 border border-base-300 shadow-sm">
        <div className="card-body p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="card-title text-lg">Floor Lane Map (Doors &amp; Locks)</h2>
              <p className="text-xs text-base-content/65">
                Click any lane to block/unblock it or lock a specific route. Open lanes show their exact fill priority (#1 = furthest distance route).
              </p>
            </div>
            <div className="flex flex-wrap gap-2 text-xs">
              <span className="badge badge-success badge-outline">{counts.open} open</span>
              <span className="badge badge-primary badge-outline">{counts.locked} route-locked</span>
              <span className="badge badge-ghost">{counts.blocked} blocked</span>
            </div>
          </div>

          {activeLaneObj && (
            <div className="rounded-xl border border-primary/40 bg-primary/5 p-3 flex flex-wrap items-end gap-3">
              <div>
                <div className="text-xs text-base-content/60">Selected Lane</div>
                <div className="font-mono font-bold text-base">{activeLaneObj.lane}</div>
              </div>

              <label className="form-control">
                <span className="label-text text-xs mb-1">Lock Route to {activeLaneObj.lane}</span>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    className="input input-bordered input-xs w-28 font-mono uppercase"
                    placeholder="e.g. SH25"
                    value={routeDraft}
                    onChange={(e) => setRouteDraft(e.target.value.toUpperCase())}
                  />
                  <button
                    type="button"
                    className="btn btn-xs btn-primary"
                    onClick={() => updateLane(activeLaneObj.lane, { lockedRoute: routeDraft.trim() || null })}
                  >
                    Set Lock
                  </button>
                  {activeLaneObj.lockedRoute && (
                    <button
                      type="button"
                      className="btn btn-xs btn-ghost"
                      onClick={() => {
                        setRouteDraft("");
                        updateLane(activeLaneObj.lane, { lockedRoute: null });
                      }}
                    >
                      Unlock
                    </button>
                  )}
                </div>
              </label>

              {!activeLaneObj.lockedRoute && (
                <button
                  type="button"
                  className={`btn btn-xs ${activeLaneObj.blocked ? "btn-success" : "btn-neutral"}`}
                  onClick={() => updateLane(activeLaneObj.lane, { blocked: !activeLaneObj.blocked })}
                >
                  {activeLaneObj.blocked ? "Unblock Lane" : "Block Lane (Unused)"}
                </button>
              )}

              <button type="button" className="btn btn-xs btn-ghost ml-auto" onClick={() => setSelectedLane(null)}>
                Close
              </button>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="table table-xs">
              <thead>
                <tr>
                  <th className="w-24">Door</th>
                  {letters.map((letter) => (
                    <th key={letter} className="text-center font-mono">
                      Lane {letter} {letter === "A" ? "(Front)" : ""}
                    </th>
                  ))}
                  <th className="w-32 text-right">Door Quick Toggle</th>
                </tr>
              </thead>
              <tbody>
                {doors.map(([door, doorLanes]) => {
                  const byLetter = new Map(doorLanes.map((l) => [l.letter, l]));
                  const unlockedInDoor = doorLanes.filter((l) => !l.lockedRoute);
                  const allUnlockedBlocked = unlockedInDoor.length > 0 && unlockedInDoor.every((l) => l.blocked);
                  return (
                    <tr key={door}>
                      <td className="font-mono font-bold">Door {door}</td>
                      {letters.map((letter) => {
                        const lane = byLetter.get(letter);
                        if (!lane) {
                          return (
                            <td key={letter} className="text-center text-base-content/25">
                              —
                            </td>
                          );
                        }
                        const priority = openOrderMap.get(lane.lane);
                        const isSelected = selectedLane === lane.lane;
                        return (
                          <td key={letter} className="p-1">
                            <button
                              type="button"
                              onClick={() => openLaneEditor(lane)}
                              className={`w-full rounded-lg border px-2 py-1.5 text-left transition ${
                                isSelected ? "ring-2 ring-primary" : ""
                              } ${
                                lane.lockedRoute
                                  ? "bg-primary/15 border-primary text-primary-content"
                                  : lane.blocked
                                    ? "bg-base-200 border-base-300 text-base-content/45"
                                    : "bg-success/10 border-success/50 hover:bg-success/20"
                              }`}
                            >
                              <div className="flex items-center justify-between gap-1">
                                <span className="font-mono text-[11px] font-semibold text-base-content">{lane.lane}</span>
                                {priority ? (
                                  <span className="badge badge-success badge-xs font-mono">#{priority}</span>
                                ) : lane.lockedRoute ? (
                                  <span className="badge badge-primary badge-xs font-mono">🔒 {lane.lockedRoute}</span>
                                ) : (
                                  <span className="badge badge-ghost badge-xs">Blocked</span>
                                )}
                              </div>
                            </button>
                          </td>
                        );
                      })}
                      <td className="text-right">
                        {unlockedInDoor.length > 0 && (
                          <button
                            type="button"
                            className="btn btn-xs btn-ghost"
                            onClick={() => toggleDoorBlocked(door, !allUnlockedBlocked)}
                          >
                            {allUnlockedBlocked ? "Open Door" : "Block Door"}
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
      </section>

      {/* Plan Preview & Push to WMS */}
      <section className="card bg-base-100 border border-base-300 shadow-sm">
        <div className="card-body p-4 space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="card-title text-lg">Set Staging Lanes (Preview &amp; Apply)</h2>
              <p className="text-xs text-base-content/65">
                {loadingDate
                  ? `Loading manifest for ${selectedDate}…`
                  : activeManifest
                    ? `Manifest ${activeManifest.manifestDate} Rev #${activeManifest.revision} (${activeManifest.routeCount} routes) + your current lane rules above.`
                    : `No saved Route Manifest for ${selectedDate || "this date"}. Load one from Route Planner first.`}
              </p>
              {initialWorkspace.manifestDates.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 mt-1.5">
                  <span className="text-[11px] text-base-content/60">Loaded manifests:</span>
                  {initialWorkspace.manifestDates.slice(0, 7).map((d) => (
                    <button
                      key={d.manifestDate}
                      type="button"
                      className={`btn btn-xs ${selectedDate === d.manifestDate ? "btn-primary" : "btn-ghost border border-base-300"}`}
                      onClick={() => void handleDateChange(d.manifestDate)}
                    >
                      {d.manifestDate} ({d.routeCount})
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-end gap-2">
              <label className="form-control">
                <span className="label-text text-xs mb-1">Manifest Date</span>
                <input
                  type="date"
                  className="input input-bordered input-sm"
                  value={selectedDate}
                  onChange={(e) => void handleDateChange(e.target.value)}
                />
              </label>

              <button
                type="button"
                className="btn btn-sm btn-outline btn-primary"
                disabled={!wmsConnected || !selectedDate || busy}
                onClick={() => void handlePreviewLivePlan()}
              >
                Preview Against WMS
              </button>

              {livePlan && !livePlan.plan.warnings.length && livePlan.plan.wmsOperations.length > 0 && (
                confirmApply ? (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      className="btn btn-sm btn-success"
                      disabled={busy}
                      onClick={() => void handleApplyPlan()}
                    >
                      Confirm Apply ({livePlan.plan.wmsOperations.length} calls)
                    </button>
                    <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => setConfirmApply(false)}>
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={busy}
                    onClick={() => setConfirmApply(true)}
                  >
                    Apply to WMS ({livePlan.plan.summary.changedCount} routes)
                  </button>
                )
              )}
            </div>
          </div>

          {displayedPlan && displayedPlan.warnings.length > 0 && (
            <div className="alert alert-warning text-xs">
              <ul className="list-disc pl-4 space-y-0.5">
                {displayedPlan.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
          )}

          {displayedPlan ? (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-2 text-xs">
                <span className="badge badge-neutral">{displayedPlan.summary.activeManifestRoutes} manifest routes</span>
                <span className="badge badge-primary badge-outline">{displayedPlan.summary.lockedCount} locked</span>
                <span className="badge badge-success badge-outline">{displayedPlan.summary.dynamicAssignedCount} dynamic</span>
                {livePlan && (
                  <>
                    <span className="badge badge-warning">{displayedPlan.summary.changedCount} to change</span>
                    <span className="badge badge-error badge-outline">{displayedPlan.summary.clearedCount} to clear</span>
                    <span className="badge badge-ghost">{displayedPlan.summary.unchangedCount} unchanged</span>
                  </>
                )}
              </div>

              <div className="overflow-x-auto max-h-[55vh]">
                <table className="table table-xs table-pin-rows">
                  <thead>
                    <tr>
                      <th>Route</th>
                      <th>Type</th>
                      <th className="text-right">Distance (km)</th>
                      <th>Current WMS Lane</th>
                      <th>Target Lane</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {displayedPlan.assignments.map((row) => (
                      <tr key={row.routeCode}>
                        <td className="font-mono font-semibold">{row.routeCode}</td>
                        <td>
                          {row.locked ? (
                            <span className="badge badge-primary badge-xs">Locked</span>
                          ) : row.onManifest ? (
                            <span className="badge badge-info badge-xs">Dynamic</span>
                          ) : (
                            <span className="badge badge-ghost badge-xs">Inactive</span>
                          )}
                        </td>
                        <td className="text-right font-mono">{row.distanceKm !== null ? row.distanceKm.toFixed(1) : "—"}</td>
                        <td className="font-mono text-base-content/70">{row.currentLane || "—"}</td>
                        <td className="font-mono font-semibold">{row.targetLane || "(Cleared)"}</td>
                        <td>
                          <span
                            className={`badge badge-xs ${
                              row.status === "unchanged"
                                ? "badge-ghost"
                                : row.status === "clear"
                                  ? "badge-error"
                                  : row.status === "move" || row.status === "assign"
                                    ? "badge-success"
                                    : "badge-warning"
                            }`}
                          >
                            {row.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="text-sm text-base-content/65 py-4">
              Select a date with a loaded Route Manifest and click <strong>Preview Against WMS</strong>.
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
