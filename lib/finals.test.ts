import assert from "node:assert/strict";
import test from "node:test";
import {
  buildFinalsItemsFromManifest,
  computeFinalsAmendmentDiff,
  finalsItemsToCsv,
  matchFinalsScan,
  summarizeFinalsItems,
  UNASSIGNED_LANE,
  type FinalsItemLike,
} from "./finals-core";
import type { WmsInventoryRecord } from "./wms-inventory-core";

function inv(overrides: Partial<WmsInventoryRecord> & { lpn: string; orderNumber: string; sku: string }): WmsInventoryRecord {
  return {
    status: "Staged",
    trackingNumber: "",
    vendor: "HOME DEPOT",
    receivedDate: "2026-12-08",
    description: "Test Appliance",
    ...overrides,
  };
}

test("buildFinalsItemsFromManifest skips services and items without LPNs and assigns lanes", () => {
  const res = buildFinalsItemsFromManifest({
    manifestItems: [
      {
        routeCode: "SH17",
        driverName: "THEUS, ROBERT SH17",
        stopNumber: 1,
        customerOrderNumber: "W1001",
        dwoNumber: "DWO-1",
        clientName: "Alice",
        sku: "1001234",
        description: "WM4000HWA Washer",
        qty: 1,
        isServiceOrAccessory: false,
      },
      {
        routeCode: "SH17",
        driverName: "THEUS, ROBERT SH17",
        stopNumber: 1,
        customerOrderNumber: "W1001",
        dwoNumber: "DWO-1",
        clientName: "Alice",
        sku: "M901",
        description: "M901 Haul Away",
        qty: 1,
        isServiceOrAccessory: true,
      },
      {
        routeCode: "SH17",
        driverName: "THEUS, ROBERT SH17",
        stopNumber: 2,
        customerOrderNumber: "W1002",
        dwoNumber: null,
        clientName: "Bob",
        sku: "PART-99",
        description: "Hose Kit (No LPN)",
        qty: 1,
        isServiceOrAccessory: false,
      },
      {
        routeCode: "SH21",
        driverName: "MARCOS SH21",
        stopNumber: 1,
        customerOrderNumber: "W2001",
        dwoNumber: null,
        clientName: "Carol",
        sku: "SKU-FRIDGE",
        description: "RF28R7201SR Fridge",
        qty: 1,
        isServiceOrAccessory: false,
      },
    ],
    inventoryRows: [
      inv({ lpn: "LPN-OLD", orderNumber: "W1001", sku: "WM4000HWA", status: "Delivered", receivedDate: "2026-11-01" }),
      inv({ lpn: "LPN-ACTIVE", orderNumber: "W1001", sku: "WM4000HWA", status: "Staged", receivedDate: "2026-12-08" }),
      inv({ lpn: "LPN-FRIDGE", orderNumber: "W2001", sku: "RF28R7201SR", status: "Put Away" }),
    ],
    laneByRoute: new Map([
      ["SH17", "STG-9-A"],
      ["SH21", "STG-7-B"],
    ]),
  });

  assert.equal(res.skippedServiceCount, 1);
  assert.equal(res.skippedNoLpnCount, 1);
  assert.equal(res.items.length, 2);
  // Sorted naturally: STG-7-B before STG-9-A
  assert.equal(res.items[0].lane, "STG-7-B");
  assert.equal(res.items[0].lpn, "LPN-FRIDGE");
  assert.equal(res.items[1].lane, "STG-9-A");
  assert.equal(res.items[1].lpn, "LPN-ACTIVE");
});

test("matchFinalsScan enforces lane boundaries and distinguishes already_finalized vs wrong_lane", () => {
  const items = [
    {
      id: "1",
      lane: "STG-9-A",
      routeCode: "SH17",
      lpn: "LPN-001",
      trackingNumber: "TRK-1",
      customerOrderNumber: "W1001",
      finalizedAt: null,
      removedInAmendment: null,
    },
    {
      id: "2",
      lane: "STG-9-A",
      routeCode: "SH17",
      lpn: "LPN-002",
      trackingNumber: null,
      customerOrderNumber: "W1002",
      finalizedAt: "2026-12-09T15:00:00.000Z",
      removedInAmendment: null,
    },
    {
      id: "3",
      lane: "STG-10-B",
      routeCode: "SH06",
      lpn: "LPN-003",
      trackingNumber: null,
      customerOrderNumber: "W1003",
      finalizedAt: null,
      removedInAmendment: null,
    },
    {
      id: "4",
      lane: "STG-9-A",
      routeCode: "SH17",
      lpn: "LPN-REMOVED",
      trackingNumber: null,
      customerOrderNumber: "W1004",
      finalizedAt: null,
      removedInAmendment: 1,
    },
  ];

  assert.equal(matchFinalsScan({ items, scannedValue: "lpn-001", currentLane: "STG-9-A" }).outcome, "matched");
  assert.equal(matchFinalsScan({ items, scannedValue: "LPN-002", currentLane: "STG-9-A" }).outcome, "already_finalized");
  const wrong = matchFinalsScan({ items, scannedValue: "LPN-003", currentLane: "STG-9-A" });
  assert.equal(wrong.outcome, "wrong_lane");
  assert.equal(wrong.item?.lane, "STG-10-B");
  assert.equal(matchFinalsScan({ items, scannedValue: "LPN-REMOVED", currentLane: "STG-9-A" }).outcome, "not_in_final");
  assert.equal(matchFinalsScan({ items, scannedValue: "UNKNOWN", currentLane: "STG-9-A" }).outcome, "not_in_final");
});

