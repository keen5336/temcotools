import assert from "node:assert/strict";
import test from "node:test";
import { parseReceivingDetail, readReceivingLpns } from "./wms-receiving";

const shipment = { PoShipmentImportUid: 11, BlNumberContainer: "BOL", Equipment: "EQ",
  Eta: "2026-12-21T00:00:00", Status: "In Transit", Carrier: "EXLA", LiveDrop: "Live      ",
  Expected: 2, Cancelled: 0, RcvdUnits: 1, Received: 0, Overages: 0 };
const first = { PoaiHdl_Uid: 23, LPN: "ONE", IsRecived: true, PoahOrderNumber: "ORDER",
  PoAllocationItemPartNumber: "SKU", PoaiHdlSerialNumber: "SER", CdlAddress: "private",
  PoPartsDescription: 'quoted "]" ] and punctuation', PocdsAppointmentDate: "2026-12-19T00:00:00" };
const second = { ...first, PoaiHdl_Uid: 24, LPN: "TWO", IsRecived: false, PocdsAppointmentDate: null };
const grid = (items: unknown[]) => '"localData": ' + JSON.stringify(items) + ',';
const page = (items: unknown[]) => [
  '<input type="hidden" id="shipmentImportUidHidden" value="11" />',
  grid([{ DeliveryDate: "12/19/2026", Units: 2 }]), grid(items), grid([{ Text: "All" }]),
].join("\r\n");

test("preserves LiveDrop, raw ETA, receipt count and two LPNs with the same order, SKU and serial", async () => {
  const result = await readReceivingLpns(async (name, input) => {
    assert.equal(name, "get_receiving_detail_lpn");
    assert.equal(input.liveDrop, "Live      ");
    assert.equal(input.eta, shipment.Eta);
    assert.equal(input.received, 1);
    assert.equal(input.shipmentStatus, "In Transit");
    return { ok: true, status: 200, body: page([first, second]) };
  }, shipment);
  assert.equal(result.countsMatch, true);
  assert.deepEqual(result.units.map(r => [r.lpn, r.received, r.appointmentDate]), [["ONE",true,"2026-12-19"],["TWO",false,null]]);
  assert.ok(!JSON.stringify(result).includes("private"));
});

test("rejects wrong shipment, login pages, ambiguous grids and duplicate LPNs", () => {
  assert.throws(() => parseReceivingDetail(page([first]), 10));
  assert.throws(() => parseReceivingDetail("<html>login</html>", 11));
  assert.throws(() => parseReceivingDetail(page([first]) + "\n" + grid([second]), 11));
  assert.throws(() => parseReceivingDetail(page([first, { ...second, LPN: "one" }]), 11));
  assert.throws(() => parseReceivingDetail(page([{ ...first, IsRecived: "false" }]), 11));
});

test("flags incomplete detail without manufacturing receipts", async () => {
  const result = await readReceivingLpns(async () => ({ok: true, status: 200, body: page([second])}), shipment);
  assert.equal(result.countsMatch, false);
  assert.equal(result.unitCountMatches, false);
  assert.equal(result.units[0].received, false);
});

test("receipt changes between the list and detail reads preserve the full LPN set", async () => {
  const result = await readReceivingLpns(async () => ({
    ok: true, status: 200, body: page([first, { ...second, IsRecived: true,
      PoUnloadDetailScanDate: "2026-12-17T00:00:00", PoUnloadDetailScanTime: "12:57:16.0800000" }]),
  }), shipment);
  assert.equal(result.unitCountMatches, true);
  assert.equal(result.countsMatch, false);
  assert.equal(result.reportedReceived, 1);
  assert.equal(result.received, 2);
  assert.equal(result.receiptDelta, 1);
  assert.equal(result.units[1].scanDate, "2026-12-17");
  assert.equal(result.units[1].scanTime, "12:57:16.0800000");
});

import * as XLSX from "xlsx";
import { fetchReceiving, pullInventory } from "./wms-receiving";
import { copyInventory } from "./api-relay/copy-inventory";
import { buildRelayRequest } from "./api-relay/config";
import { inventoryRead } from "../scripts/api-relay/protocol.mjs";

const counts = { RefreshHere: "Shipments", Late: 0, Today: 0, Arrived: 0,
  Unloading: 1, Tomorrow: 0, AfterTomorrow: 0, NoDate: 0 };
const json = (Data: unknown[]) => ({ ok: true, status: 200, body: JSON.stringify({ Success: true, Data }) });
const read = async (name: string, args: Record<string, string | number>) => {
  assert.ok(inventoryRead(buildRelayRequest(copyInventory.operations, name, args)));
  if (name === "get_receiving_totals") return json([counts]);
  if (name === "get_receiving_details") return json(["Arrived", "Unloading"].includes(String(args.status))
    ? [{ ...shipment, Status: args.status, Shipper: "Vendor" }] : []);
  assert.equal(args.shipmentStatus, "Unloading");
  return { ok: true, status: 200, body: page([first, second]) };
};

