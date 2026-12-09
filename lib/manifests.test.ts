import assert from "node:assert/strict";
import test from "node:test";
import {
  diffManifestSnapshots,
  extractRouteCode,
  isServiceOrAccessoryItem,
  normalizeManifestDate,
  normalizeManifestPayload,
} from "./manifests-core";

test("normalizeManifestDate parses MM/DD/YYYY with time and ISO dates", () => {
  assert.equal(normalizeManifestDate("12/9/2026 6:00 AM"), "2026-12-09");
  assert.equal(normalizeManifestDate("2026/12/10"), "2026-12-10");
  assert.equal(normalizeManifestDate("2026-12-10"), "2026-12-10");
  assert.throws(() => normalizeManifestDate("not-a-date"));
});

test("extractRouteCode handles spaced and compact SH codes", () => {
  assert.equal(extractRouteCode("(ASFB)ORE, NICHOLAS L SH08", "", ""), "SH08");
  assert.equal(extractRouteCode("(44364)DeJesus, Julio(FG2G CORP)SH25", "", ""), "SH25");
  assert.equal(extractRouteCode("", "BOX_26_TEMCO_3PLShakopee_04_12092026", "123"), "TRUCK-04");
});

test("isServiceOrAccessoryItem classifies M9xx, M98A, and Revisit lines accurately", () => {
  assert.equal(isServiceOrAccessoryItem("174602", "M901 M901-HAUL AWAY YOUR OLD APPLIANCE"), true);
  assert.equal(isServiceOrAccessoryItem("1010667788", "M98A M98A-HAUL AWAY SECOND LAUNDRY UNIT"), true);
  assert.equal(isServiceOrAccessoryItem("863701", "Revisit - INSTALL + HAUL AWAY FRIDGE"), true);
  assert.equal(isServiceOrAccessoryItem("1007614482", "GRFS2853AD Gallery 36 in. 28 cu. ft. Refrigerator"), false);
  assert.equal(isServiceOrAccessoryItem("1002356699", "STACKIT7X Front Loading Laundry Stacking Kit"), false);
});

test("normalizeManifestPayload skips Initial, Final, ComplexPickup and computes stable hashes", () => {
  const payload = {
    manifestDate: "12/9/2026 6:00 AM",
    routes: [
      {
        routeId: "27396122",
        resourceKey: "BOX_26_TEMCO_3PLShakopee_25_12092026",
        driverName: "(ASFB)ORE, NICHOLAS L SH08",
        stops: [
          { stopNumber: 0, stopType: "Initial", items: [] },
          {
            stopNumber: 1,
            stopType: "ComplexPickup",
            serviceType: "STH - Outside Delivery",
            customerOrderNumber: "WK46535956",
            dwoNumber: "WK46535956-38601946",
            clientName: "3PL MDO 5288",
            address: "804 Valley Park Dr",
            items: [{ qty: 1, sku: "1014854620", description: "Rolling Tool Chest" }],
          },
          {
            stopNumber: 11,
            stopType: "ComplexDropoff",
            serviceType: "STH - Outside Delivery",
            customerOrderNumber: "WK46535956",
            dwoNumber: "WK46535956-38601946",
            clientName: "Douglas Vorderbruggen",
            address: "564 127th St NE",
            items: [{ qty: 1, sku: "1014854620", description: "Rolling Tool Chest" }],
          },
          {
            stopNumber: 10,
            stopType: "Dropoff",
            serviceType: "Home Delivery",
            customerOrderNumber: "H2808-393309",
            dwoNumber: "203823787",
            clientName: "JESSICA LUND",
            address: "123 Main St",
            items: [
              { qty: 1, sku: "1009201648", description: "WDP6W 27 in. Laundry Pedestal" },
              { qty: 1, sku: "1009201648", description: "WDP6W 27 in. Laundry Pedestal" },
              { qty: 1, sku: "174602", description: "M901 M901-HAUL AWAY YOUR OLD APPLIANCE" },
            ],
          },
          { stopNumber: 14, stopType: "Final", items: [] },
        ],
      },
      {
        routeId: "27396083",
        resourceKey: "BOX_26_TEMCO_3PLShakopee_04_12092026",
        driverName: "",
        stops: [
          { stopNumber: 0, stopType: "Initial", items: [] },
          { stopNumber: 1, stopType: "Final", items: [] },
        ],
      },
    ],
  };

  const a = normalizeManifestPayload(payload);
  const b = normalizeManifestPayload(payload);
  assert.equal(a.manifestDate, "2026-12-09");
  assert.equal(a.routeCount, 1);
  assert.equal(a.stopCount, 2);
  assert.equal(a.itemCount, 4);
  assert.equal(a.physicalCount, 3);
  assert.equal(a.serviceCount, 1);
  assert.equal(a.contentHash, b.contentHash);
  assert.deepEqual(
    a.items.filter((i) => i.sku === "1009201648").map((i) => i.itemKey),
    ["H2808-393309|203823787|1009201648#1", "H2808-393309|203823787|1009201648#2"],
  );
});