test("summarizeFinalsItems calculates total and per-lane percentages, scan vs manual_ui counts, and CSV export", () => {
  const items: FinalsItemLike[] = [
    {
      id: "a",
      lane: "STG-9-A",
      routeCode: "SH17",
      driverName: "Driver 17",
      stopNumber: 1,
      customerOrderNumber: "W1",
      dwoNumber: null,
      clientName: "A",
      lpn: "LPN-A",
      sku: "S1",
      description: "Washer",
      trackingNumber: null,
      vendor: null,
      inventoryStatus: "Staged",
      finalizedAt: "2026-12-09T15:01:00.000Z",
      finalizedMethod: "scan",
      finalizedBy: "Alex",
      manualNote: null,
      addedInAmendment: 0,
      removedInAmendment: null,
    },
    {
      id: "b",
      lane: "STG-9-A",
      routeCode: "SH17",
      driverName: "Driver 17",
      stopNumber: 2,
      customerOrderNumber: "W2",
      dwoNumber: null,
      clientName: "B",
      lpn: "LPN-B",
      sku: "S2",
      description: "Dryer",
      trackingNumber: null,
      vendor: null,
      inventoryStatus: "Staged",
      finalizedAt: "2026-12-09T15:05:00.000Z",
      finalizedMethod: "manual_ui",
      finalizedBy: "Alex",
      manualNote: "Barcode torn",
      addedInAmendment: 0,
      removedInAmendment: null,
    },
    {
      id: "c",
      lane: UNASSIGNED_LANE,
      routeCode: "SH09",
      driverName: "Driver 09",
      stopNumber: 1,
      customerOrderNumber: "W3",
      dwoNumber: null,
      clientName: "C",
      lpn: "LPN-C",
      sku: "S3",
      description: "Range",
      trackingNumber: null,
      vendor: null,
      inventoryStatus: "Staged",
      finalizedAt: null,
      finalizedMethod: null,
      finalizedBy: null,
      manualNote: null,
      addedInAmendment: 1,
      removedInAmendment: null,
    },
    {
      id: "d",
      lane: "STG-9-A",
      routeCode: "SH17",
      driverName: "Driver 17",
      stopNumber: 3,
      customerOrderNumber: "W4",
      dwoNumber: null,
      clientName: "D",
      lpn: "LPN-D",
      sku: "S4",
      description: "Removed Item",
      trackingNumber: null,
      vendor: null,
      inventoryStatus: "Staged",
      finalizedAt: null,
      finalizedMethod: null,
      finalizedBy: null,
      manualNote: null,
      addedInAmendment: 0,
      removedInAmendment: 1,
    },
  ];

  const summary = summarizeFinalsItems(items);
  assert.equal(summary.totalItems, 3);
  assert.equal(summary.removedCount, 1);
  assert.equal(summary.finalizedCount, 2);
  assert.equal(summary.scannedCount, 1);
  assert.equal(summary.manualUiCount, 1);
  assert.equal(summary.remainingCount, 1);
  assert.equal(summary.percentComplete, 67);
  assert.equal(summary.lanes[0].lane, "STG-9-A");
  assert.equal(summary.lanes[0].percentComplete, 100);
  assert.equal(summary.lanes[0].completed, true);
  assert.equal(summary.lanes[0].manualUiCount, 1);
  assert.equal(summary.lanes[1].lane, UNASSIGNED_LANE);
  assert.equal(summary.lanes[1].percentComplete, 0);

  const csv = finalsItemsToCsv(items);
  assert.ok(csv.includes("Manual (UI)"));
  assert.ok(csv.includes("Barcode torn"));
  assert.ok(csv.includes("Removed (Amend #1)"));
});

test("computeFinalsAmendmentDiff tracks added, removed, and lane-moved LPNs", () => {
  const existing = [
    { id: "1", lpn: "LPN-1", lane: "STG-9-A", routeCode: "SH17", stopNumber: 1, inventoryStatus: "Staged", removedInAmendment: null },
    { id: "2", lpn: "LPN-2", lane: "STG-9-A", routeCode: "SH17", stopNumber: 2, inventoryStatus: "Staged", removedInAmendment: null },
  ];
  const next = [
    {
      lane: "STG-10-A",
      routeCode: "SH17",
      driverName: null,
      stopNumber: 1,
      customerOrderNumber: "W1",
      dwoNumber: null,
      clientName: "A",
      lpn: "LPN-1",
      sku: "S1",
      description: "Washer",
      trackingNumber: null,
      vendor: null,
      inventoryStatus: "Staged",
    },
    {
      lane: "STG-9-B",
      routeCode: "SH10",
      driverName: null,
      stopNumber: 1,
      customerOrderNumber: "W3",
      dwoNumber: null,
      clientName: "C",
      lpn: "LPN-3",
      sku: "S3",
      description: "Range",
      trackingNumber: null,
      vendor: null,
      inventoryStatus: "Staged",
    },
  ];
  const diff = computeFinalsAmendmentDiff(existing, next);
  assert.equal(diff.toAdd.length, 1);
  assert.equal(diff.toAdd[0].lpn, "LPN-3");
  assert.equal(diff.toRemove.length, 1);
  assert.equal(diff.toRemove[0].lpn, "LPN-2");
  assert.equal(diff.movedLaneCount, 1);
});
