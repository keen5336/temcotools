import { completeFinalsSyncs } from "./finals-test-fixture";
import assert from "node:assert/strict";
import test from "node:test";
import * as XLSX from "xlsx";
import { lookupOrderLabels } from "./wms-order-inquiry";

const order = "FIXTURE-WK1", sku = "APPL-21";
const dispatch = { OrderNumber: null, CDN: "TEST-CDN", Pocds_Uid: 3123, Location: "0SH", IsDealer: false };
const detail = { ...dispatch, OrderNumber: order, SKU: sku, LPN: "00-000G-TEST", Status: "OnHandDC", ReceiveDate: null,
  IsOpen: true, DispatchAction: "Deliver", PartDescription: "Washer", TrackingNumber: "TRACK", PoaiHdl_Uid: 0 };
const reply = async (Data: unknown) => ({ ok: true, status: 200, body: JSON.stringify({ Success: true, Data }) });

test("Order Inquiry accepts an unreceived exact label only on the selected Shakopee order", async () => {
  const calls: string[] = [];
  const found = await lookupOrderLabels((op, params) => {
    calls.push(op);
    assert.equal(params.searchByValue, order);
    if (op === "order_inquiry_get_orders") {
      assert.equal(params.showClosedCdns, "true");
      return reply({ Orders: [dispatch] });
    }
    assert.equal(params.pocdsUid, "3123");
    assert.equal(params.customerDispatchNumber, dispatch.CDN);
    return reply([detail, ...[{ LPN: detail.LPN.toLowerCase() }, { LPN: "" }, { OrderNumber: "OTHER" }, { CDN: "OTHER" },
      { Location: "02H" }, { SKU: "DIFFERENT" }, { Pocds_Uid: 4 }]
      .map((change, index) => ({ ...detail, LPN: "UNEXPECTED-" + index, ...change }))]);
  }, order, sku);
  assert.deepEqual(calls, ["order_inquiry_get_orders", "order_inquiry_get_order_details"]);
  assert.deepEqual(found.map(r => [r.lpn, r.sku, r.receivedDate]), [[detail.LPN, sku, ""]]);
});

test("the manifest controls inclusion even when WMS shows closed, cancelled, held or delivered", async () => {
  const rows = [
    { IsOpen: false, OrderLineStatus: "Cancelled", Status: "Delivering" },
    { Status: "Delivered", HoldLine: true }, { Status: "Returning", HoldOrder: true },
  ].map((change, index) => ({ ...detail, LPN: "MATCH-" + index, ...change }));
  const labels = await lookupOrderLabels(op => op.endsWith("_orders") ? reply({ Orders: [dispatch] }) : reply(rows), order, sku);
  assert.deepEqual(labels.map(l => l.lpn), rows.map(r => r.LPN));
  const { buildFinalsItemsFromManifest } = await import("./finals-core");
  const { finalsBoardRoutes } = await import("./finals-board");
  const manifestItems = [{ routeCode: "SH01", driverName: null, stopNumber: 1, customerOrderNumber: order,
    dwoNumber: null, clientName: "Fixture", sku, description: "Washer", qty: 3, isServiceOrAccessory: false }];
  const built = buildFinalsItemsFromManifest({ manifestItems, inventoryRows: labels, laneByRoute: new Map() });
  assert.equal(built.items.length, 3);
  assert.equal(finalsBoardRoutes(manifestItems, [], labels)[0].lines[0].newMatches.length, 3);
});

test("empty, ambiguous or failed searches do not fan out to WMS", async () => {
  assert.deepEqual(await lookupOrderLabels(() => reply({ Orders: [] }), order, sku), []);
  await assert.rejects(lookupOrderLabels(() => reply({ Orders: [dispatch, { ...dispatch, Pocds_Uid: 3 }] }), order, sku), /Multiple dispatches/);
  await assert.rejects(lookupOrderLabels(async () => ({ ok: true, body: "<html>" }), order, sku), /Order Inquiry failed/);
  await assert.rejects(lookupOrderLabels(async () => ({ ok: true, body: '{"Success":false}' }), order, sku), /Order Inquiry failed/);
});

