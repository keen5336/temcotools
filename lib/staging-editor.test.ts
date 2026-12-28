import test from "node:test";
import assert from "node:assert/strict";
import { dispatchLayout, editorPlan, layoutChanges, manualBoardIssues, moveRoute, parseLayout } from "./staging-editor";
import { parseWmsWarehouseRoutesPayload, stagingConfig } from "./staging-lanes-core";
import { requireReviewedPlan, unverifiedRoutes } from "./staging-review";

const rules = [9,10,11,12].map(door => ({
  lane: "STG-" + door + "-A", door, letter: "A", blocked: door === 11, lockedRoute: door === 9 ? "SH01" : null,
}));
const wmsRoutes = parseWmsWarehouseRoutesPayload(JSON.stringify(["SH01","SH21","SH02","SH04"].map((RouteNumber,i) =>
  ({RouteNumber, UID:i+1, StagingLocation:["STG-10-A","STG-9-A","","STG-12-A"][i], DeluxingLocation:"KEEP"}))));
const manual = {rules, config:{...stagingConfig(),doorZones:{10:"ic" as const}}, wmsRoutes, manifestRoutes:[]};
const manifest = {...manual, manifestRoutes:["SH01","SH21","SH02"].map((routeCode,i) =>
  ({routeCode,routeId:String(i+1),driverName:null,totalDistance:String(80+i)}))};

test("opening either mode shows actual Warehouse Routes including unused and unassigned routes", () => {
  for (const input of [manual,manifest]) {
    const plan = editorPlan(input, []);
    assert.deepEqual(plan.assignments.map(r => r.targetLane), ["STG-10-A","STG-9-A",null,"STG-12-A"]);
    assert.equal(plan.wmsOperations.length,0);
  }
  assert.throws(() => editorPlan(manual, [], true), /manifest/);
});
test("without a manifest an explicit move overrides the lock, zone and block and never clears other routes", () => {
  const rows = editorPlan(manual,[]).assignments;
  const changes = layoutChanges(moveRoute(rows,"SH01","STG-11-A"));
  const plan = editorPlan(manual,changes);
  assert.equal(plan.wmsOperations.length,1);
  assert.equal(plan.wmsOperations[0].deluxingLocation,"KEEP");
  assert.equal(plan.wmsOperations[0].stagingLocation,"STG-11-A");
  assert.doesNotThrow(() => requireReviewedPlan("token","token",plan,true));
  assert.throws(() => requireReviewedPlan("token","token",plan), /warnings/);
  assert.throws(() => requireReviewedPlan("token","changed",plan,true), /changed/);
  assert.deepEqual(unverifiedRoutes(plan,wmsRoutes),["SH01"]);
  assert.equal(manualBoardIssues(plan.assignments,{}).length,1);
  assert.equal(manualBoardIssues(plan.assignments,{SH01:"STG-11-A"}).length,0);
});
test("tray drops explicitly clear a route, and swapping a tray route parks the displaced occupant", () => {
  const rows = editorPlan(manual,[]).assignments;
  const cleared = editorPlan(manual,layoutChanges(moveRoute(rows,"SH01",null)));
  assert.deepEqual(cleared.wmsOperations.map(op => [op.routeNumber,op.stagingLocation]),[["SH01",""]]);
  const swap = editorPlan(manual,layoutChanges(moveRoute(rows,"SH02","STG-10-A")));
  assert.deepEqual(swap.wmsOperations.map(op => [op.routeNumber,op.stagingLocation]),[["SH01",""],["SH02","STG-10-A"]]);
  assert.deepEqual(editorPlan(manual,layoutChanges(moveRoute(rows,"SH01","STG-9-A"))).wmsOperations.map(op=>op.phase),
    ["clear_collision","clear_collision","assign","assign"]);
});
test("only auto-arrange reflows using zones, locks and inactive clears, with partial roster protection", () => {
  const auto = editorPlan(manifest, [], true);
  assert.deepEqual(auto.assignments.map(r=>r.targetLane),["STG-9-A","STG-10-A","STG-12-A",null]);
  assert.deepEqual(editorPlan(manifest,layoutChanges(auto.assignments)).wmsOperations,auto.wmsOperations);
  const partial = editorPlan({...manifest,partial:true}, [],true);
  assert.equal(partial.assignments[3].targetLane, "STG-12-A");
  assert.equal(partial.assignments[2].targetLane, null);
  assert.ok(partial.warnings.some(w => w.includes("SH04")));
});
test("saved manual exceptions and unassignments survive downstream reads of this manifest", () => {
  const saved = editorPlan(manifest,[{routeCode:"SH01",lane:"STG-11-A"},{routeCode:"SH21",lane:null}]);
  const inputs = {...manifest,wmsRoutes:[],previous:saved.links};
  const plan = dispatchLayout(inputs,true);
  assert.deepEqual(plan.assignments.map(r=>r.targetLane), ["STG-11-A",null,null]);
  assert.ok(plan.warnings.some(w=>w.includes("SH21")));
  assert.equal(dispatchLayout(inputs,false).assignments.find(r=>r.routeCode==="SH01")?.targetLane,"STG-9-A");
});
test("unpublished trucks stay local and malformed, unknown and colliding moves fail closed", () => {
  const truck = {...manual,manifestRoutes:[{routeCode:"TRUCK-03",routeId:"88",driverName:null,totalDistance:null}]};
  const plan = editorPlan(truck,[{routeCode:"TRUCK-03",lane:"STG-11-A"}]);
  assert.equal(plan.wmsOperations.length,0);
  assert.equal(plan.links[0].lane,"STG-11-A");
  assert.throws(() => parseLayout([{routeCode:"SH01"}]));
  assert.throws(() => editorPlan(manual,[{routeCode:"SH99",lane:null}]));
  assert.throws(() => editorPlan(manual,[{routeCode:"SH01",lane:"NEW"}]));
  const collision = editorPlan(manual,[{routeCode:"SH01",lane:"STG-9-A"}]);
  assert.throws(() => requireReviewedPlan("id","id",collision,true),/warnings/);
});
