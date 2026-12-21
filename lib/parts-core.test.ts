import test from "node:test";
import assert from "node:assert/strict";
import { buildParts, identifyPart, partsCatalog } from "./parts-core";

const hose = {routeCode:"SH01", driverName:"Driver", sku:"932694", description:"M925 M925 - WTW4307SW", qty:2};
const event = {route:"SH01", code:"M925", expected:2, placed:2, note:"", id:10, createdAt:new Date(), user:null};

test("each exact bin barcode resolves to one part by M code or SKU", () => {
  for (const p of partsCatalog) {
    assert.equal(identifyPart(p.sku), p);
    assert.equal(identifyPart(" "+p.code.toLowerCase()), p);
  }
  assert.equal(identifyPart("M925extra"),undefined);
  assert.equal(identifyPart("M901"),undefined);
  assert.equal(identifyPart("932694")?.code,"M925");
});

test("aggregate kits by route without counting services, unknown codes or pieces inside a pack", () => {
  const board = buildParts([hose,{...hose,description:"M925 stainless 2-pack"}, {...hose,routeCode:"sh02"},
    {...hose,description:"M901 haul away",sku:"174602"},{...hose,description:"M944 install",sku:"11"},
    {...hose,description:"M999 unclassified",sku:"999"}], [{routeCode:"SH01",lane:"STG-11-B"}], []);
  assert.equal(board.warnings.length,1);
  assert.deepEqual(board.bins.map(b=>[b.route,b.lane,b.lines[0].expected]),[["SH01","STG-11-B",4],["SH02","",2]]);
  assert.equal(buildParts([],[],[]).bins.length,0);
});

test("amending a packed route requires verifying changed totals or removing prior contents", () => {
  const stable = buildParts([hose],[],[event]);
  assert.equal(stable.complete,1);
  const changed = buildParts([{...hose,qty:1}],[],[event]).bins[0].lines[0];
  assert.equal(changed.confirmation,null);
  assert.equal(changed.previous,2);
  const moved = buildParts([{...hose,routeCode:"SH02"}],[],[event]);
  assert.deepEqual(moved.bins.map(b=>b.lines[0].expected),[0,2]);
  assert.equal(moved.complete,0);
  assert.equal(buildParts([],[],[{...event,id:11,expected:0,placed:0},event]).bins.length,0);
});
