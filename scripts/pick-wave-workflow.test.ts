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
  const { saveManifestSnapshot, listManifestDates, listSnapshotsForDate, getManifestSnapshot } = await import("../lib/manifests");
  const { createPickWaveFromManifest, getPickWaveManifestReadiness } = await import("../lib/pick-waves-manifest");
  const dispatchDate = warehouseCalendarDay(new Date(Date.now() + 86400000));
  const userId = "wave-workflow-test";
  const previous = new Date(Date.now() - 2 * 86400000);
  try {
    await prisma.user.create({ data: { id: userId, username: userId, displayName: "Fixture", pinHash: "synthetic-unused" } });
    const manifest = {
      manifestDate: dispatchDate,
      routes: [{ routeCode: "SH01", stops: [{
        stopNumber: 1, stopType: "Delivery", serviceType: "Delivery", customerOrderNumber: userId,
        clientName: "Fixture", items: [{ sku: "SKU1", description: "Test" }],
      }] }],
    };
    const { snapshot } = await saveManifestSnapshot(manifest, userId);
    assert.equal(snapshot.loadedAt, snapshot.createdAt);
    await prisma.routeManifestSnapshot.update({ where: { id: snapshot.id }, data: { createdAt: previous } });
    await prisma.wmsInventoryItem.create({ data: { lpn: userId, orderNumber: userId, sku: "SKU1", status: "Received",
      trackingNumber: "", vendor: "", receivedDate: "", description: "Test" } });
    const sync = await prisma.wmsInventorySync.create({ data: { source: "fixture", filename: "test.xlsx", syncedByUserId: userId,
      totalRows: 1, uniqueLpns: 1, insertedCount: 1, updatedCount: 0, unchangedCount: 0, duplicateCount: 0, skippedBlankCount: 0, durationMs: 1 } });
    assert.equal((await getPickWaveManifestReadiness(dispatchDate)).canCreate, false);
    const reload = await saveManifestSnapshot(manifest, userId);
    assert.equal(reload.unchanged, true);
    assert.equal(reload.snapshot.id, snapshot.id);
    const ready = await getPickWaveManifestReadiness(dispatchDate);
    assert.equal(ready.canCreate, true);
    assert.ok(ready.manifest);
    assert.equal(ready.manifest.createdAt, previous.toISOString());
    const history = await listSnapshotsForDate(dispatchDate);
    assert.equal(history.length, 1);
    const group = (await listManifestDates()).find(d => d.manifestDate === dispatchDate);
    assert.equal(group?.latestLoadedAt, ready.manifest.loadedAt);
    assert.equal(group?.latestCreatedAt, previous.toISOString());
    for (const view of [reload.snapshot, history[0], await getManifestSnapshot(snapshot.id)]) {
      assert.equal(view?.loadedAt, ready.manifest.loadedAt);
      assert.equal(view?.createdAt, previous.toISOString());
      assert.equal(view?.createdBy, "Fixture");
    }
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