const database = process.env.FINALS_TEST_DATABASE_URL;
test("recovery adds only reviewed labels to a locked Final and reconciles against a later full report", { skip: !database }, async () => {
  const target = new URL(database!);
  assert.deepEqual([target.hostname, target.port, target.pathname], ["127.0.0.1", "55476", "/finals_qa"]);
  process.env.DATABASE_URL = database;
  const { prisma } = await import("./db");
  const { saveManifestSnapshot } = await import("./manifests");
  const { createFinalsReport, scanFinalsReport, updateFinalsReport, getFinalsReportDetail } = await import("./finals");
  const { getFinalsBoard } = await import("./finals-board-data");
  const { reviewMissingLabels, approveMissingLabels } = await import("./finals-recovery");
  const { queryWmsInventory, syncWmsInventoryFromWorkbook } = await import("./wms-inventory");
  const userId = "fixture-recovery", dispatchDate = "2026-12-21";
  const original = { Order: order, SKU: "BASE", LPN: "FIXTURE-BASE", Status: "Staged" };
  const extra = { Order: order, SKU: sku, LPN: detail.LPN, Status: detail.Status, Description: detail.PartDescription, TrackingNumber: "TRACK" };
  const book = (rows: object[]) => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), "LPNs");
    return syncWmsInventoryFromWorkbook({ source: "xlsx_upload", filename: "fixture.xlsx", syncedByUserId: userId,
      buffer: XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) });
  };
  const manifest = { manifestDate: dispatchDate, routes: [{ routeCode: "SH01", stops: [{
    stopNumber: 1, stopType: "Delivery", customerOrderNumber: order, items: [
      { sku: original.SKU }, { sku, qty: 2, description: "Washer" }, { sku: "OTHER" },
    ],
  }] }] };
  const other = "00-000G-SECOND";
  try {
    await prisma.user.create({ data: { id: userId, username: userId, displayName: "Fixture", pinHash: "synthetic-unused" } });
    await saveManifestSnapshot(manifest, userId);
    const sync = await book([original]);
    await completeFinalsSyncs(prisma, userId, dispatchDate);
    const { report } = await createFinalsReport({ userId, dispatchDate });
    const id = report.id;
    const lane = report.items[0].lane;
    await scanFinalsReport({ id, userId, scannedValue: original.LPN });
    await saveManifestSnapshot({ ...manifest, routes: [{ ...manifest.routes[0], routeCode: "SH02" }] }, userId);
    const missing = (await getFinalsBoard(id))!.routes[0].lines.find(l => l.manifestSku === sku)!;
    assert.equal(missing.missingQty, 2);
    const lookup = () => reviewMissingLabels(id, missing.manifestItemId!, userId, (number, part) =>
      lookupOrderLabels(op => op.endsWith("_orders") ? reply({ Orders: [dispatch] }) :
        reply([{ ...detail, IsOpen: false, OrderLineStatus: "Cancelled" }, { ...detail, LPN: other }]), number, part));
    assert.equal((await reviewMissingLabels(id, missing.manifestItemId!, userId, async () => [])).reviewId, null);
    const review = await lookup();
    assert.equal(review.candidates.length, 2);
    assert.equal(await prisma.wmsInventoryItem.count({ where: { lpn: detail.LPN } }), 0);
    const input = { reviewId: review.reviewId!, lane, lpns: [detail.LPN] };
    await assert.rejects(approveMissingLabels(id, "different-user", input), /review/);
    await assert.rejects(approveMissingLabels(id, userId, { ...input, lpns: [detail.LPN, "TYPED"] }), /review/);
    await assert.rejects(approveMissingLabels(id, userId, { ...input, lane: "WRONG" }), /review/);
    const stale = await lookup();
    await approveMissingLabels(id, userId, input);
    await assert.rejects(approveMissingLabels(id, userId, input), /review/);
    await assert.rejects(approveMissingLabels(id, userId, { ...input, reviewId: stale.reviewId! }), /review/);
    const after = (await getFinalsReportDetail(id))!;
    assert.equal(after.manifestRevision, 1);
    assert.equal(after.amendmentCount, 1);
    assert.equal(after.completedAt, null);
    assert.equal(after.summary.scannedCount, 1);
    assert.equal(after.summary.remainingCount, 1);
    const route = (await getFinalsBoard(id))!.routes[0];
    assert.equal(route.lines.find(l => l.manifestItemId === missing.manifestItemId)?.missingQty, 1);
    assert.equal(route.lines.find(l => l.item?.lpn === detail.LPN)?.reportPending, true);
    const pending = () => queryWmsInventory({ search: order, pendingOnly: true });
    assert.equal((await pending()).latestSync?.id, sync.id);
    assert.equal((await scanFinalsReport({ id, userId, lane, scannedValue: detail.LPN })).outcome, "matched");
    await book([original]);
    assert.equal((await pending()).total, 1);
    const second = await lookup();
    assert.deepEqual(second.candidates.map(c => c.lpn), [other]);
    await approveMissingLabels(id, userId, { ...input, reviewId: second.reviewId!, lpns: [other] });
    assert.equal((await getFinalsBoard(id))!.routes[0].missing, 1);
    assert.equal((await scanFinalsReport({ id, userId, lane, scannedValue: other })).outcome, "matched");
    await book([original, extra, { ...extra, LPN: other, Status: "Received" }]);
    assert.equal((await pending()).total, 0);
    const reconciled = (await getFinalsBoard(id))!.routes[0].lines.find(l => l.item?.lpn === other)!;
    assert.deepEqual([reconciled.status, reconciled.item?.inventoryStatus, reconciled.reportPending], ["Received", "OnHandDC", false]);
    await book([original, { ...extra, Order: "DIFFERENT" }]);
    assert.equal((await queryWmsInventory({ search: detail.LPN })).items[0].supplement?.conflict, true);
    assert.equal((await getFinalsBoard(id))!.routes[0].lines.find(l => l.item?.lpn === detail.LPN)?.status, null);
    await updateFinalsReport({ id, archived: true });
    await assert.rejects(lookup(), /active Final/);
  } finally {
    await prisma.finalsLpnReview.deleteMany({ where: { userId } });
    await prisma.dmpSync.deleteMany({ where: { userId } });
    await prisma.sthSync.deleteMany({ where: { userId } });
    await prisma.finalsReport.deleteMany({ where: { createdByUserId: userId } });
    await prisma.routeManifestSnapshot.deleteMany({ where: { createdByUserId: userId } });
    await prisma.wmsInventorySync.deleteMany({ where: { syncedByUserId: userId } });
    await prisma.wmsInventoryItem.deleteMany({ where: { lpn: { in: [original.LPN, detail.LPN, other] } } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  }
});

