import { useState, type DragEvent } from "react";
import { routeGroup, type StagingAssignmentRow as Row, type StagingLaneRuleState } from "@/lib/staging-lanes-core";
import { moveRoute } from "@/lib/staging-editor";
import WarehouseFloor from "./WarehouseFloor";

function info(r: Row) {
  const group = routeGroup(r.routeCode);
  return [group === "ic" ? "IC" : group === "employee" ? "EMP" : "SH??",
    r.distanceKm == null ? null : r.distanceKm.toFixed(1) + " km", !r.wmsUid && "Local only"].filter(Boolean).join(" · ");
}

export default function WarehouseReview({ lanes, rows, busy, onMove }: {
  lanes: StagingLaneRuleState[]; rows: Row[]; busy: boolean; onMove: (rows: Row[]) => void;
}) {
  const [moving, setMoving] = useState("");
  const [hover, setHover] = useState("");
  const [notice, setNotice] = useState("");
  const selected = rows.find(r => r.routeCode === moving);
  const unassigned = rows.filter(r => !r.targetLane);
  const outside = rows.filter(r => r.targetLane && !lanes.some(l => l.lane === r.targetLane));
  function move(lane: string | null) {
    if (!selected || busy) return;
    try {
      if (lane && outside.includes(selected) && rows.some(r => r.targetLane === lane)) {
        setNotice("Move this route into an empty slot or unassign it first.");
        return;
      }
      const next = moveRoute(rows, moving, lane);
      if (next !== rows) onMove(next);
      setMoving("");
      setNotice("");
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Choose another lane.");
    }
  }
  function dropProps(lane: string | null) {
    const id = lane ?? "tray";
    return {
      "data-drop": hover === id,
      onDragOver(e: DragEvent) { if (selected && !busy) { e.preventDefault(); setHover(id); } },
      onDragLeave() { setHover(""); },
      onDrop(e: DragEvent) {
        e.preventDefault();
        setHover("");
        if (moving && e.dataTransfer.getData("application/x-temco-route") === moving) move(lane);
      },
    };
  }
  function route(r: Row) {
    const label = [r.routeCode, info(r), r.driverName, r.targetLane || "Unassigned"].filter(Boolean).join(" · ");
    return <button key={r.routeCode} type="button" className="sl-route" title={label} aria-label={label}
      disabled={busy} draggable={!busy} aria-pressed={moving === r.routeCode}
      data-manifest={r.onManifest} data-changed={r.currentLane !== r.targetLane}
      onDragStart={e => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("application/x-temco-route", r.routeCode);
        setMoving(r.routeCode); setNotice("");
      }}
      onDragEnd={() => { setMoving(""); setHover(""); }}
      onClick={() => {
        setNotice("");
        if (moving === r.routeCode) setMoving("");
        else if (selected && r.targetLane && !outside.includes(r)) move(r.targetLane);
        else { setMoving(r.routeCode); }
      }}>
      <strong>{r.routeCode}</strong>
      <small>{info(r)}</small>
      {outside.includes(r) && <small>{r.targetLane}</small>}
    </button>;
  }
  return <div className="sl-editor" onKeyDown={e => { if (e.key === "Escape") { setMoving(""); setNotice(""); } }}>
    <div className="tf-row sl-between">
      <strong>Unassigned ({unassigned.length})</strong>
      <span aria-live="polite" className="tf-muted">{notice || (selected
        ? [moving, selected.driverName, "Select a destination or tap again to cancel"].filter(Boolean).join(" · ")
        : "Drag or tap a route, then choose a slot. Occupied slots swap.")}</span>
    </div>
    <div className="sl-tray" {...dropProps(null)}>
      <button type="button" className="sl-park" disabled={busy || !selected?.targetLane} onClick={() => move(null)}>
        {selected?.targetLane ? "Unassign " + moving : "Drop here to unassign"}
      </button>
      {unassigned.map(route)}
    </div>
    {!!outside.length && <div className="tf-row"><strong>Other WMS locations</strong>{outside.map(route)}</div>}
    <WarehouseFloor lanes={lanes} renderLane={lane => {
      const occupants = rows.filter(r => r.targetLane === lane.lane);
      return <div className="sl-cell" key={lane.lane} {...dropProps(lane.lane)}>
        <button className="sl-destination" type="button" aria-label={"Move to " + lane.lane}
          disabled={busy || !selected} onClick={() => move(lane.lane)}>{lane.letter}</button>
        {occupants.map(route)}
      </div>;
    }}/>
  </div>;
}
