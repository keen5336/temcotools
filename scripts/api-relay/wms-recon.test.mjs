import assert from "node:assert/strict";
import test from "node:test";
import { createReconBoard } from "./wms-recon.mjs";
import { createReconRun } from "./wms-recon-run.mjs";
import { debugEvent } from "./debug-policy.mjs";

const date = "2026-12-28";
const origin = "https://warehouse.invalid";
function route(id, status, extra = {}) {
  return { Pocd_Uid:id, DriverName:"Driver & " + id, RouteNumber:"SH" + id, DispatchDate:date + "T00:00:00",
    RouteStatus:"ML Departed", ReconcileStatus:status, BalanceToReconcile:4, ...extra };
}
function fixture(...rows) {
  const calls = [], messages = [], saved = new Map();
  const storage = {getItem:k=>saved.get(k), setItem:(k,v)=>saved.set(k,v), removeItem:k=>saved.delete(k)};
  let clock = 0;
  const f = { calls, rows, messages, closed:[], writes:()=>calls.filter(c=>c.post), stop:false };
  const send = async (href, init) => {
    const url = new URL(href);
    const name = url.pathname.split("/").pop();
    const fields = typeof init.body === "string" ? JSON.parse(init.body) : Object.fromEntries(init.body || url.searchParams);
    const call = { name, fields, post:init.method==="POST", clock };
    calls.push(call);
    const row = rows.find(r=>String(r.Pocd_Uid)===String(fields.pocd_Uid));
    const override = f.respond?.(call,row);
    if (override) return override;
    switch (name) {
      case "GetRoutes": return Response.json({Success:true, Data:fields.open==="true"?rows:f.closed});
      case "ConfirmStopOutcomesMainPage": return new Response('var pocd_Uid = ' + row.Pocd_Uid + '; var Client_Po_Uid = 91; var warehouseCode = "SAMPLE";');
      case "GetCheckInOutDriver": return new Response('var pocd_Uid = ' + row.Pocd_Uid + '; var warehouseUid = 162;');
      case "GetReconcileWindow": return new Response('<div id="reconcile"><input name="pocd_Uid" value="'+row.Pocd_Uid+'"></div>');
      case "HasRouteExceptions": return Response.json({Success:true,Data:false});
      case "UnloadCheckIn": row.ReconcileStatus="Checked-In"; break;
      case "ReconcileComplete": row.ReconcileStatus="Reconciled"; break;
      case "UnloadCheckOut": row.ReconcileStatus="Checked-Out"; break;
      case "AcceptOutcomes": case "CanPerformUnloadCheckInOut": break;
      default: throw Error(name);
    }
    return Response.json({Success:true});
  };
  const routes = createReconBoard(send, origin);
  f.scan = ()=>routes(date);
  const run = createReconRun(send,origin,routes,storage,async ms=>{
    clock+=ms;
    if (clock>210000) throw Error("Run did not terminate");
    f.tick?.(clock);
  },()=>clock);
  f.apply = async selected=>run(date,selected ?? await f.scan(),(row,message,state)=>messages.push({id:row.id,message,state}),()=>f.stop);
  return f;
}

test("one shared poll, no outcome replay, slower route waits for Not Checked-In while a second route finishes", async()=>{
  const a = route(1,"2 Open Stops"), b=route(2,"Not Checked-In");
  const f=fixture(a,b,route(3,"Not Checked-In",{DispatchDate:"2026-12-27"}));
  f.tick=ms=>{ if(ms===30000)a.ReconcileStatus="Not Checked-In"; };
  await f.apply();
  assert.equal(f.calls.filter(c=>c.name==="GetRoutes" && c.clock===3000).length,1);
  assert.deepEqual(f.writes().map(c=>c.name),["AcceptOutcomes","UnloadCheckIn","ReconcileComplete","UnloadCheckOut","UnloadCheckIn","ReconcileComplete","UnloadCheckOut"]);
  assert.deepEqual(f.writes()[0].fields,{pocd_Uid:1,Client_Po_Uid:91,warehouseCode:"SAMPLE",StopExceptions:[],missedStopItems:[],refusedStopItems:[],additionalServices:[]});
  assert.equal(f.writes()[4].clock,30000);
  assert.equal(f.writes()[4].fields.pocd_DriverName,"Driver & 1");
  assert.equal(f.writes()[4].fields.warehouseUid,"162");
  assert.equal(f.messages.filter(m=>m.state==="closed").length,2);
});

