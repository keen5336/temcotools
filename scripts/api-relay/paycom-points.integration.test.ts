import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { mergePoints, type PointReport } from "../../lib/employee-points";

const sample = {
  key: "a".repeat(64),
  kind: "DAY IN LATE",
  date: "2026-05-01",
  expires: "2027-05-01",
  value: 50,
  overridden: false,
};
test("points track adjustments, omissions, overrides and restoration without losing the original", () => {
  const run = (
    previous: ReturnType<typeof mergePoints>,
    rows: PointReport["rows"][number]["events"],
    at: string,
  ) => mergePoints(previous, rows, "2026-01-01", "2026-12-31", at);
  const first = run([], [sample], "1");
  const again = run(first, [sample], "2");
  assert.deepEqual(first, again);
  const next = run(again, [{ ...sample, value: 0 }], "3");
  const scrub = run(next, [{ ...sample, value: null, overridden: true, expires: null }], "4");
  const gone = run(run(scrub, [], "5"), [], "6");
  assert.deepEqual(
    gone[0].changes.map((c) => [c.at, c.value, c.overridden, c.missing]),
    [
      ["1", 50, false, false],
      ["3", 0, false, false],
      ["4", null, true, false],
      ["5", null, false, true],
    ],
  );
  assert.equal(run(gone, [sample], "7")[0].changes.length, 5);
  assert.deepEqual(mergePoints(first, [], "2026-06-01", "2027-05-31", "8"), first);
});
const url = process.env.API_RELAY_TEST_DATABASE_URL;
test("admin and Driver Manager annual imports enforce date, scope, totals, replay and chronology", { skip: !url }, async () => {
  assert.equal(url, "postgresql://postgres@127.0.0.1:55475/relay_qa");
  process.env.DATABASE_URL = url;
  process.env.API_RELAY_PUBLIC_ORIGIN = "https://temco.test";
  const { prisma } = await import("../../lib/db");
  const { withApplicationSession } = await import("../../lib/auth/application-context");
  const { POST } = await import("../../app/api/admin/employee-points/route");
  const { GET } = await import("../../app/api/admin/employee-warnings/route");
  const userId = "qa-active-points";
  const send = (data?: unknown, origin = "https://temco.test") =>
    withApplicationSession(
      async () => ({ userId, username: userId, role: "admin", displayName: "test", isActive: true }),
      () =>
        data
          ? POST(
              new NextRequest("https://temco.test/api/admin/employee-points", {
                method: "POST",
                headers: { origin },
                body: JSON.stringify(data),
              }),
            )
          : GET(new NextRequest("https://temco.test/api/admin/employee-warnings")),
    );
  const now = Date.now();
  const end = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Chicago" }).format(new Date(now));
  const first = new Date(end);
  first.setUTCFullYear(first.getUTCFullYear() - 1);
  if (!end.endsWith("02-29")) first.setUTCDate(first.getUTCDate() + 1);
  const row = { code: "QA_POINTS", name: "Sample", total: 50, events: [{ ...sample, date: end }] };
  const data = {
    start: first.toISOString().slice(0, 10),
    end,
    observedAt: new Date(now).toISOString(),
    rows: [row],
  };
  try {
    await prisma.user.create({
      data: {
        id: userId,
        username: userId,
        pinHash: "unused",
        displayName: "test",
        role: "admin",
        isActive: true,
      },
    });
    assert.equal((await send(data, "https://other.invalid")).status, 403);
    assert.equal((await send({ ...data, start: end })).status, 409);
    for (const rows of [
      [row, row],
      [{ ...row, total: 0 }],
      [{ ...row, comments: "sensitive" }],
      [{ ...row, events: [{ ...sample, date: end, punchid: 12 }] }],
    ])
      assert.equal((await send({ ...data, rows })).status, 400);
    assert.equal(await prisma.paycomPointHistory.count(), 0);
    for (let i = 0; i < 2; i++) assert.equal((await send(data)).status, 200);
    await prisma.user.update({ where: { id: userId }, data: { role: "user", jobRole: "driver_manager" } });
    const updated = {
      ...data,
      observedAt: new Date(now + 1).toISOString(),
      rows: [{ ...row, total: 0, events: [{ ...sample, date: end, overridden: true, value: null }] }],
    };
    assert.equal((await send(updated)).status, 200);
    assert.equal((await send(data)).status, 409);
    const { points } = await (await send()).json();
    assert.equal(points.length, 1);
    assert.equal(points[0].total, 0);
    assert.equal(points[0].events[0].changes.length, 2);
    assert.equal(points[0].events[0].changes[0].value, 50);
    await prisma.user.update({ where: { id: userId }, data: { role: "manager", jobRole: "warehouse" } });
    assert.equal((await send()).status, 403);
    assert.equal((await send(data)).status, 403);
  } finally {
    await prisma.paycomPointHistory.deleteMany({ where: { employeeCode: row.code } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  }
});
