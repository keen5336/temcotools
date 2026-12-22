import assert from "node:assert/strict";
import test from "node:test";
import {
  computeStagingPlan,
  defaultLaneBlocked,
  parseLaneParts,
  parseWmsWarehouseRoutesPayload,
  sortOpenLanes,
  stagingConfig,
  stagingConfigUpdateSchema,
  routeGroup,
  type StagingLaneRuleState,
} from "./staging-lanes-core";

function makeRules(lanes: string[], overrides: Record<string, Partial<StagingLaneRuleState>> = {}): StagingLaneRuleState[] {
  return lanes.map((lane) => {
    const { door, letter } = parseLaneParts(lane);
    return {
      lane,
      door,
      letter,
      blocked: defaultLaneBlocked(lane),
      lockedRoute: null,
      ...overrides[lane],
    };
  });
}

test("defaultLaneBlocked blocks 4-8, 13-14, 11-A, 12-A and keeps rest of 9-12 open", () => {
  assert.equal(defaultLaneBlocked("STG-4-A"), true);
  assert.equal(defaultLaneBlocked("STG-8-E"), true);
  assert.equal(defaultLaneBlocked("STG-11-A"), true);
  assert.equal(defaultLaneBlocked("STG-12-A"), true);
  assert.equal(defaultLaneBlocked("STG-13-B"), true);
  assert.equal(defaultLaneBlocked("STG-14-D"), true);
  assert.equal(defaultLaneBlocked("STG-9-A"), false);
  assert.equal(defaultLaneBlocked("STG-10-A"), false);
  assert.equal(defaultLaneBlocked("STG-11-B"), false);
  assert.equal(defaultLaneBlocked("STG-12-D"), false);
});

test("sortOpenLanes orders A's first across open doors when letter_first", () => {
  const rules = makeRules([
    "STG-8-A", "STG-9-A", "STG-9-B", "STG-10-A", "STG-10-B", "STG-11-A", "STG-11-B", "STG-12-A", "STG-12-B", "STG-13-A",
  ]);
  const open = sortOpenLanes(rules, { fillStrategy: "letter_first", doorDirection: "asc" });
  assert.deepEqual(
    open.map((l) => l.lane),
    ["STG-9-A", "STG-10-A", "STG-9-B", "STG-10-B", "STG-11-B", "STG-12-B"],
  );
});

test("computeStagingPlan assigns furthest employee routes up front, keeps locked ICs, clears inactive routes, and avoids swap collisions", () => {
  const rules = makeRules(
    ["STG-5-A", "STG-5-B", "STG-8-E", "STG-9-A", "STG-10-A", "STG-9-B", "STG-10-B"],
    {
      "STG-5-A": { blocked: false, lockedRoute: "SH25" },
    },
  );

  const wmsRoutes = parseWmsWarehouseRoutesPayload(
    JSON.stringify({
      Data: [
        { UID: 101, RouteNumber: "SH25", StagingLocation: "STG-5-A", PO_LoadingDock_UID: 0 },
        { UID: 102, RouteNumber: "SH17", StagingLocation: "STG-10-A", PO_LoadingDock_UID: 0 },
        { UID: 103, RouteNumber: "SH10", StagingLocation: "STG-9-A", PO_LoadingDock_UID: 0 },
        { UID: 104, RouteNumber: "SH13", StagingLocation: "STG-8-E", PO_LoadingDock_UID: 0 },
      ],
      Success: true,
    }),
  );

  const plan = computeStagingPlan({
    rules,
    config: { fillStrategy: "letter_first", doorDirection: "asc", clearInactiveRoutes: true },
    manifestRoutes: [
      { routeCode: "SH25", driverName: "IC SH25", totalDistance: "468.82" },
      { routeCode: "SH17", driverName: "EMP SH17", totalDistance: "502.52" },
      { routeCode: "SH10", driverName: "EMP SH10", totalDistance: "427.92" },
    ],
    wmsRoutes,
  });

  // SH25 stays locked on STG-5-A (unchanged)
  assert.equal(plan.assignments.find((a) => a.routeCode === "SH25")?.targetLane, "STG-5-A");
  assert.equal(plan.assignments.find((a) => a.routeCode === "SH25")?.status, "unchanged");

  // SH17 (502 km) gets STG-9-A, SH10 (427 km) gets STG-10-A (swap!)
  assert.equal(plan.assignments.find((a) => a.routeCode === "SH17")?.targetLane, "STG-9-A");
  assert.equal(plan.assignments.find((a) => a.routeCode === "SH10")?.targetLane, "STG-10-A");

  // Inactive SH13 gets cleared out
  assert.equal(plan.assignments.find((a) => a.routeCode === "SH13")?.status, "clear");

  // Operations: clear_inactive (SH13) -> clear_collision (SH17, SH10) -> assign (SH17->9-A, SH10->10-A)
  assert.equal(plan.wmsOperations[0].phase, "clear_inactive");
  assert.equal(plan.wmsOperations[0].routeNumber, "SH13");
  assert.equal(plan.wmsOperations[0].stagingLocation, "");
  assert.equal(plan.wmsOperations.filter((op) => op.phase === "clear_collision").length, 2);
  assert.deepEqual(
    plan.wmsOperations.filter((op) => op.phase === "assign").map((op) => [op.routeNumber, op.stagingLocation]),
    [
      ["SH17", "STG-9-A"],
      ["SH10", "STG-10-A"],
    ],
  );
});

