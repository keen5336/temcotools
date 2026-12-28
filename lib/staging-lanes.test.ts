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
  const plan = computeStagingPlan({ rules, config, manifestRoutes: manifest("SH20", "SH21", "SH22", "TRUCK-UNKNOWN") });
  assert.deepEqual(plan.assignments.map(a => a.targetLane), ["STG-12-A", "STG-13-A", null, null]);
  assert.equal(plan.summary.overflowCount, 2);
  assert.match(plan.warnings[0], /SH22.*IC or shared/);
  assert.match(plan.warnings[1], /TRUCK-UNKNOWN.*shared/);
  assert.deepEqual(["SH00", "SH1", "sh20", "SH021", "SH123", "TRUCK-04"].map(routeGroup),
    [null, "employee", "employee", "ic", "ic", null]);
});

test("zone edits reject invalid door numbers and unknown groups", () => {
  for (const doorZones of [{ 0: "ic" }, { 17: "employee" }, { 9: "all" }, { "09": "ic" }]) {
    assert.equal(stagingConfigUpdateSchema.safeParse({ config: { ...shortDay, doorZones }, lanes: [] }).success, false);
  }
  assert.ok(stagingConfigUpdateSchema.safeParse({ config: shortDay, lanes: [] }).success);
});

test("pending trucks fill open zones in order, reserving locks and suppressing all WMS operations", () => {
  const rules = [...floor, ...makeRules(["STG-7-A"], { "STG-7-A": { blocked: false, lockedRoute: "SH31" } })];
  const routes = manifest("TRUCK-03", "TRUCK-19", "TRUCK-01", "TRUCK-02", "TRUCK-04")
    .map((r, i) => ({ ...r, routeId: String(i + 10) }));
  const wmsRoutes = parseWmsWarehouseRoutesPayload(JSON.stringify([
    { UID: 1, RouteNumber: "SH31", StagingLocation: "STG-12-A" },
    { UID: 2, RouteNumber: "SH02", StagingLocation: "STG-10-B" },
  ]));
  const initial = computeStagingPlan({ rules, config: shortDay, manifestRoutes: routes, wmsRoutes });
  assert.equal(initial.pending, 5);
  // SH31 still physically holds 12-A while publication is pending. The truck
  // cannot share the slot just because a rule reserves 7-A for SH31.
  assert.deepEqual(initial.links.map(l => l.lane), ["STG-13-A","STG-11-A","STG-10-A","STG-9-A","STG-13-B"]);
  assert.deepEqual(initial.wmsOperations, []);
  assert.deepEqual(initial.warnings, []);
  const revised = routes.map((r, i) => ({ ...r, routeCode: ["SH31","SH01","SH02","SH35","SH20"][i],
    totalDistance: String(i * 50) })).reverse();
  const later = computeStagingPlan({ rules, config: shortDay, manifestRoutes: revised, previous: initial.links });
  const mapped = Object.fromEntries(later.links.map(l => [l.routeCode, [l.truck, l.previousLane, l.lane]]));
  assert.deepEqual(mapped.SH31, ["TRUCK-03","STG-13-A","STG-7-A"]);
  assert.deepEqual(mapped.SH01, ["TRUCK-19","STG-11-A","STG-11-A"]);
  assert.deepEqual(mapped.SH35, ["TRUCK-02","STG-9-A","STG-9-A"]);
  assert.deepEqual(mapped.SH20, ["TRUCK-04","STG-13-B","STG-13-B"]);
  assert.equal(new Set(later.links.map(l => l.lane)).size, 5);
});

test("a partial SH roster cannot clear WMS and matching requires a unique route ID", () => {
  const mixed = manifest("TRUCK-19", "SH21").map((m, i) => ({ ...m, routeId: String(i) }));
  const plan = (manifestRoutes: typeof mixed) => computeStagingPlan({ rules: floor, config: shortDay,
    manifestRoutes, wmsRoutes: parseWmsWarehouseRoutesPayload('[{"UID":1,"RouteNumber":"SH11","StagingLocation":"STG-9-A"},{"UID":2,"RouteNumber":"SH21","StagingLocation":""}]') });
  const good = plan(mixed);
  assert.deepEqual(good.wmsOperations.map(o => [o.routeNumber,o.stagingLocation]), [["SH21","STG-10-A"]]);
  assert.deepEqual(good.warnings, []);
  assert.equal(good.links.find(l => l.routeCode === "SH21")?.lane,"STG-10-A");
  assert.match(plan(mixed.map(m => ({ ...m, routeId: "1" }))).warnings.join(), /twice/);
  assert.match(plan(mixed.map(m => ({ ...m, routeId: "" }))).warnings.join(), /missing/);
  const replaced = computeStagingPlan({ rules: floor, config: shortDay, previous: good.links,
    manifestRoutes: [{ ...mixed[0], routeId: "other" }] });
  assert.equal(replaced.links[0].previousLane, null);
  assert.equal(replaced.removed.length, 2);
});

