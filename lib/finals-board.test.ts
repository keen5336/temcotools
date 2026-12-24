import { completeFinalsSyncs } from "./finals-test-fixture";
import assert from "node:assert/strict";
import test from "node:test";
import { finalsBoardRoutes } from "./finals-board";
import { buildFinalsItemsFromManifest, type FinalsManifestSourceItem } from "./finals-core";
import type { WmsInventoryRecord } from "./wms-inventory-core";

const line: FinalsManifestSourceItem = {
  routeCode: "SH02", driverName: "Alex", stopNumber: 1, customerOrderNumber: "Order-1", dwoNumber: null,
  clientName: "Fixture", sku: "12345", description: "MODEL-1 Refrigerator", qty: 1, isServiceOrAccessory: false,
};
const inv: WmsInventoryRecord = {
  orderNumber: "ORDER-1", sku: "model-1", lpn: "LPN-A", status: "Staged", description: "Fridge",
  trackingNumber: "", vendor: "", receivedDate: "",
};
const item = {
  ...line, sku: inv.sku, id: "A", lpn: inv.lpn, lane: "STG-9-A", inventoryStatus: "Received",
  finalizedAt: "2026-12-13T18:12:15Z", finalizedMethod: "manual_ui" as const, removedInAmendment: null,
};

test("an exact order/SKU match wins over a model in an earlier line, with no LPN reuse", () => {
  const built = buildFinalsItemsFromManifest({
    manifestItems: [line, { ...line, stopNumber: 2, sku: "MODEL-1" }],
    inventoryRows: [inv, { ...inv, lpn: "X", orderNumber: "DIFFERENT" }, { ...inv, lpn: "  " }],
    laneByRoute: new Map(),
  });
  assert.deepEqual(built.items.map(row => [row.stopNumber, row.lpn]), [[2, "LPN-A"]]);
  assert.equal(built.skippedNoLpnCount, 1);
});

test("board shows latest status separately, flags unmatched lines and excludes service and removed items", () => {
  const missing = { ...line, stopNumber: 2, sku: "OTHER", description: "Other" };
  const routes = finalsBoardRoutes([line, missing, { ...missing, routeCode: "SH04" }, { ...line, routeCode: "SH05", isServiceOrAccessory: true }],
    [item, { ...item, id: "removed", removedInAmendment: 1, lpn: "old" }],
    [inv, { ...inv, sku: "OTHER", lpn: "NEW" }]);
  assert.equal(routes.length, 2);
  const [route, empty] = routes;
  assert.deepEqual([route.stops, route.total, route.manual, route.done, route.missing, route.state], [2, 2, 1, 1, 1, "Review"]);
  assert.equal(route.lines[0].item?.inventoryStatus, "Received");
  assert.equal(route.lines[0].status, "Staged");
  assert.equal(route.lines[0].manifestSku, line.sku);
  assert.deepEqual(route.lines[1].newMatches, [{ lpn: "NEW", status: "Staged" }]);
  assert.deepEqual([empty.total, empty.percent, empty.state, empty.lines[0].newMatches.length], [1, 0, "Review", 0]);
});

test("a changed order, SKU or LPN never overwrites the locked Final with another item's status", () => {
  for (const mismatch of [{ orderNumber: "different" }, { sku: "different" }, { lpn: "different" }]) {
    const [route] = finalsBoardRoutes([line], [item], [{ ...inv, ...mismatch }]);
    assert.equal(route.lines[0].status, null);
    assert.equal(route.lines[0].item?.lpn, inv.lpn);
    assert.equal(route.state, "Review");
  }
});