test("diffManifestSnapshots detects added, removed, moved route, qty change, and driver change", () => {
  const prev = normalizeManifestPayload({
    manifestDate: "2026-12-10",
    routes: [
      {
        driverName: "DRIVER A SH08",
        stops: [
          {
            stopNumber: 1,
            stopType: "Dropoff",
            serviceType: "Home Delivery",
            customerOrderNumber: "ORD-1",
            dwoNumber: "DWO-1",
            clientName: "Alice",
            address: "1 A St",
            items: [
              { qty: 1, sku: "SKU-STAY", description: "Fridge" },
              { qty: 1, sku: "SKU-REMOVE", description: "Range" },
              { qty: 1, sku: "SKU-QTY", description: "Cabinet" },
            ],
          },
          {
            stopNumber: 2,
            stopType: "Dropoff",
            serviceType: "Home Delivery",
            customerOrderNumber: "ORD-MOVE",
            dwoNumber: "DWO-2",
            clientName: "Bob",
            address: "2 B St",
            items: [{ qty: 1, sku: "SKU-MOVE", description: "Washer" }],
          },
        ],
      },
    ],
  });

  const curr = normalizeManifestPayload({
    manifestDate: "2026-12-10",
    routes: [
      {
        driverName: "DRIVER B SH08",
        stops: [
          {
            stopNumber: 1,
            stopType: "Dropoff",
            serviceType: "Home Delivery",
            customerOrderNumber: "ORD-1",
            dwoNumber: "DWO-1",
            clientName: "Alice",
            address: "1 A St",
            items: [
              { qty: 1, sku: "SKU-STAY", description: "Fridge" },
              { qty: 2, sku: "SKU-QTY", description: "Cabinet" },
              { qty: 1, sku: "SKU-ADD", description: "Dryer" },
            ],
          },
        ],
      },
      {
        driverName: "DRIVER C SH15",
        stops: [
          {
            stopNumber: 1,
            stopType: "Dropoff",
            serviceType: "Home Delivery",
            customerOrderNumber: "ORD-MOVE",
            dwoNumber: "DWO-2",
            clientName: "Bob",
            address: "2 B St",
            items: [{ qty: 1, sku: "SKU-MOVE", description: "Washer" }],
          },
        ],
      },
    ],
  });

  const diff = diffManifestSnapshots(prev.items, curr.items, prev.routes, curr.routes);
  assert.equal(diff.summary.added, 1);
  assert.equal(diff.added[0].sku, "SKU-ADD");
  assert.equal(diff.summary.removed, 1);
  assert.equal(diff.removed[0].sku, "SKU-REMOVE");
  assert.equal(diff.summary.moved, 1);
  assert.equal(diff.moved[0].previousRouteCode, "SH08");
  assert.equal(diff.moved[0].routeCode, "SH15");
  assert.equal(diff.summary.changed, 1);
  assert.equal(diff.changed[0].sku, "SKU-QTY");
  assert.match(diff.changed[0].changes[0], /Qty 1 → 2/);
  assert.equal(diff.driverChanges.length, 1);
  assert.equal(diff.driverChanges[0].routeCode, "SH08");
});
