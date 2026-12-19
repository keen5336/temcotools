import assert from "node:assert/strict";
import test from "node:test";
import { isSthUnit, sthAuditPlan } from "./property-sth";
import type { SthDelivery } from "./sth";

const today = "2026-12-19",
  dispatch = "2026-12-21";
const item = {
  lpn: "DTR012345678",
  sku: "10001",
  orderNumber: "WN123",
  trackingNumber: "WN123-12345678",
  serialNumber: "",
};
const pick = { dispatch, route: "SH04", lane: "STG-9-A" };
const detail = {
  items: [
    { skuNumber: item.sku, modelNumber: "MODEL99", internetSkuNumber: "90001", lineNumber: "1", quantity: 1 },
  ],
  deliveryStartDateTime: dispatch + "T08:00:00-06:00",
  deliveryEndDateTime: "",
  promiseDate: "",
  status: "NA",
  service: "STH",
};
const row: SthDelivery = {
  workOrder: item.trackingNumber,
  customerOrderNumber: item.orderNumber,
  deliveryLocation: "5288",
  reservationId: "fixture",
  scheduledDeliveryDate: dispatch,
  deliveryStatus: "",
  promisedDeliveryDate: "",
  fulfillmentLocation: "6006",
  detail,
};

test("STH scheduled units use the matched product and date for one pick or changed-date label", () => {
  assert.ok(isSthUnit(item));
  assert.ok(isSthUnit({ ...item, trackingNumber: "" }));
  assert.ok(!isSthUnit({ ...item, lpn: "00-123", trackingNumber: "AGSH123456" }));
  for (const sku of ["10001", "90001", "model99"]) {
    const unit = { ...item, sku };
    const first = sthAuditPlan(unit, [row], null, today);
    assert.equal(first.labelDate, dispatch);
    assert.equal(first.labelKind, "");
    assert.equal(sthAuditPlan(unit, [row], null, today, undefined, today).labelKind, "standard");
    assert.equal(sthAuditPlan(unit, [row], null, today, pick, today).labelKind, "pick");
  }
  assert.equal(sthAuditPlan(item, [row], null, today, { ...pick, dispatch: today }).labelKind, "hold");
});

test("STH blocks ambiguous assignments, conflicting windows and unrelated orders", () => {
  for (const rows of [
    [],
    [row, row],
    [{ ...row, workOrder: "WN123-11111111" }],
    [{ ...row, customerOrderNumber: "OTHER" }],
    [{ ...row, deliveryStartDateTime: today }],
    [{ ...row, detail: { ...detail, items: [] } }],
    [{ ...row, detail: { ...detail, items: [...detail.items, ...detail.items] } }],
    [{ ...row, deliveryStatus: "COMPLETED", detail: { ...detail, status: "CANCELLED" } }],
  ]) {
    const decision = sthAuditPlan(item, rows, null, today, pick);
    assert.equal(decision.labelKind, "hold");
    assert.equal(decision.labelDate, "");
  }
  assert.equal(sthAuditPlan({ ...item, sku: "OTHER" }, [row], null, today, pick).labelKind, "hold");
});

test("only confirmed STH completions leave expected stock, and a scan always prompts review", () => {
  for (const status of ["CANCELLED", "COMP_W_EXP", "MSD_W_ATT", "UNKNOWN", "COMPLETED"]) {
    const current = { ...row, deliveryStatus: status, detail: { ...detail, status } };
    const decision = sthAuditPlan(item, [current], null, today);
    assert.equal(decision.labelKind, "hold");
    assert.equal("expected" in decision && decision.expected === false, status === "COMPLETED");
    const routed = sthAuditPlan(item, [current], null, today, pick);
    assert.equal(routed.labelKind, "hold");
    assert.ok(!("expected" in routed));
  }
});