test("route progress counts LPNs separately from stops and tracks multiple lanes", () => {
  const second = { ...item, lane: "STG-9-B", id: "B", lpn: "LPN-B", finalizedAt: null, finalizedMethod: null };
  const [route] = finalsBoardRoutes([{ ...line, qty: 2 }], [item, second], [inv, { ...inv, lpn: second.lpn }]);
  assert.deepEqual([route.stops, route.total, route.remaining, route.percent, route.state], [1, 2, 1, 50, "In progress"]);
  assert.deepEqual(route.statuses, [["Staged", 2]]);
  assert.deepEqual(route.lanes, ["STG-9-A", "STG-9-B"]);
  assert.equal(finalsBoardRoutes([line], [item], [inv])[0].state, "Complete");
});

const database = process.env.FINALS_TEST_DATABASE_URL;
test("PostgreSQL Final preview, scan, inventory refresh, amendment and archive retain locked data", { skip: !database }, async () => {
  const target = new URL(database!);
  assert.equal(target.hostname, "127.0.0.1");
  assert.equal(target.port, "55476");
  assert.equal(target.pathname, "/finals_qa");
  process.env.DATABASE_URL = database;
  const { prisma } = await import("./db");
  const { createFinalsReport, previewFinalsReport, scanFinalsReport, amendFinalsReport, updateFinalsReport } = await import("./finals");
  const { getFinalsBoard } = await import("./finals-board-data");
  const dispatchDate = "2026-12-14", userId = "fixture-final";
  try {
    await prisma.user.create({ data: { id: userId, username: userId, displayName: "Fixture", pinHash: "synthetic-unused" } });
    const first = { ...line, msnNumber: "AG12345", stopType: "Delivery", serviceType: "Delivery", address: "", itemKey: "one", rowIndex: 1 };
    const snapshot = { manifestDate: dispatchDate, revision: 1, createdByUserId: userId, contentHash: "fixture",
      routeCount: 1, stopCount: 1, itemCount: 1, physicalCount: 1, serviceCount: 0, routesJson: [{ routeCode: "SH02", driverName: "Alex", totalDistance: "45" }] };
    const sync = { source: "fixture", filename: "test.xlsx", syncedByUserId: userId, totalRows: 1, uniqueLpns: 1,
      insertedCount: 1, updatedCount: 0, unchangedCount: 0, duplicateCount: 0, skippedBlankCount: 0, durationMs: 1 };
    assert.equal((await previewFinalsReport(dispatchDate)).manifest, null);
    await prisma.routeManifestSnapshot.create({ data: { ...snapshot, items: { create: first } } });
    assert.equal((await previewFinalsReport(dispatchDate)).inventory, null);
    await prisma.wmsInventorySync.create({ data: sync });
    await prisma.wmsInventoryItem.create({ data: inv });
    const firstReview = await previewFinalsReport(dispatchDate);
    assert.equal(firstReview.counts?.lpns, 1);
    await prisma.wmsInventorySync.create({ data: sync });
    await assert.rejects(createFinalsReport({ dispatchDate, userId, reviewId: firstReview.reviewId }), /changed/);
    assert.equal(firstReview.readiness.ready, false);
    await assert.rejects(createFinalsReport({ dispatchDate, userId }), /Refresh/);
    const { sth } = await completeFinalsSyncs(prisma, userId, dispatchDate);
    const initial = await previewFinalsReport(dispatchDate);
    assert.equal(initial.readiness.ready, true);
    await prisma.sthSync.update({ where: { id: sth.id }, data: { mode: "mars" } });
    await assert.rejects(createFinalsReport({ dispatchDate, userId }), /STH/);
    await prisma.sthSync.update({ where: { id: sth.id }, data: { mode: "morning", revision: 1 } });
    await assert.rejects(createFinalsReport({ dispatchDate, userId, reviewId: initial.reviewId }), /changed/);
    const { reviewId } = await previewFinalsReport(dispatchDate);
    const { report } = await createFinalsReport({ dispatchDate, userId, reviewId });
    const id = report.id;
    assert.equal((await previewFinalsReport(dispatchDate)).existing?.id, id);
    assert.equal((await getFinalsBoard(id))?.routes[0].remaining, 1);
    const { withScanAliases } = await import("./scan-targets");
    const { findScanChoices } = await import("./scan-match");
    await prisma.wmsInventoryItem.update({ where: { lpn: inv.lpn }, data: {
      asnLastSeenAt: new Date(), asn: { orderNumber: inv.orderNumber, sku: inv.sku, serialNumber: "S12345" },
    } });
    const unit = report.items[0];
    const targets = await withScanAliases([{ id: unit.id, kind: "LPN", value: inv.lpn,
      order: unit.customerOrderNumber, sku: unit.sku }], report.manifestSnapshotId);
    for (const input of ["AG12345", "S12345"]) assert.equal(findScanChoices(targets, [input])[0]?.id, unit.id);
    const camera = { id, userId, lane: unit.lane, scannedValue: inv.lpn, source: "camera" as const, itemId: unit.id };
    await assert.rejects(scanFinalsReport({ ...camera, itemId: "removed" }), /changed/);
    await assert.rejects(scanFinalsReport({ ...camera, scannedValue: inv.orderNumber }), /changed/);
    await scanFinalsReport(camera);
    await prisma.wmsInventoryItem.update({ where: { lpn: inv.lpn }, data: { status: "Loaded" } });
    await prisma.wmsInventorySync.create({ data: sync });
    const scanned = (await getFinalsBoard(id))!.routes[0];
    assert.equal(scanned.state, "Complete");
    assert.equal(scanned.lines[0].item?.finalizedMethod, "camera");
    assert.equal(scanned.lines[0].status, "Loaded");
    assert.equal(scanned.lines[0].item?.inventoryStatus, "Staged");
    assert.equal((await amendFinalsReport({ id, userId })).changed, false);
    await prisma.routeManifestSnapshot.create({ data: { ...snapshot, revision: 2, items: { create: { ...first, stopNumber: 3 } } } });
    assert.equal((await getFinalsBoard(id))?.routes[0].lines[0].stop, 1);
    await amendFinalsReport({ id, userId });
    const amended = (await getFinalsBoard(id))!;
    assert.equal(amended.revision, 2);
    assert.equal(amended.routes[0].lines[0].stop, 3);
    assert.equal(amended.routes[0].lines[0].item?.inventoryStatus, "Staged");
    assert.equal(amended.routes[0].done, 1);
    await updateFinalsReport({ id, archived: true });
    assert.equal((await getFinalsBoard(id))?.archived, true);
  } finally {
    await prisma.dmpSync.deleteMany({ where: { userId } });
    await prisma.sthSync.deleteMany({ where: { userId } });
    await prisma.finalsReport.deleteMany({ where: { createdByUserId: userId } });
    await prisma.routeManifestSnapshot.deleteMany({ where: { createdByUserId: userId } });
    await prisma.wmsInventorySync.deleteMany({ where: { syncedByUserId: userId } });
    await prisma.wmsInventoryItem.deleteMany({ where: { lpn: inv.lpn } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  }
});

test("one pallet for 50 STH units requires one quantity review in addition to the scan", async () => {
  const { manifestChecks } = await import("./finals-checklist");
  const { computePercent, summarizeFinalsItems } = await import("./finals-core");
  const pallet = { ...item, vendor: "STH", lpn: "DTR123456" };
  const manifest = [{ ...line, id: "bulk", qty: 50 }];
  const checks = manifestChecks({ manifestSnapshot: { items: manifest }, items: [pallet], scans: [], generationSources: null });
  assert.equal(checks.length, 1);
  assert.equal(checks[0].manifestCheck?.pallet, true);
  assert.equal(checks[0].manifestCheck?.matched, 1);
  const [route] = finalsBoardRoutes(manifest, [pallet], [], checks);
  assert.deepEqual([route.total, route.done, route.percent], [2, 1, 50]);
  assert.equal(summarizeFinalsItems(checks).remainingCount, 1);
  assert.equal(computePercent(299, 300), 99);
});