test("receiving progresses during the workbook, visits every bucket and deduplicates moving trucks", async () => {
  const groups: string[] = [];
  let finish!: () => void;
  const report = new Promise<void>(resolve => { finish = resolve; });
  const result = await pullInventory(() => report, async (name, args) => {
    if (name === "get_receiving_details") groups.push(String(args.status));
    if (name === "get_receiving_detail_lpn") finish();
    return read(name, args);
  });
  assert.deepEqual(groups.sort(), Object.keys(counts).filter(k => k !== "RefreshHere").sort());
  assert.equal(result.receiving.shipments, 1);
  assert.equal(result.receiving.items.length, 2);
  assert.throws(() => buildRelayRequest(copyInventory.operations, "load_check_out"));
  assert.equal(inventoryRead(buildRelayRequest(copyInventory.operations, "custom_report_lpn", { reportUid: 90 })), "report");
});

test("failed, truncated and missing ASN reads cannot publish a partial snapshot", async () => {
  await assert.rejects(fetchReceiving(async () => ({ ok: true, status: 200, body: "<html>" })), /list failed/);
  await assert.rejects(fetchReceiving(async name => json(name === "get_receiving_totals" ? [counts] : [])), /incomplete/);
  await assert.rejects(fetchReceiving(async (name, args) => name === "get_receiving_detail_lpn"
    ? { ok: true, status: 200, body: page([first]) } : read(name, args)), /Incomplete LPN/);
});

