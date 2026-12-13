import { useState } from "react";
import type { StagingAssignmentRow, StagingLaneRuleState, StagingPlanResult } from "@/lib/staging-lanes-core";

const doors = Array.from({ length: 16 }, (_, index) => 16 - index);
const labels = {
  assign: "Assign", move: "Move", clear: "Clear", unchanged: "Keep",
  overflow: "No open lane", missing_in_wms: "Missing in WMS",
};

export default function WarehouseReview({ lanes, plan, applied }: { lanes: StagingLaneRuleState[]; plan: StagingPlanResult; applied: boolean }) {
  const [before, setBefore] = useState(false);
  const [selection, setSelection] = useState("");
  const [all, setAll] = useState(false);
  const byLane = (key: "currentLane" | "targetLane") => {
    const map = new Map<string, StagingAssignmentRow[]>();
    for (const row of plan.assignments) {
      const lane = row[key];
      if (lane) map.set(lane, [...(map.get(lane) ?? []), row]);
    }
    return map;
  };
  const current = byLane("currentLane");
  const target = byLane("targetLane");
  const byDoor = new Map(doors.map(door => [door, lanes.filter(l => l.door === door).sort((a,b) => a.letter.localeCompare(b.letter))]));
  const selected = lanes.find(row => row.lane === selection);
  const routes = (rows?: StagingAssignmentRow[]) => rows?.map(r => r.routeCode).join(" / ") || "Empty";
  const describe = (rows?: StagingAssignmentRow[]) => rows?.map(r => [r.routeCode, r.driverName].filter(Boolean).join(" · ")).join(", ") || "Empty";
  const visible = plan.assignments.filter(row => all || row.status !== "unchanged");
  const swaps = plan.wmsOperations.filter(op => op.phase === "clear_collision").length;
  return (
    <>
      <section className="tf-card">
        <div className="tf-row sl-between">
          <div><h2>Shakopee warehouse</h2><p className="tf-muted">804 Valley Park Drive · A is closest to the door</p></div>
          <div className="tf-row sl-switch">
            <button aria-pressed={before} onClick={() => setBefore(true)}>{applied ? "Before" : "Current WMS"}</button>
            <button aria-pressed={!before} onClick={() => setBefore(false)}>{applied ? "Verified WMS" : "Proposed"}</button>
          </div>
        </div>
        <div className="sl-scroll" tabIndex={0} role="region" aria-label="Warehouse floor, doors 16 through 1">
          <div className="sl-floor">
            {doors.map(door => (
              <div className="sl-bay" key={door} style={{gridColumn: door > 8 ? 17-door : 18-door}}>
                <strong>{door}</strong>
                {door === 16 || door === 15 ? <div className="sl-trailer">{door === 16 ? "Trash" : "Haul away"}</div> : null}
                {byDoor.get(door)?.map(lane => {
                  const prev = current.get(lane.lane);
                  const next = target.get(lane.lane);
                  const occupants = before ? prev : next;
                  const changed = routes(prev) !== routes(next);
                  const state = changed ? (occupants ? "move" : "clear") : lane.blocked ? "blocked" : lane.lockedRoute ? "locked" : "open";
                  const detail = [lane.lane, lane.blocked ? "Blocked" : lane.lockedRoute ? "Locked" : "", describe(prev) + " → " + describe(next)].filter(Boolean).join(" · ");
                  return (
                    <button key={lane.lane} className="sl-slot" data-kind={state} title={detail} aria-label={detail}
                      aria-pressed={selection === lane.lane} onClick={() => setSelection(lane.lane)}>
                      <span>{lane.letter}{lane.lockedRoute ? " ◆" : ""}</span>
                      {occupants ? routes(occupants) : lane.blocked ? "×" : changed ? "Empty" : "–"}
                    </button>
                  );
                })}
              </div>
            ))}
            <div className="sl-office">Office</div>
          </div>
        </div>
        <div className="tf-row sl-key">
          <span data-kind="move">Changed</span><span data-kind="clear">Vacated</span>
          <span data-kind="locked">◆ Locked</span><span data-kind="blocked">× Blocked</span><span data-kind="open">Unchanged</span>
        </div>
        <p className="tf-muted" aria-live="polite">{selected
          ? <><strong>{selection}</strong> · {selected.lockedRoute ? "Locked to " + selected.lockedRoute : selected.blocked ? "Blocked" : "Open pool"} · {describe(current.get(selection))} → {describe(target.get(selection))}</>
          : "Select a lane to see the route and driver before and after the change."}</p>
      </section>
      <section className="tf-card">
        <div className="tf-row sl-between">
          <h2>{plan.summary.changedCount - plan.summary.clearedCount} {applied ? "assigned" : "to assign"} · {plan.summary.clearedCount} {applied ? "cleared" : "to clear"} · {plan.summary.unchangedCount} unchanged</h2>
          <button onClick={() => setAll(!all)}>{all ? "Changes only" : "Show all routes"}</button>
        </div>
        {visible.length > 0 && <div className="sl-scroll">
          <table className="sl-table">
            <thead><tr><th>Route</th><th>Driver</th><th>{applied ? "Before" : "Current"}</th><th>{applied ? "Verified WMS" : "Proposed"}</th><th>Action</th></tr></thead>
            <tbody>{visible.map(row => <tr key={row.routeCode}>
              <td><strong>{row.routeCode}</strong>{row.locked ? " ◆" : ""}</td>
              <td>{row.driverName || "—"}</td><td>{row.currentLane || "—"}</td>
              <td><strong>{row.targetLane || "—"}</strong></td><td>{labels[row.status]}</td>
            </tr>)}</tbody>
          </table>
        </div>}
        {!applied && swaps > 0 && <p className="tf-muted">WMS will temporarily clear {swaps} occupied {swaps === 1 ? "lane" : "lanes"} before assigning the new routes to prevent overlaps.</p>}
      </section>
    </>
  );
}
