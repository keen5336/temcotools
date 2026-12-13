import assert from "node:assert/strict";
import test from "node:test";
import { warehouseCalendarDay } from "../lib/pick-waves-manifest-core";

const database = process.env.PICK_WAVE_TEST_DATABASE_URL;
test("wave review accepts a reloaded revision, checks the reviewed sources, and blocks reuse", { skip: !database }, async () => {
  const target = new URL(database!);
  assert.equal(target.hostname, "127.0.0.1");
  assert.equal(target.port, "55474");
  assert.equal(target.pathname, "/pick_wave_qa");
  process.env.DATABASE_URL = database;
  const { prisma } = await import("../lib/db");
  const { createPickWaveFromManifest, getPickWaveManifestReadiness } = await import("../lib/pick-waves-manifest");
  const dispatchDate = warehouseCalendarDay(new Date(Date.now() + 86400000));
  const userId = "wave-workflow-test";
  const previous = new Date(Date.now() - 2 * 86400000);
  try {
    await prisma.user.create({ data: { id: userId, username: userId, displayName: "Fixture", pinHash: "synthetic-unused" } });
    const snapshot = await prisma.routeManifestSnapshot.create({ data: {
      manifestDate: dispatchDate, revision: 1, createdAt: previous, createdByUserId: userId, contentHash: "fixture",
      routeCount: 1, stopCount: 1, itemCount: 1, physicalCount: 1, serviceCount: 0, routesJson: [],
      items: { create: { rowIndex: 1, routeCode: "SH01", stopNumber: 1, stopType: "Delivery", serviceType: "Delivery",
        customerOrderNumber: userId, clientName: "Fixture", address: "", sku: "SKU1", description: "Test", qty: 1, itemKey: "one" } },
    } });
    await prisma.wmsInventoryItem.create({ data: { lpn: userId, orderNumber: userId, sku: "SKU1", status: "Received",
      trackingNumber: "", vendor: "", receivedDate: "", description: "Test" } });
    const sync = await prisma.wmsInventorySync.create({ data: { source: "fixture", filename: "test.xlsx", syncedByUserId: userId,
      totalRows: 1, uniqueLpns: 1, insertedCount: 1, updatedCount: 0, unchangedCount: 0, duplicateCount: 0, skippedBlankCount: 0, durationMs: 1 } });
    assert.equal((await getPickWaveManifestReadiness(dispatchDate)).canCreate, false);
    await prisma.routeManifestSnapshot.update({ where: { id: snapshot.id }, data: { lastLoadedAt: new Date() } });
    const ready = await getPickWaveManifestReadiness(dispatchDate);
    assert.equal(ready.canCreate, true);
    assert.equal(ready.manifest?.createdAt, previous.toISOString());
    const input = { name: "Test", userId, dispatchDate, inventorySyncId: sync.id, manifestSnapshotId: snapshot.id };
    await assert.rejects(createPickWaveFromManifest({ ...input, inventorySyncId: "old" }), /changed/);
    await assert.rejects(createPickWaveFromManifest({ ...input, manifestSnapshotId: "old" }), /changed/);
    const result = await createPickWaveFromManifest(input);
    assert.equal(result.matching.matchedLpnCount, 1);
    assert.deepEqual(result.routesWithoutLanes, ["SH01"]);
    const again = await getPickWaveManifestReadiness(dispatchDate);
    assert.equal(again.canCreate, false);
    assert.equal(again.existingWave?.id, result.pickWave.id);
    await assert.rejects(createPickWaveFromManifest(input), /already created/);
  } finally {
    await prisma.pickWave.deleteMany({ where: { createdByUserId: userId } });
    await prisma.routeManifestSnapshot.deleteMany({ where: { createdByUserId: userId } });
    await prisma.wmsInventorySync.deleteMany({ where: { syncedByUserId: userId } });
    await prisma.wmsInventoryItem.deleteMany({ where: { lpn: userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  }
});
