import assert from "node:assert/strict";
import test from "node:test";
import * as XLSX from "xlsx";
import { inventoryRecordsEqual, parseWmsInventoryRows, parseWmsInventoryWorkbook } from "./wms-inventory-core";

test("parseWmsInventoryRows extracts the tracked columns including Deliver to and trims padded statuses", () => {
  const parsed = parseWmsInventoryRows([
    {
      LPN: " dtr018371428 ",
      Quantity: 1,
      Status: "Placing   ",
      "Order Number": "WK47007903",
      TrackingNumber: "WK47007903-39972108",
      Vendor: "STH",
      "Received Date": 46365,
      SKU: "1010577588",
      Description: "Sope Creek Oak Flooring",
      "Deliver to:": "Jane Doe",
      Address: "Ignored Address",
    },
    {
      LPN: "",
      Status: "Placing",
      "Order Number": "BLANK",
    },
  ]);

  assert.equal(parsed.totalRows, 2);
  assert.equal(parsed.skippedBlankCount, 1);
  assert.equal(parsed.duplicateCount, 0);
  assert.equal(parsed.items.length, 1);
  assert.deepEqual(parsed.items[0], {
    lpn: "DTR018371428",
    serialNumber: "",
    status: "Placing",
    orderNumber: "WK47007903",
    trackingNumber: "WK47007903-39972108",
    vendor: "STH",
    receivedDate: "2026-12-09",
    sku: "1010577588",
    description: "Sope Creek Oak Flooring",
    customerName: "Jane Doe",
  });
});

test("parseWmsInventoryRows merges duplicate LPN rows preferring populated receivedDate", () => {
  const parsed = parseWmsInventoryRows([
    {
      LPN: "DNL001638706",
      Status: "Receiving ",
      "Order Number": "WN33386736",
      TrackingNumber: "WN33386736-25662517",
      Vendor: "STH",
      "Received Date": 45918,
      SKU: "1005807490",
      Description: "Courtland Cabinet",
    },
    {
      LPN: "DNL001638706",
      Status: "Receiving ",
      "Order Number": "WN33386736",
      TrackingNumber: "WN33386736-25662517",
      Vendor: "STH",
      "Received Date": "",
      SKU: "1005807490",
      Description: "Courtland Cabinet",
    },
  ]);

  assert.equal(parsed.duplicateCount, 1);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].receivedDate, "2025-09-18");
});

test("parseWmsInventoryWorkbook reads an XLSX buffer and detects field equality", () => {
  const ws = XLSX.utils.json_to_sheet([
    {
      LPN: "00-000L-00006G5V2",
      Status: "Pick Wait ",
      "Order Number": "H2829-205373",
      TrackingNumber: "TRK-1",
      Vendor: "MTG",
      "Received Date": "12/09/2026",
      SKU: "WFP2715RU",
      Description: "Laundry Pedestal",
    },
  ]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Shakopee LPN report");
  const buffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;

  const parsed = parseWmsInventoryWorkbook(buffer);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].status, "Pick Wait");
  assert.equal(parsed.items[0].receivedDate, "2026-12-09");
  assert.equal(inventoryRecordsEqual(parsed.items[0], { ...parsed.items[0] }), true);
  assert.equal(inventoryRecordsEqual(parsed.items[0], { ...parsed.items[0], status: "Loading" }), false);
});

test("report serials retain leading zeros and survive blank duplicate rows", () => {
  const ws = XLSX.utils.json_to_sheet([
    { LPN: "ONE", Status: "Placing", "Serial Number": 1234 },
    { LPN: "ONE", Status: "Placing", "Serial Number": "" },
    { LPN: "TWO", Status: "Placing", "Serial Number": " TD255705 " },
  ]);
  ws.C2.z = "00000000";
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Report");
  const { items } = parseWmsInventoryWorkbook(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
  assert.deepEqual(items.map(r => r.serialNumber), ["00001234", "TD255705"]);
  assert.equal(inventoryRecordsEqual(items[1], { ...items[1], serialNumber: "TD255705G" }), false);
});

test("WMS missing-serial placeholders do not become searchable serials", () => {
  const rows = ["NOSERIAL", "NO SERIAL", "NON-SERIAL", "NA", "N/A", "NOSERIAL0123"].map((serial, i) =>
    ({ LPN: "TEST" + i, Status: "Placing", "S/N": serial }));
  assert.deepEqual(parseWmsInventoryRows(rows).items.map(r => r.serialNumber), ["", "", "", "", "", "NOSERIAL0123"]);
});