const front = [13, 12, 11, 10, 9];
const floor = makeRules(["A","B"].flatMap(letter => front.map(door => `STG-${door}-${letter}`)))
  .map(rule => ({ ...rule, blocked: false }));
const manifest = (...routes: string[]) => routes.map((routeCode, i) =>
  ({ routeCode, driverName: null, totalDistance: String(100 - i) }));
const shortDay = { ...stagingConfig(), doorZones: { 13: "employee", 12: "employee", 11: "employee",
  10: "ic", 9: "ic", 7: "employee" } as const };

test("high doors fill within each letter, and a saved alternate order still works", () => {
  assert.deepEqual(sortOpenLanes([...floor].reverse(), stagingConfig()).map(l => l.lane), [
    "STG-13-A", "STG-12-A", "STG-11-A", "STG-10-A", "STG-9-A",
    "STG-13-B", "STG-12-B", "STG-11-B", "STG-10-B", "STG-9-B",
  ]);
  assert.deepEqual(sortOpenLanes(floor, { fillStrategy: "door_first", doorDirection: "asc" })
    .slice(0, 3).map(l => l.lane), ["STG-9-A", "STG-9-B", "STG-10-A"]);
});

test("short days keep explicit locks, skip blocks and fill by distance within each zone", () => {
  const rules = [...floor.map(l => ({ ...l, blocked: l.lane === "STG-12-A" })),
    ...makeRules(["STG-7-A"], { "STG-7-A": { blocked: false, lockedRoute: "SH31" } })];
  const plan = computeStagingPlan({ rules, config: shortDay,
    manifestRoutes: manifest("SH21", "SH20", "SH01", "SH31", "SH23", "SH02", "SH35").reverse() });
  assert.deepEqual(Object.fromEntries(plan.assignments.map(a => [a.routeCode, a.targetLane])), {
    SH31: "STG-7-A", SH21: "STG-10-A", SH20: "STG-13-A", SH01: "STG-11-A",
    SH23: "STG-9-A", SH02: "STG-13-B", SH35: "STG-10-B",
  });
  assert.deepEqual(plan.warnings, []);
});

test("dedicated lanes leave shared capacity for other routes, and cannot leak across zones", () => {
  const rules = floor.filter(l => l.letter === "A" && l.door >= 11);
  const config = { ...shortDay, doorZones: { ...shortDay.doorZones, 13: "shared" as const } };
  const plan = computeStagingPlan({ rules, config, manifestRoutes: manifest("SH20", "SH21", "SH22", "TRUCK-04") });
  assert.deepEqual(plan.assignments.map(a => a.targetLane), ["STG-12-A", "STG-13-A", null, null]);
  assert.equal(plan.summary.overflowCount, 2);
  assert.match(plan.warnings[0], /SH22.*IC or shared/);
  assert.match(plan.warnings[1], /TRUCK-04.*shared/);
  assert.deepEqual(["SH00", "SH1", "sh20", "SH021", "SH123", "TRUCK-04"].map(routeGroup),
    [null, "employee", "employee", "ic", "ic", null]);
});

test("zone edits reject invalid door numbers and unknown groups", () => {
  for (const doorZones of [{ 0: "ic" }, { 17: "employee" }, { 9: "all" }, { "09": "ic" }]) {
    assert.equal(stagingConfigUpdateSchema.safeParse({ config: { ...shortDay, doorZones }, lanes: [] }).success, false);
  }
  assert.ok(stagingConfigUpdateSchema.safeParse({ config: shortDay, lanes: [] }).success);
});
