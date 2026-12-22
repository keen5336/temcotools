"use client";

import { useRouter } from "next/navigation";
import WarehouseFloor from "./WarehouseFloor";
import { WorkflowFrame } from "@/components/workflow/Workflow";
import { useMemo, useState } from "react";
import { useApiRelays } from "@/components/api-relay/ApiRelayProvider";
import type {
  StagingLaneConfigState,
  StagingLaneRuleState,
  StagingPlanResult,
} from "@/lib/staging-lanes";
import { computeStagingPlan, lanePools, routeGroup, sortOpenLanes, type DoorZones } from "@/lib/staging-lanes-core";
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

export default function StagingLanesClient({ initialWorkspace }: { initialWorkspace: WorkspaceData }) {
  const router = useRouter();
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
  const [minLockRouteNum, setMinLockRouteNum] = useState(21);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const wmsConnection = useMemo(
    () => api.status?.connections.find((c) => c.relayId === "wms" && c.ready) ?? null,
    [api.status],
  );
  const wmsConnected = Boolean(wmsConnection);

  const { pools, openOrderMap } = useMemo(() => {
    const pools = lanePools(sortOpenLanes(lanes, config), config.doorZones);
    const openOrderMap = new Map<string, number>();
    for (const pool of Object.values(pools)) {
      pool.forEach((l, idx) => openOrderMap.set(l.lane, idx + 1));
    }
    return { pools, openOrderMap };
  }, [lanes, config]);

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
    setMessage("");
    setDirty(true);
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
    setMessage("");
    setDirty(true);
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
      setSelectedLane(null);
      setDirty(false);
      setMessage("Saved door zones, lane rules and locks.");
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
      setSelectedLane(null);
      setDirty(false);
      setMessage(
        `Locked ${json.lockedAdded?.length ?? 0} route(s) >= SH${minLockRouteNum} to their current WMS lanes.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to sync locks from WMS.");
    } finally {
      setBusy(false);
    }
  }

  async function handleDateChange(nextDate: string) {
    setSelectedDate(nextDate);
    if (!nextDate) {
      setActiveManifest(null);
      setManifestRoutes(null);
      return;
    }
    setActiveManifest(null);
    setManifestRoutes(null);
    setError("");
    setLoadingDate(true);
    try {
      const res = await fetch(`/api/staging-lanes?date=${encodeURIComponent(nextDate)}`);
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        manifest?: WorkspaceData["manifest"];
        previewPlan?: StagingPlanResult | null;
      };
      if (!res.ok || !json.ok) throw new Error(json.error || "Unable to load the manifest.");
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
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load the manifest.");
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

  function editConfig(change: Partial<StagingLaneConfigState>) {
    setConfig(current => ({ ...current, ...change }));
    setMessage("");
    setDirty(true);
  }

  function setLayout(layout: "split" | "short" | "shared") {
    const doorZones: DoorZones = {};
    for (const { door } of lanes) {
      if (layout === "shared" || door < 4 || door > 14) continue;
      const ic = layout === "split" ? door <= 8 : door === 9 || door === 10;
      doorZones[door] = ic ? "ic" : "employee";
    }
    editConfig({ doorZones });
  }

  function openStaging() {
    if (!dirty || window.confirm("Discard unsaved lane rules and open staging?")) {
      router.push("/tools/staging-lanes?date=" + encodeURIComponent(selectedDate));
    }
  }

  const selected = activeLaneObj;
  return (
    <WorkflowFrame action="rules" navigation={{ staging: openStaging, rules: () => {} }} busy={busy}
      header={<button disabled={busy} onClick={openStaging}>Set staging lanes →</button>}>
      <div className="tf-row sl-between">
        <h1>Lane rules &amp; locks</h1>
        <button className="tf-primary" disabled={busy || !dirty} onClick={saveConfiguration}>
          {busy ? "Saving…" : dirty ? "Save rules & locks" : "Rules saved"}
        </button>
      </div>
      {error && <p role="alert" className="tf-notice tf-error">{error}</p>}
      {message && <p role="status" className="tf-notice tf-good">{message}</p>}
      <fieldset className="tf-stack" disabled={busy}>
        <section className="tf-card">
          <div className="tf-row sl-between">
            <h2>Shakopee warehouse</h2>
            <div className="tf-row sl-key">
              <span data-kind="open">{counts.open} open</span>
              <span data-kind="locked">◆ {counts.locked} locked</span>
              <span data-kind="blocked">× {counts.blocked} blocked</span>
            </div>
          </div>
          <div className="tf-row sl-layout">
            <strong>Door zones</strong>
            <button onClick={() => setLayout("split")}>ICs at 4–8</button>
            <button onClick={() => setLayout("short")}>Short day · ICs at 9–10</button>
            <button onClick={() => setLayout("shared")}>Share all doors</button>
          </div>
          <p className="tf-muted">Choose a layout or set each door below. Employees use SH01–SH20 and ICs use SH21+. Locks always win. Blocked lanes stay blocked. Saved zones apply until you change them.</p>
          <div className="tf-row sl-key" aria-live="polite">
            <span data-zone="employee">Emp · {pools.employee.length} open</span>
            <span data-zone="ic">IC · {pools.ic.length} open</span>
            <span data-zone="shared">Both · {pools.shared.length} open</span>
          </div>
          <WarehouseFloor lanes={lanes} zones={config.doorZones}
            onZone={(door, zone) => editConfig({ doorZones: { ...config.doorZones, [door]: zone } })}
            renderLane={lane => {
            const kind = lane.lockedRoute ? "locked" : lane.blocked ? "blocked" : "open";
            const label = lane.lockedRoute || (lane.blocked ? "×" : "#" + openOrderMap.get(lane.lane));
            return <button className="sl-slot" key={lane.lane} data-kind={kind} aria-pressed={lane.lane === selectedLane}
              aria-label={lane.lane + " · " + kind + " " + label} onClick={() => openLaneEditor(lane)}>
              <span>{lane.letter}{lane.lockedRoute ? " ◆" : ""}</span>{label}
            </button>;
          }} renderDoor={(door, slots) => {
            const free = slots.filter(lane => !lane.lockedRoute);
            const block = free.some(lane => !lane.blocked);
            const label = block ? "Block" : "Open";
            return free.length > 0 && <button className="sl-door-button" aria-label={label + " unlocked lanes at door " + door}
              onClick={() => toggleDoorBlocked(door, block)}>{label}</button>;
          }}/>
          <p className="tf-muted">Select a lane to lock or block it. A is closest to the door. The longest route gets #1 in its zone. Shared lanes fill last.</p>
          {selected && <div className="tf-row tf-divider">
            <strong>{selected.lane}</strong>
            <input aria-label="Route to lock" maxLength={32} placeholder="SH25" value={routeDraft}
              style={{width:120}} onChange={e => setRouteDraft(e.target.value.toUpperCase())}/>
            <button disabled={!routeDraft.trim()} className="tf-primary"
              onClick={() => updateLane(selected.lane, { lockedRoute: routeDraft.trim() })}>Set lock</button>
            {selected.lockedRoute
              ? <button onClick={() => { setRouteDraft(""); updateLane(selected.lane, { lockedRoute: null }); }}>Unlock</button>
              : <button onClick={() => updateLane(selected.lane, { blocked: !selected.blocked })}>
                  {selected.blocked ? "Unblock lane" : "Block lane"}
                </button>}
            <button onClick={() => setSelectedLane(null)}>Close</button>
          </div>}
        </section>
        <section className="tf-card">
          <h2>Assignment rules</h2>
          <div className="tf-fields">
            <label className="tf-field">Fill order
              <select value={config.fillStrategy} onChange={e => editConfig({ fillStrategy: e.target.value as StagingLaneConfigState["fillStrategy"] })}>
                <option value="letter_first">Letter first · all A lanes, then B</option>
                <option value="door_first">Door first · A to E at each door</option>
              </select>
            </label>
            <label className="tf-field">Door direction
              <select value={config.doorDirection} onChange={e => editConfig({ doorDirection: e.target.value as StagingLaneConfigState["doorDirection"] })}>
                <option value="desc">High to low · 13 → 9</option>
                <option value="asc">Low to high · 9 → 13</option>
              </select>
            </label>
            <label className="tf-row"><input type="checkbox" checked={config.clearInactiveRoutes}
              onChange={e => editConfig({ clearInactiveRoutes: e.target.checked })}/>Clear inactive, unlocked routes</label>
          </div>
          <div className="tf-row tf-divider sl-between">
            <h3>Import locks from WMS</h3>
            {wmsConnected ? <span className="tf-muted">Connected · {wmsConnection?.dmpUser || "WMS"}</span>
              : <a className="tf-text-link" href="/configuration" target="_blank" rel="noopener noreferrer">Connect WMS ↗</a>}
          </div>
          <p className="tf-muted">Save your edits first. Importing immediately saves matching routes at their current WMS lanes in TemcoTools.</p>
          <div className="tf-row">
            <label className="tf-row">Starting at SH
              <input type="number" min={1} max={999} value={minLockRouteNum}
                onChange={e => setMinLockRouteNum(Math.max(1, Number(e.target.value)))}/>
            </label>
            <button disabled={!wmsConnected || dirty || minLockRouteNum > 999} onClick={handleSyncLocksFromWms}>Import &amp; save locks</button>
          </div>
        </section>
      </fieldset>
      <section className="tf-card">
        <div className="tf-row sl-between">
          <h2>Preview with a saved manifest</h2>
          <input aria-label="Manifest date" type="date" disabled={loadingDate} value={selectedDate}
            onChange={e => void handleDateChange(e.target.value)}/>
        </div>
        <p className="tf-muted">This preview includes unsaved edits. Save your rules and select Set Staging Lanes to compare with WMS and approve changes.</p>
        <div className="tf-row sl-switch">
          {initialWorkspace.manifestDates.slice(0, 7).map(d => <button key={d.manifestDate} disabled={loadingDate}
            aria-pressed={selectedDate === d.manifestDate} onClick={() => void handleDateChange(d.manifestDate)}>
            {d.manifestDate} · {d.routeCount} routes
          </button>)}
        </div>
        {activeManifest && localPreviewPlan ? <>
          <strong>Revision {activeManifest.revision} · {activeManifest.routeCount} routes · {localPreviewPlan.summary.lockedCount} locked · {localPreviewPlan.summary.dynamicAssignedCount} dynamic</strong>
          {localPreviewPlan.warnings.map(w => <p key={w} className="tf-notice">{w}</p>)}
          <div className="sl-scroll">
            <table className="sl-table">
              <thead><tr><th>Route</th><th>Driver</th><th>Distance</th><th>Rule</th><th>Proposed lane</th></tr></thead>
              <tbody>{localPreviewPlan.assignments.map(row => <tr key={row.routeCode}>
                <td>{row.routeCode}</td><td>{row.driverName || "—"}</td><td>{row.distanceKm === null ? "—" : row.distanceKm.toFixed(1) + " km"}</td>
                <td>{row.locked ? "Locked" : routeGroup(row.routeCode) === "ic" ? "IC" : routeGroup(row.routeCode) === "employee" ? "Employee" : "Shared only"}</td><td><strong>{row.targetLane || "No open lane"}</strong></td>
              </tr>)}</tbody>
            </table>
          </div>
        </> : <p className="tf-muted">{loadingDate ? "Loading manifest…" : "No manifest selected for preview. Choose a saved date above."}</p>}
      </section>
    </WorkflowFrame>
  );
}
