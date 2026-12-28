import test from "node:test";
import assert from "node:assert/strict";
import { clearBoard, dispatchLayout, editorPlan, layoutChanges, manualBoardIssues, moveRoute, parseLayout } from "./staging-editor";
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

test("an inactive SH35 lock reserves its slot without creating an assignment, even when general cleanup is off", () => {
  const input = {
    config: {...stagingConfig(), clearInactiveRoutes:false},
    rules: rules.map(l => ({...l,lockedRoute:l.door===12 ? "SH35" : null})),
    manifestRoutes:[{routeCode:"SH03",routeId:"3",driverName:null,totalDistance:"120"}],
    wmsRoutes:parseWmsWarehouseRoutesPayload(JSON.stringify([
      {UID:1,RouteNumber:"SH35",StagingLocation:"STG-12-A"},
      {UID:2,RouteNumber:"SH03",StagingLocation:"STG-10-A"},
      {UID:3,RouteNumber:"SH14",StagingLocation:"STG-9-A"},
    ])),
  };
  assert.equal(editorPlan(input,[]).assignments.find(r=>r.routeCode==="SH35")?.targetLane,"STG-12-A");
  const auto = editorPlan(input,[],true);
  assert.deepEqual(layoutChanges(auto.assignments),[{routeCode:"SH35",lane:null}]);
  assert.equal(auto.wmsOperations[0].phase,"clear_inactive");
  assert.equal(auto.wmsOperations[0].stagingLocation,"");
  assert.equal(auto.assignments.some(r=>r.targetLane==="STG-12-A"),false);
  const cleared = input.wmsRoutes.map(w=>w.routeNumber==="SH35"?{...w,stagingLocation:""}:w);
  assert.deepEqual(editorPlan({...input,wmsRoutes:cleared},[],true).wmsOperations,[]);
  const active = editorPlan({...input,wmsRoutes:cleared,manifestRoutes:[...input.manifestRoutes,
    {routeCode:"SH35",routeId:"35",driverName:null,totalDistance:"0"}]},[],true);
  assert.deepEqual(layoutChanges(active.assignments),[{routeCode:"SH35",lane:"STG-12-A"}]);
  const unknown = editorPlan({...input,partial:true,boardRoutes:[]},[],true);
  assert.deepEqual(unknown.wmsOperations,[]);
  assert.match(unknown.warnings.join(),/SH35 at STG-12-A/);
  assert.deepEqual(editorPlan({...input,partial:true,boardRoutes:["SH35","SH03"]},[],true).wmsOperations,[]);
  assert.deepEqual(editorPlan({...input,partial:true,boardRoutes:["SH03","SH15"]},[],true).wmsOperations,auto.wmsOperations);
});

test("no phantom locked driver in local plans, no assignment to a vacant reserved lane, manual exception remains possible",()=>{
  const input = {...manual, manifestRoutes:[{routeCode:"SH02",routeId:"2",driverName:null,totalDistance:null}],
    rules:rules.map(l=>({...l,lockedRoute:l.door===12?"SH35":null}))};
  const local = dispatchLayout({...input,wmsRoutes:[]},false);
  assert.deepEqual(local.assignments.map(r=>[r.routeCode,r.targetLane]),[["SH02","STG-9-A"]]);
  assert.equal(local.summary.lockedCount,0);
  const proposed=editorPlan(input,[],true);
  assert.ok(proposed.assignments.every(r=>r.targetLane!=="STG-12-A"));
  const override=moveRoute(proposed.assignments,"SH02","STG-12-A");
  assert.equal(editorPlan(input,layoutChanges(override)).assignments.find(r=>r.routeCode==="SH02")?.targetLane,"STG-12-A");
  assert.equal(input.rules[3].lockedRoute,"SH35");
});

test("Clear board parks every route without losing the reviewed layout or clearing already empty WMS records", () => {
  for (const input of [manual, manifest]) {
    const original = editorPlan(input, []).assignments;
    const draft = moveRoute(original, "SH02", "STG-11-A");
    const cleared = clearBoard(draft);
    assert.ok(cleared.every(r => r.targetLane === null));
    assert.equal(draft[2].targetLane, "STG-11-A");
    assert.deepEqual(cleared.map(r => [r.routeCode, r.currentLane, r.onManifest]),
      original.map(r => [r.routeCode, r.currentLane, r.onManifest]));
    const saved = editorPlan(input, layoutChanges(cleared));
    assert.deepEqual(saved.wmsOperations.map(o => [o.routeNumber, o.stagingLocation, o.deluxingLocation]),
      [["SH01","","KEEP"], ["SH21","","KEEP"], ["SH04","","KEEP"]]);
    assert.ok(saved.links.every(link => link.lane === ""));
    assert.doesNotThrow(() => requireReviewedPlan("id","id",saved,true));
  }
});

test("Clear board includes both occupants, other WMS locations and local trucks", () => {
  const input = {...manifest,
    manifestRoutes:[...manifest.manifestRoutes,{routeCode:"TRUCK-10",routeId:"10",driverName:null,totalDistance:null}],
    previous:[{routeCode:"TRUCK-10",routeId:"10",truck:"TRUCK-10",lane:"STG-9-A"}],
    wmsRoutes:wmsRoutes.map(w => w.routeNumber === "SH04" ? {...w, stagingLocation:"OTHER"} : w)};
  const rows = editorPlan(input, []).assignments;
  assert.equal(rows.filter(r => r.targetLane === "STG-9-A").length,2);
  const saved = editorPlan(input,layoutChanges(clearBoard(rows)));
  assert.equal(saved.warnings.length,0);
  assert.ok(saved.assignments.every(r => r.targetLane === null));
  assert.equal(saved.wmsOperations.length,3);
  assert.ok(saved.wmsOperations.every(o => o.stagingLocation === "" && o.routeNumber !== "TRUCK-10"));
});
