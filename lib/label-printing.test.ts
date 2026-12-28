import test from "node:test";
import assert from "node:assert/strict";
import { sendLabelDirect } from "./label-printing";

test("raw printer releases scanner before HTTP timeout and reports a late failure without replay", async t => {
  const printer = {id:"1", endpoint:"http://fixture.invalid:9100",name:"Test",contentType:"text/plain"};
  Object.defineProperty(globalThis, "window", {value:globalThis,configurable:true});
  t.after(() => Reflect.deleteProperty(globalThis,"window"));
  let fail!: (error: Error) => void;
  const request = t.mock.method(globalThis, "fetch", () => new Promise((_,reject) => { fail=reject; }));
  const reports: boolean[] = [];
  await sendLabelDirect(printer,"fixture",(_,ok)=>reports.push(ok));
  assert.deepEqual(reports,[]);
  fail(Error("late error"));
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(reports,[false]);
  assert.equal(request.mock.callCount(),1);
  request.mock.mockImplementation(async()=>{throw Error("blocked");});
  await assert.rejects(sendLabelDirect(printer,"fixture"),/Check printer/);
});
