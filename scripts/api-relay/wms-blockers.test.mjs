import test from "node:test";
import assert from "node:assert/strict";
import { createBlockerActions } from "./wms-blockers.mjs";
import { buildWmsBlockerProgram } from "./build-wms-blockers.mjs";

const date = "2026/12/14";
const leaf = (stop, line) => ({ Pocds_Uid: stop, Pocdsi_Uid: line, PartNumber: "P" + line, Order: "order" + stop });
function fixture(t, trees, write) {
  const oldLocation = globalThis.location;
  globalThis.location = { origin: "https://wms.example" };
  t.after(() => {
    if (oldLocation) globalThis.location = oldLocation;
    else delete globalThis.location;
  });
  const reads = [], writes = [];
  let current = true;
  const nativeFetch = async (url, init) => {
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.redirect, "error");
    const fields = Object.fromEntries(new URLSearchParams(init.body));
    const path = new URL(url).pathname;
    if (path.endsWith("/GetDeliveryRoutes")) {
      assert.deepEqual(fields, { warehouseUid: "162", dispatchDate: date });
      reads.push("board");
      return Response.json({ Data: Object.keys(trees).map(route => ({ RouteNumber: route, Pocd_Uid: route })) });
    }
    if (path.endsWith("/GetDeliveryRouteDetailsTree")) {
      assert.equal(fields.dispatchDate, date);
      reads.push(fields.routeNumber + "/" + fields.columnName);
      const value = trees[fields.routeNumber][fields.columnName];
      return Response.json(Array.isArray(value) ? { Data: value } : value);
    }
    writes.push({ path, fields });
    return write(fields, writes.length);
  };
  const actions = createBlockerActions({
    nativeFetch, warehouseUid: "162", isCurrent: () => current, isRealRoute: () => true,
    routeBlockers: row => Object.keys(trees[row.RouteNumber]).map(key => ({ key, label: key })),
  });
  const review = async () => actions.inspect(date, await actions.scan(date));
  return { actions, reads, writes, review, disconnect: () => { current = false; } };
}

test("board stays read-only, review drills into all blocked columns, duplicate lines removed just once", async t => {
  const f = fixture(t, { SH01: { Picking: [leaf(7, 80)], Failed: [leaf(7, 80)] }, SH02: { Loading: [leaf(8,81)] } },
    () => Response.json({ Success: true }));
  const routes = await f.actions.scan(date);
  assert.deepEqual(f.reads, ["board"]);
  const { items } = await f.actions.inspect(date, routes);
  assert.deepEqual(f.reads, ["board", "SH01/Picking", "SH01/Failed", "SH02/Loading"]);
  assert.equal(f.writes.length, 0);
  assert.deepEqual(items[0].labels, ["Picking", "Failed"]);
  const results = await f.actions.clear(date, items);
  assert.deepEqual(results.map(r => r.outcome), ["removed", "removed"]);
  assert.deepEqual(f.writes.map(w => w.fields), [{ pocdsi_Uid: "80" }, { pocdsi_Uid: "81" }]);
});

test("reject line first, unschedule once, skip siblings and continue the next stop", async t => {
  const f = fixture(t, { SH01: { Failed: [leaf(5, 20), leaf(5, 21), leaf(6, 23)] } },
    fields => Response.json({ Success: fields.pocdsi_Uid !== "20", Message: "Cannot remove last line" }));
  const { items } = await f.review();
  const results = await f.actions.clear(date, items);
  assert.deepEqual(results.map(r => r.outcome), ["unscheduled","skipped","removed"]);
  assert.deepEqual(f.writes[0], { path: "/PODWeb/DeliveryPreparation/DeleteLineFromStop", fields: { pocdsi_Uid: "20" } });
  assert.deepEqual(f.writes[1], { path: "/PODWeb/CdnScheduling/SimplifiedScheduling",
    fields: { pocds_Uid: "5", actionType: "Unschedule", appointmentDate: "" } });
  assert.equal(f.writes.length, 3);
});

test("HTTP validation failure falls back, rejection of both actions is visible", async t => {
  const f = fixture(t, { SH01: { Failed: [leaf(5,20)] } }, (_, n) =>
    n === 1 ? new Response("invalid line", { status: 422 }) : Response.json({ Success: false, Message: "Stop locked" }));
  const [result] = await f.actions.clear(date, (await f.review()).items);
  assert.equal(result.outcome, "failed");
  assert.match(result.detail, /422.*Stop locked/);
  assert.equal(f.writes.length, 2);
});

test("missing IDs are explicit, never send zero, no guessed fallback", async t => {
  const f = fixture(t, { SH01: { Inspect: [leaf(7,0), leaf(0,21), leaf(0,0), leaf(7,0)] } },
    fields => Response.json({ Success: !fields.pocdsi_Uid }));
  const { items, warnings } = await f.review();
  assert.equal(warnings.length, 1);
  const results = await f.actions.clear(date, items);
  assert.deepEqual(results.map(r => r.outcome), ["failed", "unscheduled"]);
  assert.deepEqual(f.writes.map(w => w.fields), [
    { pocdsi_Uid:"21" }, { pocds_Uid:"7", actionType:"Unschedule", appointmentDate:"" },
  ]);
});

test("lost reply, session error, unreadable body and server failure stop the batch without escalation", async t => {
  for (const write of [
    () => { throw new Error("timeout"); },
    () => new Response("<html>Sign in</html>"),
    () => Response.json({ Success:false }, { status:403 }),
    () => Response.json({}, { status:500 }),
    () => Response.json({}),
  ]) {
    const f = fixture(t, { SH01:{ Picking:[leaf(7,9), leaf(8,15)] } }, write);
    const result = await f.actions.clear(date, (await f.review()).items);
    assert.deepEqual(result.map(r => r.outcome), ["unknown"]);
    assert.equal(f.writes.length, 1);
  }
});

test("review never includes later arrivals and skips a moved line", async t => {
  const trees = { SH01: { Failed:[leaf(7,9)] } };
  const f = fixture(t, trees);
  const { items } = await f.review();
  trees.SH01.Failed = [leaf(8,9),leaf(7,10)];
  const result = await f.actions.clear(date, items);
  assert.deepEqual(result.map(r => r.outcome), ["skipped"]);
  assert.equal(f.writes.length, 0);
  f.disconnect();
  await assert.rejects(f.actions.clear(date, items), /relay changed/);
});

test("cannot approve incomplete reads or conflicting targets", async t => {
  const trees = { SH01:{ Failed:[leaf(7,9)], Picking: { Success:false } } };
  const f = fixture(t, trees);
  await assert.rejects(f.review(), /rejected/);
  trees.SH01.Picking = [leaf(8,9)];
  await assert.rejects(f.review(), /conflicting/);
  assert.equal(f.writes.length, 0);
});

test("draft builder rejects a changed relay revision or missing integration points", () => {
  assert.throws(() => buildWmsBlockerProgram({id:"wms",revision:10}), /revision/);
  assert.throws(() => buildWmsBlockerProgram({id:"wms",revision:9,program:""}), /source changed/);
});
