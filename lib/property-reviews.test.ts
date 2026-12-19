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

import { marsEvidence } from "./property-mars";

test("MARS disambiguates replacements and never clears a missing unit on weak evidence", () => {
  const u = {
    lpn: "LP1",
    orderNumber: "H-123",
    sku: "WASHER",
    trackingNumber: "MS1",
    serialNumber: "SN123456",
  };
  const row = {
    requestNumber: "123",
    orderNumber: u.orderNumber,
    modelNumber: u.sku,
    msNumber: u.trackingNumber,
    serialNumber: u.serialNumber,
    reasonCode: "CANCELLATION",
    vendorRaNumber: "",
    requested: "2026-12-19",
    returnStatus: "NOT SHIPPED",
  };
  const status = (returnStatus: string) => marsEvidence(u, [{ ...row, returnStatus }], [])?.kind;
  for (const name of ["SHIPPED", "RECEIVED"]) assert.equal(status(name), "departed");
  for (const name of ["NOT SHIPPED", "ADDED TO PICKUP"]) assert.equal(status(name), "pending");
  for (const name of ["NOT RECEIVED", "REMOVED FROM PICKUP", "OTHER"]) assert.equal(status(name), "review");
  assert.equal(marsEvidence(u, [{ ...row, serialNumber: "OTHER" }], []), null);
  assert.equal(marsEvidence(u, [{ ...row, modelNumber: "DRYER" }], []), null);
  assert.equal(marsEvidence(u, [{ ...row, orderNumber: "H-999" }], []), null);
  for (const change of [
    { msNumber: "MS2" },
    { serialNumber: "" },
    { serialNumber: "SN123456G" },
    { vendorRaNumber: "DENIED" },
  ])
    assert.equal(marsEvidence(u, [{ ...row, ...change }], [])?.kind, "review");
  assert.equal(marsEvidence(u, [row, row], [])?.kind, "review");
  assert.equal(marsEvidence(u, [row], [{ ...u, lpn: "LP2" }])?.kind, "review");
});
