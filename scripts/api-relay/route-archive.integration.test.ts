import { strict as assert } from "node:assert";
import test from "node:test";

const database = process.env.API_RELAY_TEST_DATABASE_URL;
test("Archive resumes, preserves revisions, rejects stale writes and never populates operational records", { skip: !database }, async () => {
  const target = new URL(database!);
  assert.equal(target.host, "127.0.0.1:55475");
  assert.equal(target.pathname, "/relay_qa");
  process.env.DATABASE_URL = database;
  const { prisma } = await import("../../lib/db/warehouse");
  const { saveArchive } = await import("../../lib/route-archive");
  const counts = () => Promise.all([prisma.crewScheduleEntry.count(), prisma.routeManifestSnapshot.count()]);
  const before = await counts();
  const save = (payload: unknown) => saveArchive(payload, "archive-test");
  const day = "2025-06-02";
  const start = () => save({ action: "start", total: 1, fromDay: day, toDay: day, mode: "missing" });
  const routeId = String(Date.now());
  const row = { routeId, day, driverId: "111", driverKey: "test", driver: "Test", resource: "truck",
    truck: "12", status: "17", start: null, end: null, customers: 1, stops: 1, meters: 45230, elapsed: 1200, work: 960 };
  const metrics = { total: 1, timed: 1, windowed: 1, missed: 0, late: 0, exception: 0, open: 0, short: 0,
    planned: 1, plannedSeconds: 600, actualSeconds: 650 };
  try {
    const first = await start();
    const send = (runId: unknown, input = row) => save({ action: "page", runId, page: 1, rows: [input] });
    const enrich = (runId: unknown) => save({ action: "details", runId, details: [{ routeId, metrics }] });
    if (!("runId" in first)) assert.fail();
    await assert.rejects(send(first.runId, { ...row, ...{ address: "private" } }));
    await assert.rejects(saveArchive({ action: "page", runId: first.runId, page: 1, rows: [row] }, "other"));
    await send(first.runId);
    const second = await start();
    if (!("runId" in second)) assert.fail();
    await send(second.runId);
    await assert.rejects(enrich(first.runId));
    const done = await enrich(second.runId);
    assert.ok("complete" in done && done.complete);
    const repeat = await start();
    if (!("runId" in repeat)) assert.fail();
    const check = await send(repeat.runId);
    assert.ok("complete" in check && check.complete && !check.changed);
    const updated = await start();
    if (!("runId" in updated)) assert.fail();
    await send(updated.runId, { ...row, driverId: "222" });
    const history = await prisma.routeArchive.findMany({ where: { routeId }, orderBy: { revision: "asc" } });
    assert.equal(history.length, 2);
    assert.equal(history[0].current, false);
    assert.equal(history[0].runId, first.runId);
    assert.deepEqual(history[0].metrics, metrics);
    assert.equal(history[1].metrics, null);
    assert.equal(history[1].current, true);
    assert.deepEqual(await counts(), before);
  } finally { await prisma.$disconnect(); }
});