test("one-day swaps use safe WMS clears, survive reload, and expire with the route code", () => {
  const manifestRoutes = manifest("SH01", "SH21", "SH02").map((r,i) => ({ ...r, routeId: String(i+1) }));
  const input = { rules: floor, config: shortDay, manifestRoutes, wmsRoutes: parseWmsWarehouseRoutesPayload(JSON.stringify([
    { UID: 1, RouteNumber: "SH01", StagingLocation: "STG-13-A" },
    { UID: 2, RouteNumber: "SH21", StagingLocation: "STG-10-A" },
    { UID: 3, RouteNumber: "SH02", StagingLocation: "STG-12-A" },
  ])) };
  const edits = [{routeCode: "SH01", lane: "STG-10-A"}, {routeCode: "SH21", lane: "STG-13-A"}];
  const swapped = computeStagingPlan({ ...input, edits });
  assert.deepEqual(swapped.warnings, []);
  assert.deepEqual(swapped.wmsOperations.map(o => o.phase), ["clear_collision", "clear_collision", "assign", "assign"]);
  const restored = computeStagingPlan({ ...input, previous: swapped.links });
  assert.deepEqual(restored.links.map(l => l.lane), ["STG-10-A", "STG-13-A", "STG-12-A"]);
  const updated = computeStagingPlan({ ...input, previous: swapped.links,
    manifestRoutes: manifestRoutes.map((r,i) => i === 0 ? {...r, routeCode:"SH03"} : r) });
  assert.equal(updated.links[0].lane, "STG-11-A");
  assert.equal(updated.links[0].manual, false);
  assert.equal(updated.links[0].previousLane, "STG-10-A");
  assert.throws(() => computeStagingPlan({ ...input, edits: edits.slice(0,1) }), /share a lane/);
});

test("manual moves can override locks, but cannot override blocks, duplicate a route or move inactive freight", () => {
  const rules = [...floor, ...makeRules(["STG-8-B", "STG-7-A"], { "STG-7-A": {blocked:false,lockedRoute:"SH31"} })];
  const input = { rules, config: shortDay, manifestRoutes: manifest("SH31","SH01").map((r,i) => ({...r,routeId:String(i+1)})) };
  const swap = computeStagingPlan({...input, edits:[{routeCode:"SH31",lane:"STG-13-A"},{routeCode:"SH01",lane:"STG-7-A"}]});
  assert.deepEqual(swap.links.map(l => l.lane), ["STG-13-A","STG-7-A"]);
  assert.deepEqual(computeStagingPlan({...input, previous:swap.links}).links.map(l => l.lane), ["STG-13-A","STG-7-A"]);
  assert.equal(rules.find(l => l.lane === "STG-7-A")?.lockedRoute, "SH31");
  for (const [routeCode,lane] of [["SH01","STG-8-B"],["SH09","STG-9-A"]]) {
    assert.throws(() => computeStagingPlan({ ...input, edits: [{routeCode,lane}] }), /unblocked/);
  }
  const move = {routeCode:"SH01",lane:"STG-9-A"};
  assert.throws(() => computeStagingPlan({ ...input, edits:[move,move] }), /unblocked/);
  const saved = computeStagingPlan({ ...input, edits:[move] });
  assert.equal(saved.links.find(l => l.routeCode === "SH01")?.lane, "STG-9-A");
  assert.equal(computeStagingPlan(input).links.find(l => l.routeCode === "SH01")?.lane, "STG-13-A");
});

test("a truck on the only shared door yields to an IC when a free employee lane exists", () => {
  const rules = floor.filter(r => r.letter === "A" && r.door >= 12);
  const config = { ...shortDay, doorZones: { ...shortDay.doorZones, 13: "shared" as const } };
  const previous = [{ routeCode: "TRUCK-03", routeId: "1", lane: "STG-13-A", truck: "TRUCK-03" }];
  const manifestRoutes = manifest("SH01", "SH21").map((r,i) => ({ ...r, routeId: String(i+1) }));
  const plan = computeStagingPlan({ rules, config, previous, manifestRoutes });
  assert.deepEqual(plan.links.map(r => r.lane), ["STG-12-A", "STG-13-A"]);
  assert.deepEqual(plan.warnings, []);
});