test("bulk lookup shares WMS calls per order and applies reviewed lines as one atomic amendment", { skip: !database }, async () => {
  const target = new URL(database!);
  assert.deepEqual([target.hostname, target.port, target.pathname], ["127.0.0.1", "55476", "/finals_qa"]);
  process.env.DATABASE_URL = database;
  const { prisma } = await import("./db");
  const { saveManifestSnapshot } = await import("./manifests");
  const { createFinalsReport, getFinalsReportDetail, scanFinalsReport } = await import("./finals");
  const { getFinalsBoard } = await import("./finals-board-data");
  const { approveMissingLabels, reviewMissingOrder, recoveryRequest } = await import("./finals-recovery");
  const userId = "fixture-bulk", dispatchDate = "2026-12-23";
  const orderA = "BULK-WK1", orderB = "BULK-WK2";
  const label = (sku: string) => "BULK-LPN-" + sku;
  const recover = (id: string, line: string, calls: string[], amendments = 0) =>
    reviewMissingOrder(id, line, userId, (number, skus) => lookupOrderLabels((op, params) => {
      calls.push(op);
      assert.equal(params.searchByValue, number);
      if (op.endsWith("_orders")) return reply({ Orders: [dispatch] });
      return reply(["A", "B", "C", "UNRELATED"].map(SKU => ({
        ...detail, OrderNumber: number, SKU, LPN: label(SKU), IsOpen: false, OrderLineStatus: "Cancelled",
      })));
    }, number, skus), amendments);
  try {
    await prisma.user.create({ data: { id: userId, username: userId, displayName: "Bulk", pinHash: "synthetic-unused" } });
    await saveManifestSnapshot({ manifestDate: dispatchDate, routes: [orderA, orderB].map((customerOrderNumber, i) => ({
      routeCode: "SH0" + (i + 1), stops: [{ stopNumber: 1, customerOrderNumber, stopType: "Delivery",
        items: (i ? ["BASE2", "C"] : ["BASE1", "A", "B", "MISSING"]).map(sku => ({ sku })) }],
    })) }, userId);
    await prisma.wmsInventorySync.create({ data: { source: "fixture", filename: "bulk.xlsx", syncedByUserId: userId,
      totalRows: 2, uniqueLpns: 2, insertedCount: 2, updatedCount: 0, unchangedCount: 0, duplicateCount: 0, skippedBlankCount: 0, durationMs: 1 } });
    await prisma.wmsInventoryItem.createMany({ data: [orderA, orderB].map((orderNumber, i) => ({
      lpn: label("BASE" + (i + 1)), sku: "BASE" + (i + 1), orderNumber, description: "", vendor: "",
      trackingNumber: "", status: "Staged", receivedDate: "",
    })) });
    await completeFinalsSyncs(prisma, userId, dispatchDate);
    const { report } = await createFinalsReport({ userId, dispatchDate });
    const id = report.id;
    await scanFinalsReport({ id, userId, scannedValue: label("BASE1") });
    const lines = (await getFinalsBoard(id))!.routes.flatMap(r => r.lines.filter(l => !l.item));
    const calls: string[] = [];
    const a = await recover(id, lines.find(l => l.order === orderA)!.manifestItemId!, calls);
    assert.deepEqual(calls, ["order_inquiry_get_orders", "order_inquiry_get_order_details"]);
    assert.deepEqual(a.map(r => r.candidates.map(c => c.lpn)), [[label("A")], [label("B")], []]);
    const b = await recover(id, lines.find(l => l.order === orderB)!.manifestItemId!, calls);
    assert.equal(calls.length, 4);
    const selections = [...a, ...b].filter(r => r.reviewId).map(r => ({
      reviewId: r.reviewId!, lane: r.lanes[0], lpns: r.candidates.map(c => c.lpn),
    }));
    assert.equal(selections.length, 3);
    assert.ok(recoveryRequest.safeParse({ action: "approveBatch", selections }).success);
    await assert.rejects(approveMissingLabels(id, userId, [selections[0], selections[0]]), /review/);
    await assert.rejects(approveMissingLabels(id, userId, [selections[0], { ...selections[1], lpns: [label("A")] }]), /review/);
    assert.equal((await getFinalsReportDetail(id))!.amendmentCount, 0);
    assert.equal(await prisma.wmsInventoryItem.count({ where: { lpn: label("A") } }), 0);
    const saved = await approveMissingLabels(id, userId, selections);
    assert.equal(saved.added, 3);
    const after = (await getFinalsReportDetail(id))!;
    assert.equal(after.amendmentCount, 1);
    assert.equal(after.amendments[0].addedCount, 3);
    assert.equal(after.skippedNoLpnCount, 1);
    assert.equal(after.summary.scannedCount, 1);
    assert.equal(await prisma.wmsInventoryItem.count({ where: { reportPending: true, orderNumber: { in: [orderA, orderB] } } }), 3);
    await assert.rejects(approveMissingLabels(id, userId, selections), /review/);
    await assert.rejects(recover(id, lines.find(l => l.manifestSku === "MISSING")!.manifestItemId!, calls), /review/);
    assert.equal(calls.length, 4);
  } finally {
    await prisma.finalsLpnReview.deleteMany({ where: { userId } });
    await prisma.dmpSync.deleteMany({ where: { userId } });
    await prisma.sthSync.deleteMany({ where: { userId } });
    await prisma.finalsReport.deleteMany({ where: { createdByUserId: userId } });
    await prisma.routeManifestSnapshot.deleteMany({ where: { createdByUserId: userId } });
    await prisma.wmsInventorySync.deleteMany({ where: { syncedByUserId: userId } });
    await prisma.wmsInventoryItem.deleteMany({ where: { orderNumber: { in: [orderA, orderB] } } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  }
});