const database = process.env.FINALS_TEST_DATABASE_URL;
test("combined PostgreSQL sync retains report status, serials and supplements through unloading and closure", { skip: !database }, async () => {
  const target = new URL(database!);
  assert.deepEqual([target.hostname, target.port, target.pathname], ["127.0.0.1", "55476", "/finals_qa"]);
  process.env.DATABASE_URL = database;
  const { prisma } = await import("./db");
  const { syncWmsInventoryFromWorkbook, queryWmsInventory } = await import("./wms-inventory");
  const receiving = await fetchReceiving(read);
  const { warehouseCalendarDay } = await import("./pick-waves-manifest-core");
  const day = warehouseCalendarDay();
  for (const item of receiving.items) item.eta = day;
  const audits: string[] = [];
  const workbook = (...labels: string[]) => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(labels.map(LPN =>
      ({ LPN, Status: "Placing", "Order Number": "ORDER", SKU: "SKU", Vendor: "Report" }))), "Report");
    return XLSX.write(book, { type: "buffer", bookType: "xlsx" });
  };
  const source = { source: "wms_relay" as const, filename: "asn-fixture.xlsx", buffer: workbook("ONE", "OTHER") };
  try {
    const a = await syncWmsInventoryFromWorkbook({ ...source, receiving });
    assert.equal(a.uniqueLpns, 3);
    assert.equal(a.asnSummary?.overlapping, 1);
    const { dailyReceiving, savedReceiving } = await import("./daily-receiving");

    assert.deepEqual(await savedReceiving(prisma, day), await dailyReceiving(prisma, day));
    const start = async (inventoryId: string) => {
      const run = await prisma.propertyAudit.create({
        data: { mode: "walk", startedBy: "fixture", sources: { inventoryId }, finishedAt: new Date() },
      });
      audits.push(run.id);
    };
    await start(a.id);
    const inbound = await dailyReceiving(prisma, day);
    assert.ok(inbound.breakdown?.auditAt);
    assert.deepEqual([inbound.expected, inbound.received, inbound.shipments.length], [1, 0, 1]);
    const board = await queryWmsInventory({ search: "ser", asnFilter: "open" });
    assert.equal(board.total, 2);
    assert.ok(!JSON.stringify(board).includes('"daily":'));
    assert.ok(!JSON.stringify(board).includes('"inbound":'));
    const one = board.items.find(r => r.lpn === "ONE")!;
    assert.deepEqual([one.status, one.vendor, one.asnOnly, one.asn?.serialNumber], ["Placing", "Report", false, "SER"]);
    assert.equal((await queryWmsInventory({ asnFilter: "pending" })).items[0].lpn, "TWO");
    const { reviewReverseLabels } = await import("./reverse-label");
    const blocked = await reviewReverseLabels({ userId: "fixture", connectionId: "test" }, ["TWO"],
      async () => { throw Error("Unexpected WMS call for inbound inventory"); });
    assert.equal(blocked[0].state, "blocked");
    assert.equal(blocked[0].message, "Awaiting LPN report");
    const { makePlan } = await import("./dmp-plan");
    const plan = await makePlan("2026-12-19", "morning", 10);
    assert.ok(plan.seeds.some(s => s.order === "ORDER" && s.reason === "Open ASN"));
    const b = await syncWmsInventoryFromWorkbook({ ...source, receiving });
    assert.equal(b.unchangedCount, 3);
    assert.equal((await queryWmsInventory({ asnFilter: "received" })).items[0].updatedAt, one.updatedAt);
    await syncWmsInventoryFromWorkbook({ ...source, source: "xlsx_upload" });
    assert.equal((await queryWmsInventory({ asnFilter: "open" })).total, 2);
    await syncWmsInventoryFromWorkbook({ ...source, receiving: { shipments: 0, items: [], moving: 0 } });
    assert.equal((await queryWmsInventory({ search: "ser" })).total, 1);
    assert.equal((await queryWmsInventory({ asnFilter: "history" })).total, 2);
    const latest = await prisma.wmsInventorySync.findFirstOrThrow({ orderBy: { createdAt: "desc" } });
    await start(latest.id);
    const closed = await dailyReceiving(prisma, day);
    assert.equal(closed.breakdown?.auditAt, inbound.breakdown?.auditAt);
    assert.deepEqual(await savedReceiving(prisma, day), closed);
    assert.equal(closed.shipments[0].open, false);
    assert.deepEqual([closed.expected, closed.received], [1, 0]);
    const supplement = { source: "order_inquiry", sku: "SKU", orderNumber: "ORDER" };
    await prisma.wmsInventoryItem.update({ where: { lpn: "TWO" }, data: { supplement } });
    await syncWmsInventoryFromWorkbook({ ...source, buffer: workbook("ONE", "TWO") });
    const two = (await queryWmsInventory({ search: "TWO" })).items[0];
    assert.deepEqual([two.asnOnly, two.supplement?.pending, two.asn?.serialNumber], [false, false, "SER"]);
    const { withScanAliases } = await import("./scan-targets");
    const { findScanChoices } = await import("./scan-match");
    const serialReport = (serial: string, order = "ORDER") => {
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet([
        { LPN: "ONE", Status: "Delivered", "Order Number": order, SKU: "SKU", "Serial Number": serial },
        { LPN: "TWO", Status: "Placing", "Order Number": "ORDER", SKU: "SKU", "Serial Number": "TD2557" },
      ]), "Report");
      return syncWmsInventoryFromWorkbook({ ...source, buffer: XLSX.write(book, { type: "buffer", bookType: "xlsx" }) });
    };
    await serialReport("TD-255705");
    const lookup = (search: string) => queryWmsInventory({ search, hideDelivered: false });
    const found = await lookup("td 255705G");
    assert.deepEqual(found.items.map(r => [r.lpn, r.serialNumber, r.ignoredSerialSuffix, r.asn?.serialNumber]),
      [["ONE", "TD-255705", "G", "SER"]]);
    assert.equal((await queryWmsInventory({ search: "TD255705G" })).total, 0);
    assert.equal((await serialReport("")).unchangedCount, 2);
    const target = { id: "1", value: "ONE", kind: "LPN" as const, sku: "SKU", order: "ORDER" };
    const aliases = await withScanAliases([target, { ...target, id: "2", sku: "OTHER" }], null);
    for (const code of ["TD255705G", "SER"]) {
      assert.deepEqual(findScanChoices(aliases, [code]).map(r => r.id), ["1"]);
    }
    assert.equal((await serialReport("TD2557")).updatedCount, 1);
    assert.equal((await lookup("TD2557X")).total, 2);
    await serialReport("", "DIFFERENT");
    assert.equal((await lookup("TD2557X")).total, 1);
    await assert.rejects(syncWmsInventoryFromWorkbook({ ...source, receiving, reportStartedAt: new Date(0) }), /Another/);
    assert.equal((await queryWmsInventory({ asnFilter: "open" })).total, 0);

    // The ASN is gone. A dated LPN report can still close the original plan.
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(["TWO", "OTHER"].map(LPN =>
      ({ LPN, Status: "Placing", "Order Number": "ORDER", SKU: "SKU", "Received Date": day }))), "Report");
    await syncWmsInventoryFromWorkbook({
      ...source, buffer: XLSX.write(book, { type: "buffer", bookType: "xlsx" }),
      receiving: { shipments: 0, items: [], moving: 0 },
    });
    const done = await dailyReceiving(prisma, day);
    assert.deepEqual([done.expected, done.received, done.breakdown?.additional, done.breakdown?.total], [1, 1, 1, 2]);
    assert.deepEqual(await savedReceiving(prisma, day), done);
  } finally {
    await prisma.propertyAudit.deleteMany({ where: { id: { in: audits } } });
    await prisma.wmsInventorySync.deleteMany({ where: { filename: source.filename } });
    await prisma.wmsInventoryItem.deleteMany({ where: { lpn: { in: ["ONE", "TWO", "OTHER"] } } });
    await prisma.$disconnect();
  }
});
