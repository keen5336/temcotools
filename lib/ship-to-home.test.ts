import test from "node:test";
import assert from "node:assert/strict";
import { classify, type Evidence } from "./ship-to-home-core";
import type { SthDelivery } from "./sth";

const base: Evidence = {
  today: "2026-12-21",
  orderNumber: "WN123",
  sku: "123",
  trackingNumber: "WN123-12345678",
  receipt: "2026-12-14",
  received: true,
  incoming: false,
  seen: "",
  countedAt: "2026-12-21T13:00:00Z",
  missing: false,
  conflict: false,
  lane: "",
  route: "",
  dispatch: "",
  finalized: "",
  deliveries: [],
};
const completed: SthDelivery = {
  workOrder: base.trackingNumber,
  customerOrderNumber: base.orderNumber,
  deliveryLocation: "5288",
  reservationId: "fixture",
  scheduledDeliveryDate: "2026-12-20",
  deliveryStatus: "COMPLETED",
  promisedDeliveryDate: "",
  fulfillmentLocation: "6006",
  detail: {
    items: [{ skuNumber: "123", modelNumber: "", internetSkuNumber: "", lineNumber: "1", quantity: 1 }],
    deliveryStartDateTime: "",
    deliveryEndDateTime: "",
    promiseDate: "",
    status: "COMPLETED",
    service: "STH",
  },
};
const check = (overrides: Partial<Evidence>) => classify({ ...base, ...overrides });
test("routing starts with receipt or physical sighting, independent of a scheduled date", () => {
  const inbound = { received: false, incoming: true, receipt: null };
  assert.equal(check({ ...inbound, deliveries: [completed] }).location, "Awaiting receipt");
  assert.equal(check(inbound).ready, false);
  assert.equal(check({ ...inbound, received: true, incoming: false }).ready, true);
  assert.equal(check({ ...inbound, seen: "2026-12-21T12:00:00Z" }).ready, true);
  assert.equal(check({}).ready, true);
  assert.equal(check({ unverified: true }).location, "Verify");
  assert.equal(check({ conflict: true }).ready, false);
});
test("a route on its own is not a Finals confirmation", () => {
  const lane = { dispatch: "2026-12-22", lane: "STG-9-A", route: "SH01" };
  assert.equal(check(lane).ready, false);
  assert.equal(check(lane).location, "In warehouse");
  const staged = { ...lane, missing: true, finalized: "2026-12-21T14:00:00Z" };
  assert.equal(check(staged).location, "Staged");
  assert.equal(check({ ...staged, dispatch: "2026-12-19" }).location, "Verify");
  assert.equal(check({ ...staged, seen: "2026-12-21T15:00:00Z" }).location, "In warehouse");
});
test("a later physical sighting supersedes an earlier missed count or completion", () => {
  assert.equal(check({ missing: true }).location, "Missing");
  assert.equal(check({ missing: true, seen: "2026-12-21T15:00:00Z" }).location, "In warehouse");
  assert.equal(check({ deliveries: [completed] }).location, "Delivered");
  for (const deliveries of [
    [completed, completed],
    [{ ...completed, workOrder: "other" }],
    [{ ...completed, detail: undefined }],
    [{ ...completed, deliveryStartDateTime: "2026-12-17T12:00:00Z" }],
  ]) {
    assert.notEqual(check({ deliveries }).location, "Delivered");
  }
  const later = check({ deliveries: [completed], seen: "2026-12-21T14:00:00Z" });
  assert.equal(later.location, "In warehouse");
  assert.equal(later.ready, false);
});
test("age and exceptions use calendar days and keep units visible", () => {
  for (const [day, band] of [
    ["17", "0–4 days"],
    ["16", "5–6 days"],
    ["15", "5–6 days"],
    ["14", "Day 7"],
    ["13", "8+ days"],
  ]) {
    assert.equal(check({ receipt: "2026-12-" + day }).band, band);
  }
  assert.equal(check({ receipt: null }).band, "Unknown");
  const review = {
    reason: "partial" as const,
    note: "Waiting for second box",
    reviewDay: "2026-12-22",
    by: "Manager",
    at: "",
  };
  assert.equal(check({ review }).ready, false);
  assert.equal(check({ review }).location, "In warehouse");
  assert.equal(check({ review, today: "2026-12-22" }).followUp, "Due");
  assert.equal(check({ review, today: "2026-12-22" }).ready, true);
});
