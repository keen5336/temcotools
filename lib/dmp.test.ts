import assert from "node:assert/strict";
import test from "node:test";
import { parseLookup, readEvidence, lookupOperation, followUp } from "./dmp-core";
import { buildRelayRequest, deliveryOperations } from "./api-relay/config";

test("date, order, MSN and delivery ID are single server-owned lookups", () => {
  for (const [kind, value, query] of [
    ["date","2028-02-29","DeliveryDate=02%2F29%2F2028&LocationNumber=5288"],
    ["order"," h100-002 ","OrderNumber=H100-002"], ["msn","ab001","MSNumber=AB001"], ["id","0001","DeliveryID=0001"],
  ]) {
    const op = lookupOperation(parseLookup(kind,value)!);
    const request = buildRelayRequest(deliveryOperations(),op.name,op.input);
    assert.equal(request.path,"/api/dashboard/v1/driversDeliveries?"+query);
    assert.equal(request.method,"GET");
  }
  for (const [kind, value] of [["date","2026-02-29"],["id","0"],["id","-1"],["order","X&Y"],["__proto__","q"]]) {
    assert.equal(parseLookup(kind,value),null);
  }
  assert.deepEqual(followUp("MS_Number","0001"),{kind:"msn",query:"0001"});
});

test("nested observations stay separate, preserve repeats and omit contact field values", () => {
  const result = readEvidence(JSON.stringify({Data:[{OrderNumber:"WK0002",Name:"Hidden person",Deliveries:[
    {DeliveryID:12, DeliveryDate:"2026-12-17", Status:"Attempted", Phone:"5551234"},
    {DeliveryID:15, DeliveryDate:"2026-12-21", Status:"Scheduled", MSN:"AB012"},
  ]}]}))!;
  assert.equal(result.state,"observed");
  assert.equal(result.evidence.rows.length,3);
  assert.equal(result.evidence.rows[1].fields.OrderNumber,undefined);
  assert.equal(result.evidence.rows[2].fields.DeliveryID,"15");
  assert.ok(result.evidence.shape.includes("$.Data[].Deliveries[].DeliveryDate"));
  assert.doesNotMatch(JSON.stringify(result), /Hidden person|5551234/);
});

test("incomplete, empty, unknown and failed responses remain distinguishable", () => {
  for (const body of ["<html>Sign in</html>","null",'{"status":401}','{"error":"denied"}','{"Success":false,"Data":[]}']) assert.equal(readEvidence(body),null);
  assert.equal(readEvidence('{"Data":[]}')?.state,"empty");
  assert.equal(readEvidence('{"Things":[{"NewField":"a"}]}')?.state,"unmapped");
  assert.equal(readEvidence('{"Data":[],"hasMore":true}')?.state,"partial");
  const many = readEvidence(JSON.stringify(Array.from({length:2001},(_,i)=>({DeliveryID:i+1}))))!;
  assert.equal(many.state,"partial");
  assert.equal(many.evidence.rows.length,2000);
});

test("copy mode ignores environment extensions and fixes both DMP read paths",async()=>{
  const old = process.env.TEMCO_DEV_MODE, ext=process.env.DMP_API_OPERATIONS;
  try {
    process.env.TEMCO_DEV_MODE="copy";
    process.env.DMP_API_OPERATIONS='{"extra":{"path":"/other","method":"POST","label":"extra"}}';
    const {listRelayDefinitions}=await import("./api-relay/definitions");
    const definitions=await listRelayDefinitions();
    assert.deepEqual(definitions.map(d=>d.id),["wms","dmp","dmp-sth"]);
    assert.deepEqual(Object.keys(definitions[2].operations),["mars_returns","sth_by_date","sth_by_order","sth_delivery_details"]);
    assert.ok(Object.values(definitions[2].operations).every(op=>op.method==="GET"));
    assert.deepEqual(Object.keys(definitions[1].operations),["session","deliveries","delivery_by_id","delivery_by_order_number","delivery_by_ms_number"]);
  } finally {
    if(old===undefined) delete process.env.TEMCO_DEV_MODE; else process.env.TEMCO_DEV_MODE=old;
    if(ext===undefined) delete process.env.DMP_API_OPERATIONS; else process.env.DMP_API_OPERATIONS=ext;
  }
});

test("lookup history survives repeat checks and failures, scoped to the operator", {skip:!process.env.DMP_TEST_DATABASE_URL}, async()=>{
  const url=new URL(process.env.DMP_TEST_DATABASE_URL!);
  assert.equal(url.host,"127.0.0.1:55477");
  assert.equal(url.pathname,"/dmp_qa");
  assert.equal(process.env.DATABASE_URL,process.env.DMP_TEST_DATABASE_URL);
  const {prisma}=await import("./db");
  const {recordLookup,savedCheck,recentChecks}=await import("./dmp");
  const actor=await prisma.user.create({data:{username:"dmp-qa",displayName:"QA",pinHash:"synthetic"}});
  const lookup=parseLookup("order","WK0002")!;
  try{
    const response={ok:true,status:200,body:'[{"DeliveryID":12,"Status":"Attempted"}]'};
    const prior=await recordLookup(actor.id,lookup,response);
    const next=await recordLookup(actor.id,lookup,response);
    assert.notEqual(prior.id,next.id);
    await assert.rejects(recordLookup(actor.id,lookup,{...response,status:403}));
    await assert.rejects(recordLookup(actor.id,lookup,{...response,body:"login page"}));
    assert.equal((await recentChecks(actor.id)).length,2);
    assert.deepEqual(await savedCheck(actor.id,prior.id),prior);
    await assert.rejects(savedCheck("another-user",prior.id));
    assert.deepEqual(await recentChecks("another-user"),[]);
  }finally{
    await prisma.user.delete({where:{id:actor.id}});
    await prisma.$disconnect();
  }
});
