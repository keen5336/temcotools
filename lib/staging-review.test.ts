import assert from "node:assert/strict";
import test from "node:test";
import { computeStagingPlan, parseWmsWarehouseRoutesPayload } from "./staging-lanes-core";
import { nextDispatchDate, requireReviewedPlan, reviewId, stagingReadiness, unverifiedRoutes } from "./staging-review";

const now = new Date("2026-12-13T06:01:00Z");
const snapshot = {
  manifestDate: "2026-12-14", revision: 3, routeCount: 2,
  createdAt: new Date("2026-12-13T05:59:00Z"), lastLoadedAt: null,
};

test("staging uses the warehouse calendar, including unchanged reloads and DST boundaries", () => {
  assert.equal(stagingReadiness(null, now), null);
  assert.equal(stagingReadiness(snapshot, now)?.fresh, false);
  assert.equal(stagingReadiness({ ...snapshot, lastLoadedAt: now }, now)?.fresh, true);
  assert.equal(stagingReadiness({ ...snapshot, createdAt: now }, now)?.fresh, true);
  assert.equal(nextDispatchDate(now), "2026-12-14");
  assert.equal(nextDispatchDate(new Date("2026-11-01T05:30:00Z")), "2026-11-02");
  assert.equal(nextDispatchDate(new Date("2026-03-09T04:30:00Z")), "2026-03-09");
  assert.equal(nextDispatchDate(new Date("2027-01-01T03:00:00Z")), "2027-01-01");
});

const rules = [9,10].map(door => ({ door, lane: "STG-" + door + "-A", letter: "A", blocked: false, lockedRoute: null }));
const routes = [
  { UID: 1, RouteNumber: "SH01", StagingLocation: "STG-10-A" },
  { UID: 2, RouteNumber: "SH02", StagingLocation: "STG-9-A" },
];
const inputs = {
  rules, config: { clearInactiveRoutes: true, fillStrategy: "letter_first", doorDirection: "asc" } as const,
  manifestRoutes: [{ routeCode: "SH01", driverName: "Driver", totalDistance: "123" }],
  wmsRoutes: parseWmsWarehouseRoutesPayload(JSON.stringify(routes)),
};

test("approval requires the same tab, manifest, rules, current lanes and exact edit payload", () => {
  const plan = computeStagingPlan(inputs);
  const expected = reviewId("tab", "r2", rules, plan);
  assert.doesNotThrow(() => requireReviewedPlan(expected, reviewId("tab", "r2", rules, computeStagingPlan(inputs)), plan));
  for (const changed of [
    reviewId("other", "r2", rules, plan), reviewId("tab", "r3", rules, plan),
    reviewId("tab", "r2", rules.slice(1), plan),
    reviewId("tab", "r2", rules, computeStagingPlan({ ...inputs, wmsRoutes: inputs.wmsRoutes.map(r => ({ ...r, driverName: "Updated" })) })),
    reviewId("tab", "r2", rules, computeStagingPlan({ ...inputs, wmsRoutes: inputs.wmsRoutes.map(r => ({ ...r, stagingLocation: "" })) })),
  ]) assert.throws(() => requireReviewedPlan(expected, changed, plan), /changed/);
});

test("a retained inactive lane, missing WMS route or overflow blocks approval", () => {
  for (const options of [
    { ...inputs, config: { ...inputs.config, clearInactiveRoutes: false } },
    { ...inputs, wmsRoutes: inputs.wmsRoutes.slice(1) },
    { ...inputs, rules: [] },
  ]) {
    const plan = computeStagingPlan(options);
    assert.ok(plan.warnings.length);
    assert.throws(() => requireReviewedPlan("same", "same", plan), /warnings/);
  }
});

test("verification requires WMS to return the expected route, UID, new lane and cleared lane", () => {
  const plan = computeStagingPlan(inputs);
  assert.deepEqual(unverifiedRoutes(plan, inputs.wmsRoutes), ["SH01", "SH02"]);
  const after = inputs.wmsRoutes.map((row, i) => ({ ...row, stagingLocation: i ? "" : "STG-9-A" }));
  assert.deepEqual(unverifiedRoutes(plan, after), []);
  assert.deepEqual(unverifiedRoutes(plan, after.slice(0,1)), ["SH02"]);
  assert.deepEqual(unverifiedRoutes(plan, [{ ...after[0], uid: "3" }, after[1]]), ["SH01"]);
});
