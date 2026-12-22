import assert from "node:assert/strict";
import test from "node:test";
import * as XLSX from "xlsx";

const database = process.env.FINALS_TEST_DATABASE_URL;
test("driverless plan and Pick Wave share lanes, later SH codes map by ID and old approvals expire", { skip: !database }, async () => {
  const target = new URL(database!);
  assert.deepEqual([target.hostname, target.port, target.pathname], ["127.0.0.1", "55476", "/finals_qa"]);
  process.env.DATABASE_URL = database;
  const { prisma } = await import("./db");
  const { saveManifestSnapshot } = await import("./manifests");
  const { syncWmsInventoryFromWorkbook } = await import("./wms-inventory");
  const { buildLiveStagingPlan, applyStagingPlanToWms } = await import("./staging-lanes");
  const { saveTruckPlan, savedDispatch } = await import("./dispatch-staging");
  const { createPickWaveFromManifest, getPickWaveManifestReadiness } = await import("./pick-waves-manifest");
  const { previewAudit } = await import("./property-audit");
  const userId = "fixture-trucks", dispatchDate = "2032-04-15";
  const options = { dispatchDate, owner: { userId, sessionId: "offline" } };
  const routes = ["03", "19"].map((n,i) => ({
    resourceKey: "BOX_26_TEMCO_3PLShakopee_" + n + "_04152032", routeId: String(19100 + i),
    totalDistance: String(400 - i * 100),
    stops: [{ stopNumber: 1, stopType: "Delivery", customerOrderNumber: "FIX" + n, items: [{ sku: "WASHER" }] }],
  }));
  const manifest = { manifestDate: dispatchDate, routes };
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(["03","19"].map(n =>
    ({ Order: "FIX" + n, SKU: "WASHER", LPN: "LPN-" + n, Status: "Placing" }))), "LPNs");
  try {
    await prisma.user.create({ data: { id: userId, username: userId, displayName: "Fixture", pinHash: "synthetic-unused" } });
    await saveManifestSnapshot(manifest, userId);
    await syncWmsInventoryFromWorkbook({ source: "xlsx_upload", filename: "fixture.xlsx", syncedByUserId: userId,
      buffer: XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) });
    const early = await buildLiveStagingPlan(options);
    assert.equal(early.plan.pending, 2);
    assert.equal(early.localSaved, false);
    assert.equal(early.wmsRouteCount, 0);
    await assert.rejects(applyStagingPlanToWms({ ...options, reviewId: early.reviewId }), /needs assigned SH/);
    const readiness = await getPickWaveManifestReadiness(dispatchDate);
    assert.equal(readiness.staging?.reviewId, early.reviewId);
    const wave = await createPickWaveFromManifest({ ...options, name: "Early", userId, stagingReview: early.reviewId });
    const mappings = await prisma.pickWaveRouteMapping.findMany({ where: { pickWaveId: wave.pickWave.id } });
    const saved = await savedDispatch(prisma, dispatchDate);
    assert.equal(saved.revision, 1);
    assert.equal(mappings.length, 2);
    for (const m of mappings) assert.equal(m.stagingLocation, saved.assignments.find(l => l.routeCode === m.routeNumber)!.lane);
    const current = await buildLiveStagingPlan(options);
    assert.ok(current.localSaved);
    assert.equal(await prisma.$transaction(tx => saveTruckPlan(tx, dispatchDate, current.reviewId, userId)), 1);
    const edits = saved.assignments.map((r,i) => ({routeCode:r.routeCode, lane:saved.assignments[1-i].lane}));
    const draft = await buildLiveStagingPlan({...options, edits});
    assert.equal(draft.localSaved, false);
    await assert.rejects(prisma.$transaction(tx => saveTruckPlan(tx, dispatchDate, draft.reviewId, userId)), /changed/);
    assert.equal(await prisma.$transaction(tx => saveTruckPlan(tx, dispatchDate, draft.reviewId, userId, edits)), 2);
    const approved = await savedDispatch(prisma, dispatchDate);
    assert.equal((await buildLiveStagingPlan(options)).localSaved, true);
    assert.ok(approved.assignments.every(a => a.manual && a.lane === edits.find(e => e.routeCode === a.routeCode)?.lane));
    await saveManifestSnapshot({ ...manifest, routes: routes.map((r,i) =>
      ({ ...r, driverName: "Driver SH0" + (i+1), totalDistance: String(50 + i * 100) })).reverse() }, userId);
    await assert.rejects(prisma.$transaction(tx => saveTruckPlan(tx, dispatchDate, current.reviewId, userId)), /changed/);
    const late = await getPickWaveManifestReadiness(dispatchDate);
    assert.equal(late.staging?.pending, 0);
    const audit = await previewAudit(dispatchDate);
    for (const [i,code] of ["SH01","SH02"].entries()) {
      const expected = approved.assignments.find(l => l.routeId === String(19100 + i))!.lane;
      assert.equal(late.staging?.lanes.find(l => l.route === code)?.lane, expected);
      assert.equal(audit.sources.assignments.find(l => l.routeCode === code)?.targetLane, expected);
    }
  } finally {
    await prisma.dispatchStaging.deleteMany({ where: { savedBy: userId } });
    await prisma.pickWave.deleteMany({ where: { createdByUserId: userId } });
    await prisma.routeManifestSnapshot.deleteMany({ where: { createdByUserId: userId } });
    await prisma.wmsInventorySync.deleteMany({ where: { syncedByUserId: userId } });
    await prisma.wmsInventoryItem.deleteMany({ where: { lpn: { in: ["LPN-03","LPN-19"] } } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  }
});
