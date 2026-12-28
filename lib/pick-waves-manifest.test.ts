import assert from "node:assert/strict";
import test from "node:test";
import { isSameWarehouseDay, matchManifestItemsToInventory } from "./pick-waves-manifest-core";

test("isSameWarehouseDay compares calendar dates in America/Chicago", () => {
  // 2026-12-09 23:30 CST = 2026-12-10T05:30:00Z, 2026-12-09 08:00 CST = 2026-12-09T14:00:00Z
  assert.equal(isSameWarehouseDay("2026-12-09T14:00:00Z", new Date("2026-12-10T05:30:00Z")), true);
  // 2026-12-10 00:30 CST = 2026-12-10T06:30:00Z (next Central day)
  assert.equal(isSameWarehouseDay("2026-12-09T14:00:00Z", new Date("2026-12-10T06:30:00Z")), false);
});

test("matchManifestItemsToInventory handles exact SKU, model prefix, MO Replacement priority, multi-qty, and unmatched", () => {
  const manifestItems = [
    // Service line — must be ignored
    {
      routeCode: "SH08",
      stopNumber: 1,
      serviceType: "Home Delivery",
      customerOrderNumber: "ORD-1",
      dwoNumber: "DWO-1",
      clientName: "Alice",
      sku: "174602",
      description: "M901 M901-HAUL AWAY",
      qty: 1,
      isServiceOrAccessory: true,
    },
    // STH multi-qty with 2 LPNs -> should emit 2 pick wave items
    {
      routeCode: "SH08",
      stopNumber: 2,
      serviceType: "STH - Outside Delivery",
      customerOrderNumber: "WN79676524",
      dwoNumber: "WN79676524-38878479",
      clientName: "Natalie",
      sku: "1000014437",
      description: "Shaker 24 in. Cabinet",
      qty: 2,
      isServiceOrAccessory: false,
    },
    // STH multi-qty on 1 pallet LPN -> should emit 1 pick wave item
    {
      routeCode: "SH26",
      stopNumber: 3,
      serviceType: "STH - Outside Delivery",
      customerOrderNumber: "WK46109551",
      dwoNumber: "WK46109551-1",
      clientName: "Bob",
      sku: "1012460550",
      description: "Flooring",
      qty: 12,
      isServiceOrAccessory: false,
    },
    // MO Replacement (model number in description): must prefer active over old Delivered
    {
      routeCode: "SH07",
      stopNumber: 4,
      serviceType: "MO Replacement",
      customerOrderNumber: "WN78367418",
      dwoNumber: "4196674A",
      clientName: "Carol",
      sku: "1010189882",
      description: "ELTE7300AW 4.4 cu. ft. Stacked Washer",
      qty: 1,
      isServiceOrAccessory: false,
    },
    // Two separate qty=1 lines for same SKU -> must get 2 distinct LPNs
    {
      routeCode: "SH08",
      stopNumber: 5,
      serviceType: "Home Delivery",
      customerOrderNumber: "H2808-393309",
      dwoNumber: "203823787",
      clientName: "Jessica",
      sku: "1009201648",
      description: "WDP6W 27 in. Laundry Pedestal",
      qty: 1,
      isServiceOrAccessory: false,
    },
    {
      routeCode: "SH08",
      stopNumber: 5,
      serviceType: "Home Delivery",
      customerOrderNumber: "H2808-393309",
      dwoNumber: "203823787",
      clientName: "Jessica",
      sku: "1009201648",
      description: "WDP6W 27 in. Laundry Pedestal",
      qty: 1,
      isServiceOrAccessory: false,
    },
    // Unmatched item -> emitted with lpn: null and counted in unmatchedLines
    {
      routeCode: "SH07",
      stopNumber: 6,
      serviceType: "Home Delivery",
      customerOrderNumber: "WK45077644",
      dwoNumber: "204291138",
      clientName: "Dave",
      sku: "1014350982",
      description: "RF70F29MER Bespoke Fridge",
      qty: 1,
      isServiceOrAccessory: false,
    },
  ];

  const inventoryRows = [
    { lpn: "C1203588835", status: "Placing", orderNumber: "WN79676524", trackingNumber: "TRK-A", vendor: "STH", receivedDate: "2026-12-08", sku: "1000014437", description: "Cabinet" },
    { lpn: "C1203588836", status: "Placing", orderNumber: "WN79676524", trackingNumber: "TRK-A", vendor: "STH", receivedDate: "2026-12-08", sku: "1000014437", description: "Cabinet" },
    { lpn: "DNL002725256", status: "Pick Wait", orderNumber: "WK46109551", trackingNumber: "TRK-B", vendor: "STH", receivedDate: "2026-12-08", sku: "1012460550", description: "Flooring" },
    { lpn: "00-000M-OLD", status: "Delivered", orderNumber: "WN78367418", trackingNumber: "TRK-OLD", vendor: "THD", receivedDate: "2026-12-01", sku: "ELTE7300AW", description: "Old Washer" },
    { lpn: "00-000M-NEW", serialNumber: "SN000012", status: "Pick Wait", orderNumber: "WN78367418", trackingNumber: "TRK-NEW", vendor: "THD", receivedDate: "2026-12-08", sku: "ELTE7300AW", description: "New Washer" },
    { lpn: "00-000G-PED1", status: "Placing", orderNumber: "H2808-393309", trackingNumber: "TRK-P", vendor: "THD", receivedDate: "2026-12-08", sku: "WDP6W", description: "Pedestal" },
    { lpn: "00-000G-PED2", status: "Placing", orderNumber: "H2808-393309", trackingNumber: "TRK-P", vendor: "THD", receivedDate: "2026-12-08", sku: "WDP6W", description: "Pedestal" },
  ];

  const result = matchManifestItemsToInventory(manifestItems, inventoryRows);
  assert.equal(result.physicalManifestLines, 6);
  assert.equal(result.matchedLines, 5);
  assert.equal(result.unmatchedLines, 1);
  assert.equal(result.matchedLpnCount, 6);
  assert.equal(result.items.length, 7); // 2 cabinets + 1 flooring + 1 replacement + 2 pedestals + 1 unmatched

  const replacement = result.items.find((i) => i.orderNumber === "WN78367418");
  assert.equal(replacement?.serialNumber, "SN000012");
  assert.equal(replacement?.lpn, "00-000M-NEW");

  const pedestals = result.items.filter((i) => i.orderNumber === "H2808-393309").map((i) => i.lpn).sort();
  assert.deepEqual(pedestals, ["00-000G-PED1", "00-000G-PED2"]);

  const unmatched = result.items.find((i) => i.orderNumber === "WK45077644");
  assert.equal(unmatched?.lpn, null);
});

test("specific manifest shipment outranks WMS delivery status", () => {
  const m = {routeCode:"SH01",stopNumber:1,serviceType:"",customerOrderNumber:"A",dwoNumber:null,
    msnNumber:"AGSH123456",clientName:"",sku:"ITEM",description:"",qty:1,isServiceOrAccessory:false};
  const r = {lpn:"old", status:"Placing",orderNumber:"A",trackingNumber:"AGSH000000",vendor:"",receivedDate:"",sku:"ITEM",description:""};
  const result = matchManifestItemsToInventory([m],[r,{...r,lpn:"match",trackingNumber:m.msnNumber,status:"Delivered"}]);
  assert.equal(result.items[0].lpn,"match");
});
