import type { ReactNode } from "react";
import type { DoorZone, DoorZones, StagingLaneRuleState } from "@/lib/staging-lanes-core";

const doors = Array.from({ length: 16 }, (_, index) => 16 - index);

const names = { employee: "Emp", ic: "IC", shared: "Both" };

export default function WarehouseFloor({ lanes, renderLane, renderDoor, zones, onZone }: {
  zones?: DoorZones;
  onZone?: (door: number, zone: DoorZone) => void;
  lanes: StagingLaneRuleState[];
  renderLane: (lane: StagingLaneRuleState) => ReactNode;
  renderDoor?: (door: number, lanes: StagingLaneRuleState[]) => ReactNode;
}) {
  const byDoor = new Map(doors.map(door => [door, lanes.filter(l => l.door === door).sort((a,b) => a.letter.localeCompare(b.letter))]));
  const other = lanes.filter(lane => !byDoor.has(lane.door));
  return (
    <div className="sl-scroll" tabIndex={0} role="region" aria-label="Warehouse floor, doors 16 through 1">
      <div className="sl-floor">
        {doors.map(door => {
          const slots = byDoor.get(door) ?? [];
          const zone = zones?.[door] ?? "shared";
          return (
            <div className="sl-bay" key={door} style={{gridColumn: door > 8 ? 17-door : 18-door}}>
              <strong>{door}</strong>
              {slots.length > 0 && (zones || onZone) && (onZone
                ? <select className="sl-zone" data-zone={zone} aria-label={"Zone for door " + door} value={zone}
                    onChange={e => onZone(door, e.target.value as DoorZone)}>
                    <option value="employee">Emp</option>
                    <option value="ic">IC</option>
                    <option value="shared">Both</option>
                  </select>
                : <span className="sl-zone" data-zone={zone}>{names[zone]}</span>)}
              {door === 16 || door === 15 ? <div className="sl-trailer">{door === 16 ? "Trash" : "Haul away"}</div> : null}
              {slots.map(renderLane)}
              {renderDoor?.(door, slots)}
            </div>
          );
        })}
        <div className="sl-office">Office</div>
      </div>
      {other.length > 0 && <div className="tf-row tf-divider">
        <strong>Other locations</strong>
        {other.map(lane => <div key={lane.lane}>{renderLane(lane)}</div>)}
      </div>}
    </div>
  );
}
