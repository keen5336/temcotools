import type { ReactNode } from "react";
import type { StagingLaneRuleState } from "@/lib/staging-lanes-core";

const doors = Array.from({ length: 16 }, (_, index) => 16 - index);

export default function WarehouseFloor({ lanes, renderLane, renderDoor }: {
  lanes: StagingLaneRuleState[];
  renderLane: (lane: StagingLaneRuleState) => ReactNode;
  renderDoor?: (door: number, lanes: StagingLaneRuleState[]) => ReactNode;
}) {
  const byDoor = new Map(doors.map(door => [door, lanes.filter(l => l.door === door).sort((a,b) => a.letter.localeCompare(b.letter))]));
  const other = lanes.filter(lane => !byDoor.has(lane.door));
  return (
    <div className="sl-scroll" tabIndex={0} role="region" aria-label="Warehouse floor, doors 16 through 1">
      <div className="sl-floor">
        {doors.map(door => (
          <div className="sl-bay" key={door} style={{gridColumn: door > 8 ? 17-door : 18-door}}>
            <strong>{door}</strong>
            {door === 16 || door === 15 ? <div className="sl-trailer">{door === 16 ? "Trash" : "Haul away"}</div> : null}
            {byDoor.get(door)?.map(renderLane)}
            {renderDoor?.(door, byDoor.get(door) ?? [])}
          </div>
        ))}
        <div className="sl-office">Office</div>
      </div>
      {other.length > 0 && <div className="tf-row tf-divider">
        <strong>Other locations</strong>
        {other.map(lane => <div key={lane.lane}>{renderLane(lane)}</div>)}
      </div>}
    </div>
  );
}
