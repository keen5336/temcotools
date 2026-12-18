import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";

import { daysSinceReceipt } from "./property-age";
test("warehouse receipt age counts calendar days and ignores invalid or future dates", () => {
  assert.equal(daysSinceReceipt("2026-11-18", "2026-12-18"), 30);
  assert.equal(daysSinceReceipt("2026-11-17", "2026-12-18"), 31);
  assert.equal(daysSinceReceipt("2026-03-07", "2026-03-09"), 2);
  for (const value of [null, "", "2026-02-31", "2027-01-01"])
    assert.equal(daysSinceReceipt(value, "2026-12-18"), null);
});
const url = process.env.PROPERTY_TEST_DATABASE_URL;
test("seed once, count, reconcile and repeat without creating a wave", { skip: !url }, async () => {
  assert.equal(url, "postgresql://postgres@127.0.0.1:55479/audit_qa");
  assert.equal(process.env.DATABASE_URL, url);
  const { prisma } = await import("./db/warehouse");
  const { auditHome, auditDetail, previewAudit, beginAudit, observe, auditNote, finishAudit, cancelEmpty } =
    await import("./property-audit");
  const { makePlan } = await import("./dmp-plan");
  const { nextDispatchDate } = await import("./staging-review");
  const dispatch = nextDispatchDate();
  const actor = "qa";
  // This test only accepts a new, empty local fixture database.
  assert.equal(await prisma.propertyAudit.count(), 0);
  try {
    const one = await prisma.user.create({
      data: { username: actor, id: actor, displayName: "Fixture", pinHash: "unused" },
    });
    const wave = await prisma.pickWave.create({
      data: { name: "fixture", sourceFilename: "fixture", dispatchDate: dispatch },
    });
    for (const n of [1, 2, 3])
      await prisma.wmsInventoryItem.create({
        data: {
          lpn: "LPN" + n,
          sku: "ITEM" + n,
          trackingNumber: "",
          orderNumber: "ORDER" + n,
          serialNumber: "123456" + n,
          status: n === 2 ? "Delivered" : "Placing",
          receivedDate: "2026-11-01",
          asnOnly: n === 3,
          reportPending: n === 3,
          vendor: "",
          description: "",
        },
      });
    for (const scannedValue of ["LPN1", "LPN2", "LPN1", "NO-LABEL"])
      await prisma.pickWaveScan.create({
        data: { pickWaveId: wave.id, scannedByUserId: one.id, scannedValue, matched: scannedValue === "LPN1" },
      });
    const [{ digest }] = await prisma.$queryRaw<
      { digest: string }[]
    >`SELECT md5(string_agg(id||"scannedValue"||"createdAt"::text,',' order by id)) digest FROM "PickWaveScan"`;
    const seed = (fp: string) =>
      execFileSync(
        "psql",
        [
          url!,
          "-X",
          "-v",
          "wave=" + wave.id,
          "-v",
          "from_utc=2000-01-01",
          "-v",
          "through_utc=2100-01-01",
          "-v",
          "scans=4",
          "-v",
          "units=2",
          "-v",
          "digest=" + fp,
          "-f",
          "scripts/seed-property-audit.sql",
        ],
        { stdio: "pipe" },
      );
    assert.throws(() => seed("wrong"));
    seed(digest);
    seed(digest);
    const baseline = await auditHome();
    assert.equal(baseline.units.length, 2);
    assert.equal(baseline.runs.length, 1);
    const imported = await auditDetail(baseline.runs[0].id);
    assert.equal(imported.lines[0].receivedDate, "2026-11-01");
    await prisma.wmsInventoryItem.update({ where: { lpn: "LPN1" }, data: { receivedDate: "2026-11-03" } });
    assert.equal(imported.observations.length, 4);
    assert.equal(imported.observations.filter((o) => !o.unitId).length, 1);
    assert.equal(imported.lines.find((l) => l.lpn === "LPN2")?.wmsStatus, "Delivered");
    assert.equal((await previewAudit(dispatch)).ready, false);
    const inv = await prisma.wmsInventorySync.create({
      data: {
        source: "test",
        filename: "test",
        totalRows: 3,
        uniqueLpns: 3,
        insertedCount: 3,
        updatedCount: 0,
        unchangedCount: 0,
        duplicateCount: 0,
        skippedBlankCount: 0,
        durationMs: 10,
      },
    });
    const manifest = await prisma.routeManifestSnapshot.create({
      data: {
        manifestDate: dispatch,
        revision: 1,
        contentHash: "test",
        routeCount: 1,
        stopCount: 1,
        itemCount: 1,
        physicalCount: 1,
        serviceCount: 0,
        addedCount: 0,
        removedCount: 0,
        movedCount: 0,
        changedCount: 0,
        routesJson: [],
        items: {
          create: {
            rowIndex: 0,
            routeCode: "SH01",
            stopNumber: 1,
            stopType: "",
            serviceType: "",
            customerOrderNumber: "ORDER1",
            clientName: "",
            address: "",
            sku: "ITEM1",
            description: "",
            qty: 1,
            itemKey: "x",
          },
        },
      },
    });
    const plan = await makePlan(dispatch, "morning", 25);
    assert.ok(plan.seeds.some((s) => s.order === "ORDER2" && s.reason === "Physical inventory"));
    assert.equal((await previewAudit(dispatch)).dmpReady, false);
    const dmp = await prisma.dmpSync.create({
      data: { userId: actor, phase: "limited", plan, deferred: [], finishedAt: new Date() },
    });
    assert.equal((await previewAudit(dispatch)).dmpReady, false);
    await prisma.dmpSync.update({ where: { id: dmp.id }, data: { phase: "complete" } });
    const review = await previewAudit(dispatch);
    assert.ok(review.ready);
    await assert.rejects(beginAudit(dispatch, "changed", actor));
    const id = await beginAudit(dispatch, review.digest, actor);
    await assert.rejects(beginAudit(dispatch, review.digest, actor));
    const record = (value: string, operationId = randomUUID(), user = actor) =>
      observe({ value, operationId, source: "scanner", id }, user);
    const op = randomUUID();
    const first = await record("LPN1", op);
    assert.equal(first.line?.route, "SH01");
    assert.equal((await record("LPN1", op)).observation.id, first.observation.id);
    await assert.rejects(record("OTHER", op));
    assert.equal((await record("LPN1")).duplicate, true);
    await assert.rejects(cancelEmpty(id, actor));
    await Promise.all([record("LPN3"), record("LPN3", randomUUID(), "actor-2")]);
    assert.equal((await record("OTHER")).line, null);
    await auditNote(id, "LPN2", "Check route");
    await assert.rejects(finishAudit(id, actor, 3, ""));
    await finishAudit(id, actor, 5, "Test");
    await assert.rejects(record("LPN2"));
    assert.equal((await auditDetail(id)).lines.find((l) => l.lpn === "LPN2")?.note, "Check route");
    assert.ok((await auditHome()).units.find((u) => u.lpn === "LPN2")?.unverifiedSince);
    const again = await beginAudit(dispatch, (await previewAudit(dispatch)).digest, actor);
    assert.equal((await auditDetail(again)).lines.filter((l) => l.expected).length, 3);
    await observe({ value: "LPN2", operationId: randomUUID(), source: "manual", id: again }, actor);
    await finishAudit(again, actor, 1, "");
    assert.equal((await auditHome()).units.find((u) => u.lpn === "LPN2")?.unverifiedSince, null);
    assert.equal((await auditDetail(id)).observations.length, 5);
    assert.equal((await auditDetail(id)).lines.find((l) => l.lpn === "LPN3")?.receivedDate, null);
    assert.equal((await auditDetail(id)).lines.find((l) => l.lpn === "LPN1")?.receivedDate, "2026-11-03");
    assert.equal((await auditDetail(imported.id)).lines[0].receivedDate, "2026-11-01");
    assert.equal(await prisma.pickWave.count(), 1);
    assert.equal(await prisma.pickWaveScan.count(), 4);
    assert.equal(await prisma.wmsInventoryItem.count(), 3);
    assert.equal(
      (await prisma.routeManifestSnapshot.findUniqueOrThrow({ where: { id: manifest.id } })).revision,
      1,
    );
    await prisma.wmsInventorySync.update({ where: { id: inv.id }, data: { createdAt: new Date(0) } });
    assert.equal((await previewAudit(dispatch)).ready, false);
  } finally {
    await prisma.$disconnect();
  }
});
