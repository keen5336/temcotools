import test from "node:test";
import assert from "node:assert/strict";
import { readBoard, boardIssues } from "./staging-board";
import { parseDistance, parseWmsWarehouseRoutesPayload, computeStagingPlan } from "./staging-lanes-core";
import { unverifiedRoutes } from "./staging-review";
import { copyInventory } from "./api-relay/copy-inventory";
import { buildRelayRequest } from "./api-relay/config";
import { stagingRead } from "../scripts/api-relay/protocol.mjs";
import { adaptPlannerDistance } from "./api-relay/manifest-distance";

const day = "2026-12-28";
const orders = Array.from({length:6}, (_,i) => ({routeCode:"TRUCK-08",customerOrderNumber:"ORDER"+i}));
const response = (Data: unknown[]) => ({ok:true,status:200,body:JSON.stringify({Success:true,Data})});
const board = [
  {RouteNumber:"-NO ROUTE-", LoadLocation:"No Loc"},
  {RouteNumber:" SH17 ", LoadLocation:"STG  -10    -B "},
  {RouteNumber:"SH02", LoadLocation:"No Loc"},
  {RouteNumber:"3 Routes",Equipment:"Totals:",LinkedDeliverLPNs:2, InTransitLPNs:2, NotShippedLPNs:2},
];
const detail = (i:number, Route="SH17") => ({PartNumber:"MODEL", Order:"ORDER"+i, Route, LPN:null});

test("matches the driverless truck by six distinct orders across the three WMS groups without exposing orders", async () => {
  const calls: string[] = [];
  const actual = await readBoard(day, ["TRUCK-08","SH02"], orders, async (op, input) => {
    assert.equal(input.dispatchDate,"2026/12/28");
    if (op === "get_delivery_routes") return response(board);
    assert.equal(op,"get_delivery_route_details_tree");
    assert.equal(input.routeNumber,"3 Routes");
    const i = calls.length * 2;
    calls.push(input.columnName);
    return response([{Order:"ORDER0", Route:"SH02"},detail(i),detail(i+1),detail(i)]);
  });
  assert.deepEqual(calls,["LinkedDeliverLPNs","InTransitLPNs","NotShippedLPNs"]);
  assert.deepEqual(actual, {matches:[{truck:"TRUCK-08",code:"SH17",count:6}],lanes:{SH17:"STG-10-B",SH02:""},issues:[]});
});
test("one order, conflicting orders, claimed SH, competing trucks and shared orders cannot resolve a truck", async () => {
  for (const [codes, items, detailRows] of [
    [["TRUCK-08"],orders,[detail(0),detail(0)]],
    [["TRUCK-08"],orders,[detail(0),detail(1),detail(2,"SH02")]],
    [["TRUCK-08","SH17"],orders,[detail(0),detail(1)]],
    [["TRUCK-08","TRUCK-09"],[...orders,{routeCode:"TRUCK-09",customerOrderNumber:"ORDER6"}],[detail(0),detail(1),detail(6)]],
    [["TRUCK-08","TRUCK-09"],[...orders,{routeCode:"TRUCK-09",customerOrderNumber:"ORDER1"}],[detail(0),detail(1)]],
  ] as [string[], typeof orders, unknown[]][]) {
    const result = await readBoard(day, codes, items, async (_, v) => response(v.columnName ? detailRows : board));
    assert.equal(result.matches.length,0);
  }
  await assert.rejects(readBoard(day, [], [], async () => response([board[1],board[1]])),/duplicate/);
  await assert.rejects(readBoard(day, [], [], async () => ({ok:true, body:"login"})),/Could not read/);
});

const rules = [9,10,11,12].map(door => ({door, letter:"A", lane:"STG-"+door+"-A", blocked:false, lockedRoute:null}));
const config = {clearInactiveRoutes:true, fillStrategy:"letter_first", doorDirection:"asc"} as const;
const route = (routeCode:string) => ({routeCode, routeId:routeCode, driverName:null,totalDistance:null});
const warehouse = (codes: string[], doors: number[]) => parseWmsWarehouseRoutesPayload(JSON.stringify(codes.map((RouteNumber, i) => ({
  UID:i+1, RouteNumber, StagingLocation:doors[i] ? "STG-"+doors[i]+"-A" : "",
}))));

test("matching warehouse settings cannot verify a missing, stale or unpublished board", async () => {
  const wmsRoutes = warehouse(["SH01"],[9]);
  const plan = computeStagingPlan({rules,config,manifestRoutes:[route("SH01")],wmsRoutes});
  assert.deepEqual(unverifiedRoutes(plan,wmsRoutes),[]);
  for (const lane of [null,"No Loc","STG-10-A","STG-9-A"]) {
    const live = await readBoard(day,["SH01"],[], async () => response(lane ? [{RouteNumber:"SH01",LoadLocation:lane}] : []));
    assert.equal(boardIssues(plan,live,wmsRoutes).length, lane === "STG-9-A" ? 0 : 1);
    assert.ok(boardIssues(plan,live,warehouse(["SH01","SH02"],[9,9])).length);
  }
});
test("an incomplete plan protects occupied lanes and dependent clears, while staging an independent SH", () => {
  const wmsRoutes = warehouse(["SH01","SH02","SH03","SH19"], [10,0,0,9]);
  const plan = computeStagingPlan({rules,config,manifestRoutes:["SH01","SH02","SH03","TRUCK-08"].map(route),wmsRoutes});
  assert.deepEqual(plan.wmsOperations.map(op=>op.routeNumber),["SH03"]);
  assert.deepEqual(plan.assignments.filter(a=>a.deferred).map(a=>a.routeCode),["SH01","SH02"]);
  assert.deepEqual(unverifiedRoutes(plan,warehouse(["SH01","SH02","SH03","SH19"], [10,0,11,9])),[]);
  assert.ok(boardIssues(plan,{lanes:{},matches:[],issues:[]},wmsRoutes).some(s => s.includes("SH??")));
});

test("distance fallback handles planner label variants, converts miles and preserves unknown distance", () => {
  const script = adaptPlannerDistance('return headerMap["Total Distance (kms)"] || null');
  const read = new Function("tbl","cleanManifestText","headerMap",script);
  const distance = (textContent:string) => parseDistance(read({querySelectorAll:()=>[
    {textContent,querySelector:()=>null,nextElementSibling:{textContent:"100"}}]},String,{}));
  assert.equal(distance("Total Distance (km) :"),100);
  assert.equal(distance("TOTAL DISTANCE (Miles):"),100 * 1.609344);
  assert.equal(distance("Total Time"),null);
  assert.equal(parseDistance("1,100.4 kms"),1100.4);
});

test("dev Copy staging reads allow only Shakopee headings and fixed detail groups", () => {
  const input = {dispatchDate:"2026/12/28",routeNumber:"15 Routes",columnName:"NotShippedLPNs"};
  for (const op of ["get_warehouse_routes","get_delivery_routes","get_delivery_route_details_tree"]) {
    const req = buildRelayRequest(copyInventory.operations,op,input);
    assert.equal(stagingRead(req),true);
    assert.equal(stagingRead({...req,path:"/PODWeb/WarehouseOptions/CreateOrEditWarehouseRoute"}),false);
    if (req.body) assert.equal(stagingRead({...req,body:req.body+"&warehouseUid=165"}),false);
  }
  assert.throws(()=>buildRelayRequest(copyInventory.operations,"edit_warehouse_route"));
});
