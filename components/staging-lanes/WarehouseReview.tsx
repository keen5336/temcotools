import { useState } from "react";
import { pendingTruck, routeGroup, type StagingAssignmentRow, type StagingLaneRuleState, type StagingPlanResult } from "@/lib/staging-lanes-core";
import WarehouseFloor from "./WarehouseFloor";

const labels = {
  assign: "Assign", move: "Move", clear: "Clear", unchanged: "Keep",
  overflow: "No open lane", missing_in_wms: "Missing in WMS",
};

function groupLabel(code: string) {
  const group = routeGroup(code);
  return group === "ic" ? "IC" : group === "employee" ? "EMP" : "SH??";
}

export default function WarehouseReview({ board, lanes, plan, applied, draft, busy, onMove, onUndo, onReset, onReview }: {
  board: Record<string,string>; lanes: StagingLaneRuleState[]; plan: StagingPlanResult; applied: boolean;
  draft?: StagingAssignmentRow[]; busy: boolean;
  onMove: (rows: StagingAssignmentRow[]) => void; onUndo: () => void; onReset?: () => void; onReview: () => void;
}) {
  const rows = draft ?? plan.assignments;
  const [moving, setMoving] = useState("");
  const [hover, setHover] = useState("");
  const [notice, setNotice] = useState("");
  const [before, setBefore] = useState(false);
  const [selection, setSelection] = useState("");
  const [all, setAll] = useState(false);
  const byLane = (key: "currentLane" | "targetLane") => {
    const map = new Map<string, StagingAssignmentRow[]>();
    for (const row of rows) {
      const lane = row[key];
      if (lane) map.set(lane, [...(map.get(lane) ?? []), row]);
    }
    return map;
  };
  const current = byLane("currentLane");
  const target = byLane("targetLane");
  const editable = !before && !applied && !busy;
  const available = (lane: StagingLaneRuleState) => !lane.blocked;
  function move(code: string, lane: StagingLaneRuleState) {
    const source = rows.find(r => r.routeCode === code && r.onManifest);
    const other = target.get(lane.lane)?.find(r => r.onManifest);
    if (!editable || !source || !available(lane) || (other && !source.targetLane)) {
      setNotice("Choose an unblocked lane. Routes without a lane need an empty destination.");
      return;
    }
    setMoving("");
    setSelection(lane.lane);
    if (source === other) { setNotice(""); return; }
    onMove(rows.map(r => r === source ? { ...r, targetLane: lane.lane } :
      r === other ? { ...r, targetLane: source.targetLane } :
      !r.onManifest && r.targetLane === lane.lane ? { ...r, targetLane: null } : r));
    setNotice(code + " → " + lane.lane + (other ? " · " + other.routeCode + " → " + source.targetLane : ""));
  }
  const selected = lanes.find(row => row.lane === selection);
  const routes = (rows?: StagingAssignmentRow[]) => rows?.map(r => r.routeCode).join(" / ") || "Empty";
  const describe = (rows?: StagingAssignmentRow[]) => rows?.map(r => [groupLabel(r.routeCode), r.routeCode, r.distanceKm == null ? null : r.distanceKm.toFixed(1) + " km", r.driverName].filter(Boolean).join(" · ")).join(", ") || "Empty";
  const visible = plan.assignments.filter(row => all || row.status !== "unchanged" || (row.onManifest && board[row.routeCode] !== row.targetLane));
  const sets = plan.wmsOperations.filter(op => op.phase === "assign").length;
  const hasTrucks = plan.pending > 0;
  const links = plan.links.filter(l => l.truck || l.previousLane);
  const moves = links.filter(l => l.previousLane && l.previousLane !== l.lane);
  const swaps = plan.wmsOperations.filter(op => op.phase === "clear_collision").length;
  return (
    <>
      {!draft && moves.length > 0 && <div className="tf-notice" role="alert">
        <strong>Check staged freight · {moves.length} lane {moves.length === 1 ? "move" : "moves"}</strong>
        {moves.map(l => <p key={l.routeId}>{l.truck || l.previousCode} → {l.routeCode} · {l.previousLane} → {l.lane}</p>)}
        <p>Check items already staged and replace labels showing the old lane.</p>
      </div>}
      {plan.removed.map(r => <p className="tf-notice" key={r.routeId}>
        Route ID {r.routeId} ({r.routeCode}) is no longer on the manifest. Check freight at {r.lane}.
      </p>)}
      <section className="tf-card" data-trucks={hasTrucks}>
        <div className="tf-row sl-between">
          <div><h2>Shakopee warehouse</h2><p className="tf-muted">A is closest to the door. EMP = SH01–20 · IC = SH21+ · ◆ Rule default</p></div>
          {!draft && <div className="tf-row sl-switch">
            <button aria-pressed={before} onClick={() => { setBefore(true); setMoving(""); setNotice(""); }}>{applied ? "Before" : "Current WMS"}</button>
            <button aria-pressed={!before} onClick={() => setBefore(false)}>{applied ? "Saved plan" : "Proposed"}</button>
          </div>}
        </div>
        {!before && !applied && <>
          <div className="tf-row sl-between">
            <p className="tf-muted">Drag a route or select it and tap its destination. Occupied lanes swap. Moves can override locks and zones for this dispatch only.</p>
            <div className="tf-row">
              {moving && <button onClick={() => { setMoving(""); setNotice(""); }}>Cancel move</button>}
              {draft && <button disabled={busy} onClick={() => { setMoving(""); setNotice(""); onUndo(); }}>Undo</button>}
              {onReset && <button disabled={busy} onClick={() => { setMoving(""); setNotice(""); onReset(); }}>Reset moves</button>}
              {draft && <button className="tf-primary" disabled={busy} onClick={onReview}>Review changes</button>}
            </div>
          </div>
          {rows.filter(r => r.onManifest && !r.targetLane).map(r => <button key={r.routeCode} disabled={busy}
            aria-pressed={moving === r.routeCode} onClick={() => { setMoving(r.routeCode); setNotice(""); }}>
            Place {r.routeCode} in an empty lane</button>)}
          <div aria-live="polite" className="sl-guidance">{notice || (moving ? "Choose a lane for " + moving :
            draft ? "Unsaved moves" : plan.links.some(l => l.manual) ? "One-day exceptions · " + plan.links.filter(l => l.manual).map(l => l.routeCode + " → " + l.lane).join(" · ") : "")}</div>
        </>}
        <WarehouseFloor lanes={lanes} zones={plan.doorZones} renderLane={lane => {
          const prev = current.get(lane.lane);
          const next = target.get(lane.lane);
          const occupants = before ? prev : next;
          const changed = routes(prev) !== routes(next);
          const movable = editable && available(lane) && next?.length === 1 && next[0].onManifest;
          const canDrop = editable && !!moving && available(lane) && (!next?.some(r => r.onManifest) || !!rows.find(r => r.routeCode === moving)?.targetLane);
          const state = changed ? (occupants ? "move" : "clear") : lane.blocked ? "blocked" : lane.lockedRoute ? "locked" : "open";
          const detail = [lane.lane, lane.blocked ? "Blocked" : lane.lockedRoute ? "Locked" : "", describe(prev) + " → " + describe(next)].filter(Boolean).join(" · ");
          return (
            <button key={lane.lane} className="sl-slot" data-kind={state} title={detail} aria-label={detail}
              draggable={!!movable} data-drop={canDrop && hover === lane.lane} data-active={!!moving && next?.[0]?.routeCode === moving}
              onDragStart={e => {
                if (!movable) { e.preventDefault(); return; }
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("application/x-temco-route", next[0].routeCode);
                setMoving(next[0].routeCode); setNotice("");
              }}
              onDragOver={e => { if (canDrop) { e.preventDefault(); setHover(lane.lane); } }}
              onDragLeave={() => setHover("")}
              onDragEnd={() => { setMoving(""); setHover(""); }}
              onDrop={e => {
                e.preventDefault(); setHover("");
                if (canDrop && e.dataTransfer.getData("application/x-temco-route") === moving) move(moving, lane);
              }}
              aria-pressed={selection === lane.lane} onClick={() => {
                setSelection(lane.lane);
                if (moving) move(moving, lane);
                else if (movable) { setNotice(""); setMoving(next[0].routeCode); }
              }}>
              <span>{lane.letter}{lane.lockedRoute ? " ◆" : ""}</span>
              {occupants ? occupants.map(r => <strong key={r.routeCode}>
                <span>{groupLabel(r.routeCode)}</span><br/>{r.routeCode}<br/>
                <span>{r.distanceKm == null ? (r.onManifest ? "— km" : "Inactive") : r.distanceKm.toFixed(1) + " km"}</span>
              </strong>) : lane.blocked ? "×" : changed ? "Empty" : "–"}
            </button>
          );
        }}/>
        <div className="tf-row sl-key">
          <span data-kind="move">Changed</span><span data-kind="clear">Vacated</span>
          <span data-kind="locked">◆ Locked</span><span data-kind="blocked">× Blocked</span><span data-kind="open">Unchanged</span>
        </div>
        <p className="tf-muted" aria-live="polite">{selected
          ? <><strong>{selection}</strong> · {selected.lockedRoute ? "Locked to " + selected.lockedRoute : selected.blocked ? "Blocked" : "Open pool"} · {describe(current.get(selection)) + " → "}{describe(target.get(selection))}</>
          : "Select a lane to see the route and driver before and after the change."}</p>
      </section>
      {!draft && links.length > 0 && <section className="tf-card">
        <h2>{hasTrucks ? "Truck lanes" : "Truck to SH mapping"}</h2>
        <div className="sl-scroll"><table className="sl-table">
          <thead><tr><th>Truck</th><th>Route ID</th><th>SH route</th><th>Saved lane</th><th>Target lane</th></tr></thead>
          <tbody>{links.map(l => <tr key={l.routeId}>
            <td>{l.truck ?? "—"}</td><td>{l.routeId}</td><td>{l.routeCode.startsWith("TRUCK-") ? "SH??" : l.routeCode}</td>
            <td>{l.previousLane ?? "—"}</td><td><strong>{l.lane}</strong>{l.previousLane && l.previousLane !== l.lane && " · Move"}</td>
          </tr>)}</tbody>
        </table></div>
      </section>}
      {!draft && <section className="tf-card">
        <div className="tf-row sl-between">
          <h2>{sets} {applied ? "assigned" : "to assign"} · {plan.summary.clearedCount} {applied ? "cleared" : "to clear"} · {plan.summary.unchangedCount} unchanged</h2>
          <button onClick={() => setAll(!all)}>{all ? "Changes only" : "Show all routes"}</button>
        </div>
        {visible.length > 0 && <div className="sl-scroll">
          <table className="sl-table">
            <thead><tr><th>Route</th><th>Driver</th><th>Distance</th><th>{applied ? "Before" : "Current"}</th><th>{applied ? "Saved plan" : "Proposed"}</th><th>Board</th><th>Action</th></tr></thead>
            <tbody>{visible.map(row => <tr key={row.routeCode}>
              <td><strong>{groupLabel(row.routeCode)} · {row.routeCode}</strong>{row.locked ? " ◆" : ""}</td>
              <td>{row.driverName || "—"}</td><td>{row.distanceKm === null ? "—" : row.distanceKm.toFixed(1) + " km"}</td><td>{row.currentLane || "—"}</td>
              <td><strong>{row.targetLane || "—"}</strong></td><td>{row.onManifest ? (board[row.routeCode] ?? "Missing") || "No Loc" : "—"}</td><td>{pendingTruck(row.routeCode) ? "Local only" : row.deferred ? "Deferred" : labels[row.status]}</td>
            </tr>)}</tbody>
          </table>
        </div>}
        {!applied && swaps > 0 && <p className="tf-muted">WMS will temporarily clear {swaps} occupied {swaps === 1 ? "lane" : "lanes"} before assigning the new routes to prevent overlaps.</p>}
      </section>}
    </>
  );
}