test("a delayed board never causes a second accept, even when stopped and resumed",async()=>{
  const a=route(1,"1 Open Stop"),f=fixture(a);
  f.tick=()=>{f.stop=true;};
  await f.apply();
  f.stop=false;
  f.tick=ms=>{if(ms===9000)a.ReconcileStatus="Not Checked In";};
  await f.apply();
  assert.deepEqual(f.writes().map(r=>r.name),["AcceptOutcomes","UnloadCheckIn","ReconcileComplete","UnloadCheckOut"]);
});
test("timeout and lost response leave the item unconfirmed with no repeated write",async()=>{
  const f=fixture(route(1,"1 Open Stop"));
  f.respond=c=>{if(c.post)throw Error("lost");};
  await f.apply();
  assert.match(f.messages.at(-1).message,/Unconfirmed/);
  await f.apply();
  assert.match(f.messages.at(-1).message,/Still waiting/);
  assert.equal(f.writes().length,1);
});
test("exceptions and eligibility refusals stop only the affected route, nonzero balance permits reconcile",async()=>{
  const f=fixture(route(1,"Checked-In"),route(2,"Not Checked-In"),route(3,"Reconciled"));
  f.respond=c=>{
    if(c.name==="HasRouteExceptions" && c.fields.pocd_Uid==="1")return Response.json({Success:true,Data:true});
    if(c.name==="CanPerformUnloadCheckInOut" && c.fields.checkOut==="false")return Response.json({Success:false});
  };
  await f.apply();
  assert.deepEqual(f.writes().map(c=>c.name),["ReconcileComplete","UnloadCheckOut"]);
  assert.equal(f.messages.filter(m=>m.state==="review").length,2);
});
test("block unknown, duplicate, changed or exception rows and mismatched forms",async()=>{
  const f=fixture(route(1,"2 Open Stops",{Missed:1}),route(2,"Unknown"),route(3,"Not Checked-In"),
    route(4,"Not Checked-In"),route(4,"Not Checked-In"),route(5,"Open Stops"));
  const selection=await f.scan();
  f.rows[2].DriverName="Other";
  f.respond=c=>c.name==="ConfirmStopOutcomesMainPage" && new Response("var pocd_Uid=6;");
  await f.apply(selection);
  assert.equal(f.writes().length,0);
});
test("a missing row needs independent confirmation on the closed board",async()=>{
  for(const matched of [true,false]){
    const a=route(1,"Reconciled"),f=fixture(a);
    f.tick=()=>{f.rows.length=0;if(matched)f.closed=[a];};
    await f.apply();
    assert.equal(f.messages.at(-1).state,matched?"closed":"review");
    assert.equal(f.calls.at(-1).fields.open,"false");
  }
});
test("saved diagnostics keep numeric open stop counts and mask arbitrary text",()=>{
  const evt={method:"GET",path:"/PODWeb/RouteReconcile/GetRoutes",source:"xhr",issue:"",status:200,format:"json",at:1,ms:1,
    query:{},response:{Data:[{ReconcileStatus:"3 Open Stops",RouteStatus:"private text"}]}};
  const row=debugEvent(evt,"wms").response.Data[0];
  assert.equal(row.ReconcileStatus,"3 Open Stops");
  assert.equal(row.RouteStatus,"[string]");
});

test("a closed delivery route still needs return check-in and a changed dialog blocks the write", async()=>{
  const f=fixture(route(1,"Not Checked-In",{RouteStatus:"Route Closed"}));
  const [row]=await f.scan();
  assert.equal(row.stage,"ready");
  f.respond=c=>c.name==="GetCheckInOutDriver" && new Response('var pocd_Uid=1; var warehouseUid=162; textBox.init("driverInput",{"value":"Changed"});');
  await f.apply([row]);
  assert.match(f.messages.at(-1).message,/Driver changed/);
  assert.equal(f.writes().length,0);
});

test("a refused outcome submission never advances to unload",async()=>{
  const f=fixture(route(1,"2 Open Stops"));
  f.respond=c=>c.post && Response.json({Success:false});
  await f.apply();
  assert.deepEqual(f.writes().map(c=>c.name),["AcceptOutcomes"]);
  assert.equal(f.messages.at(-1).state,"review");
});

test("large batches bound the queue and keep one shared poll per round", async()=>{
  const f=fixture(...Array.from({length:24},(_,i)=>route(i+1,"Not Checked-In")));
  let inflight=0, peak=0;
  f.respond=async c=>{
    inflight++;
    peak=Math.max(peak,inflight);
    await new Promise(resolve=>setImmediate(resolve));
    inflight--;
    if(c.name==="GetRoutes") return Response.json({Success:true,Data:f.rows});
    const id=Number(c.fields.pocd_Uid);
    if(c.name==="GetCheckInOutDriver")return new Response("var pocd_Uid="+id+"; var warehouseUid=162;");
    if(c.name==="CanPerformUnloadCheckInOut")return Response.json({Success:true});
    if(c.name==="UnloadCheckIn")f.rows[id-1].ReconcileStatus="Checked-Out";
    return Response.json({Success:true});
  };
  await f.apply();
  assert.equal(peak,3);
  assert.equal(f.writes().length,24);
  assert.equal(f.calls.filter(c=>c.name==="GetRoutes").length,3);
  assert.equal(f.messages.filter(m=>m.state==="closed").length,24);
});
