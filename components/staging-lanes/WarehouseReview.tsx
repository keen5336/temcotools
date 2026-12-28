import { useState, type CSSProperties, type DragEvent } from "react";
import { routeGroup, type StagingAssignmentRow as Row, type StagingLaneRuleState } from "@/lib/staging-lanes-core";
import { moveRoute } from "@/lib/staging-editor";
import WarehouseFloor from "./WarehouseFloor";

function info(r: Row) {
  const group = routeGroup(r.routeCode);
  return [group === "ic" ? "IC" : group === "employee" ? "EMP" : "SH??",
    r.distanceKm == null ? null : r.distanceKm.toFixed(1) + " km", !r.wmsUid && "Local only"].filter(Boolean).join(" · ");
}

export default function WarehouseReview({ lanes, rows, byLane, busy, onMove }: {
  lanes: StagingLaneRuleState[]; rows: Row[]; byLane: Map<string, Row[]>; busy: boolean; onMove: (rows: Row[]) => void;
}) {
  const [moving, setMoving] = useState("");
  const [hover, setHover] = useState("");
  const [notice, setNotice] = useState("");
  // Undo, Clear board and Auto-arrange can replace the layout mid-selection.
  const [previousRows, setPreviousRows] = useState(rows);
  if (previousRows !== rows) {
    setPreviousRows(rows);
    setMoving("");
    setHover("");
    setNotice("");
  }
  const selected = rows.find(r => r.routeCode === moving);
  const unassigned = rows.filter(r => !r.targetLane);
  const manifest = unassigned.filter(r => r.onManifest);
  const outside = rows.filter(r => r.targetLane && !lanes.some(l => l.lane === r.targetLane));
  // Reserve the same space in every bay, even when several routes claim one slot.
  const capacity = Math.max(2, ...lanes.map(l => byLane.get(l.lane)?.length ?? 0));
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
    const conflict = !!r.targetLane && (byLane.get(r.targetLane)?.length ?? 0) > 1;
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
      {conflict ? !r.wmsUid && <small>Local only</small> : <small>{info(r)}</small>}
      {outside.includes(r) && <small>{r.targetLane}</small>}
    </button>;
  }
  return <div className="sl-editor" style={{"--sl-slot-height": (20 + capacity * 32) + "px"} as CSSProperties} onKeyDown={e => { if (e.key === "Escape") { setMoving(""); setNotice(""); } }}>
    <div className="tf-row sl-between">
      <strong>Unassigned ({unassigned.length})</strong>
      <span aria-live="polite" className="tf-muted">{notice || (selected
        ? [moving, selected.targetLane, info(selected), selected.driverName, "Choose a slot or tap again to cancel"].filter(Boolean).join(" · ")
        : "Drag or tap a route, then choose a slot. Occupied slots swap.")}</span>
    </div>
    <div className="sl-tray" {...dropProps(null)}>
      <div className="sl-tray-row">
        <button type="button" className="sl-park" disabled={busy || !selected?.targetLane} onClick={() => move(null)}>
          {selected?.targetLane ? "Unassign " + moving : "Drop here to unassign"}
        </button>
        {unassigned.filter(r => !r.onManifest).map(route)}
      </div>
      {!!manifest.length && <div className="sl-tray-row sl-manifest" role="group" aria-label="Unassigned manifest routes">
        <strong>Manifest ({manifest.length})</strong>
        {manifest.map(route)}
      </div>}
    </div>
    {!!outside.length && <div className="tf-row"><strong>Other WMS locations</strong>{outside.map(route)}</div>}
    <WarehouseFloor lanes={lanes} renderLane={lane => {
      const occupants = byLane.get(lane.lane) ?? [];
      const conflict = occupants.length > 1;
      const location = lane.lane.replace(/^STG-/, "");
      const gridRow = /^[A-Z]$/.test(lane.letter) ? lane.letter.charCodeAt(0) - 65 + 2 : undefined;
      return <div className="sl-cell" key={lane.lane} style={{gridRow}} {...dropProps(lane.lane)}
        data-conflict={conflict} role="group" aria-label={lane.lane + (conflict ? " · Multiple routes" : "")}>
        <button className="sl-destination" type="button" aria-label={"Move to " + lane.lane}
          disabled={busy || !selected || conflict} onClick={() => move(lane.lane)}>
          {conflict && <span aria-hidden="true">⚠ </span>}{location}
        </button>
        {occupants.map(route)}
      </div>;
    }}/>
  </div>;
}
