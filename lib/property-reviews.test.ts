import test from "node:test";
import assert from "node:assert/strict";
import { criticalMissing } from "./property-evidence";
import { makeIssue } from "./property-reviews";
import type { PropertyReviewEvent } from "@prisma/client";
test("any future appointment after a previous scan, or received for either upcoming delivery day", () => {
  const flag = (date: string, seen = false, prior = false, received = true) =>
    criticalMissing("2026-12-19", date, seen, prior, received);
  assert.ok(flag("2026-12-21"));
  assert.ok(flag("2026-12-22"));
  assert.ok(flag("2027-01-15", false, true, false));
  assert.equal(flag("2026-12-21", true, true), "");
  assert.equal(flag("2026-12-19", false, true), "");
  assert.equal(flag("2026-12-22", false, false, false), "");
  assert.equal(flag("2026-12-23"), "");
  assert.equal(flag("2026-12-20"), "");
  assert.equal(flag("", false, true), "");
});
test("follow-ups expire and do not silence a different appointment or cancellation", () => {
  const prior = makeIssue("age", "Over 30 days", "Router", "2027-01-01", [], new Date());
  const history = [
    {
      topic: "age",
      action: "snooze",
      until: new Date(2000),
      evidence: prior.evidence,
    } as PropertyReviewEvent,
  ];
  assert.equal(
    makeIssue("age", prior.reason, "Router", "2027-01-01", history, new Date(1000)).state,
    "Snoozed",
  );
  assert.equal(makeIssue("age", prior.reason, "Router", "2027-01-01", history, new Date(2000)).state, "Open");
  assert.equal(makeIssue("age", prior.reason, "Router", "2027-02-01", history, new Date(1000)).state, "Open");
  assert.equal(makeIssue("mars", "Send to MARS", "Warehouse", [], history, new Date(1000)).state, "Open");
});
