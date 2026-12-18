import assert from "node:assert/strict";
import test from "node:test";
import type { SyncProgress } from "./dmp-deliveries";
import { dmpLaunch, dmpProgress } from "./dmp-relay";

const query = {
  origin: "https://dmp.extapps.homedepot.com", nonce: "ab36c781-82b5-45dc-b436-31dc066cdc3c",
  connectionId: "10bc6a3a-5244-482b-9fd7-d9363eedfa84", action: "morning", date: "2026-12-20",
};

test("DMP launches accept only dated previews from the expected site and one tab", () => {
  assert.deepEqual(dmpLaunch(query), {
    openerOrigin: query.origin, nonce: query.nonce, connectionId: query.connectionId,
    mode: "morning", dispatch: query.date,
  });
  assert.equal(dmpLaunch({...query, action: "date"})?.mode, "date");
  for (const override of [
    { origin: query.origin + ".invalid" }, { action: "start" }, { date: "2026-02-29" },
    { nonce: "x" }, { connectionId: undefined }, { connectionId: [query.connectionId] },
  ]) assert.equal(dmpLaunch({...query, ...override}), null);
});

test("DMP progress uses the saved dispatch and never posts customer data or failure details", () => {
  const launch = dmpLaunch(query)!;
  const run: SyncProgress = {
    id: "run", started: "2026-12-18", finished: null, phase: "orders", dispatch: "2026-12-19",
    dates: [], completed: 2, total: 3, failed: 1, deferred: 0, budget: 25, mine: true,
    next: "sensitive order", error: "sensitive response", skippedDates: 0,
  };
  assert.deepEqual(dmpProgress(launch, "running", run), {
    type: "temco-dmp-progress", nonce: query.nonce, state: "paused",
    dispatch: run.dispatch, completed: 2, total: 3,
  });
  assert.equal(dmpProgress(launch, "paused", {...run, phase: "review"}).state, "review");
  for (const phase of ["limited", "cancelled", "complete"]) {
    assert.equal(dmpProgress(launch, "running", {...run, phase, finished: run.started}).state, phase);
  }
});
