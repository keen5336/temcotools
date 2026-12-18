import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { readPage, readDetail, sthPlan, sthOperations } from "./sth";
import { dmpLaunch, sthOrigin } from "./dmp-relay";
import { buildRelayRequest } from "./api-relay/config";

const day = "2026-12-19",
  previous = "2026-12-18";
function order(n: number) {
  return {
    reservationId: randomUUID(),
    customerOrderNumber: "WN123",
    workOrder: "WN123-" + n,
    scheduledDeliveryDate: day,
    promisedDeliveryDate: previous,
    deliveryLocation: "5288",
    deliveryStatus: "",
    firstName: "private",
  };
}
function page(rows: ReturnType<typeof order>[], index = 0, total = rows.length) {
  return {
    metadata: {
      filters: {
        scheduledDeliveryDate: day,
        deliveryLocation: "5288",
        deliveryType: "SHIP_TO_HOME",
        latestReservationsOnly: "true",
      },
      pagination: { page: index, pageSize: 100, totalRecords: total, totalPages: Math.ceil(total / 100) },
    },
    deliveries: rows,
  };
}
function detail(r: ReturnType<typeof order>) {
  return {
    deliveryIdentifiers: {
      reservationId: r.reservationId,
      customerOrderNumber: r.customerOrderNumber,
      workOrderNumber: r.workOrder,
    },
    deliveryType: { deliveryType: "STH" },
    deliverySchedule: { deliveryStartDateTime: day + "T06:00:00", promiseDate: previous },
    deliveryStatus: { status: "NA" },
    itemDetails: [{ skuNumber: "12345", quantity: 2 }],
    notes: ["private"],
  };
}
test("STH launches are origin-bound, with distinct warehouse days and read-only Shakopee requests", () => {
  const params = { origin: sthOrigin, nonce: randomUUID(), connectionId: randomUUID(), action: "date", date: day };
  assert.ok(dmpLaunch(params, sthOrigin));
  assert.equal(dmpLaunch(params), null);
  assert.equal(dmpLaunch({ ...params, origin: "https://dmp.extapps.homedepot.com" }, sthOrigin), null);
  assert.deepEqual(sthPlan(day, "morning", previous).dates, [day, previous, "2026-12-17"]);
  assert.deepEqual(sthPlan(day, "morning", day).dates, [day, previous]);
  assert.deepEqual(sthPlan(day, "date", previous).dates, [day]);
  assert.throws(() => sthPlan("2026-02-30", "date", day));
  const request = buildRelayRequest(sthOperations, "sth_by_date", { date: day, page: 2 });
  assert.equal(request.method, "GET");
  assert.match(
    request.path,
    /pageNumber=2&pageSize=100&latestReservationsOnly=true&deliveryLocation=5288&deliveryType=SHIP_TO_HOME$/,
  );
});
test("STH pages reject mismatched dates, locations, totals and incomplete results", () => {
  const rows = Array.from({ length: 100 }, (_, i) => order(i));
  assert.equal(readPage(page(rows, 0, 101), day, 1).more, true);
  assert.equal(readPage(page([order(100)], 1, 101), day, 2, 101).more, false);
  assert.equal(readPage(page([]), day, 1).total, 0);
  assert.throws(() => readPage(page(rows, 0, 101), day, 1, 102));
  assert.throws(() => readPage(page(rows, 0, 101), day, 2));
  assert.throws(() => readPage(page(rows.slice(1), 0, 101), day, 1));
  assert.throws(() => readPage(page(rows), previous, 1));
  assert.throws(() => readPage(page([{ ...order(1), deliveryLocation: "5257" }]), day, 1));
});
test("STH detail requires all three identifiers and strips unrelated personal data", () => {
  const r = order(1);
  const row = readPage(page([r]), day, 1).rows[0];
  const d = detail(r);
  for (const key of Object.keys(d.deliveryIdentifiers)) {
    assert.throws(() =>
      readDetail(
        {
          ...d,
          deliveryIdentifiers: {
            ...d.deliveryIdentifiers,
            [key]: key === "reservationId" ? randomUUID() : "OTHER",
          },
        },
        row,
      ),
    );
  }
  const result = readDetail(d, row);
  assert.equal(row.promisedDeliveryDate, previous);
  assert.equal(result.items[0].quantity, 2);
  assert.doesNotMatch(JSON.stringify({ row, result }), /private/);
});
const url = process.env.DMP_TEST_DATABASE_URL;
test(
  "only complete STH runs publish, failed details resume, cancellation supersedes a late response",
  { skip: !url },
  async () => {
    assert.equal(url, process.env.DATABASE_URL);
    assert.match(url!, /^postgresql:\/\/\w+@127\.0\.0\.1:55477\/dmp_qa$/);
    assert.ok(!process.env.TEMCO_DEV_MODE);
    const { prisma } = await import("./db/warehouse");
    const { startSth, stepSth, sthReport, recentSth } = await import("./sth-sync");
    const user = randomUUID();
    const begin = () => startSth(sthPlan(day, "date", day), user);
    const ok = (data: unknown) => ({ ok: true, status: 200, body: JSON.stringify(data) });
    const empty = async () => ok(page([]));
    try {
      const { id } = await begin();
      await assert.rejects(begin, /already open/);
      await assert.rejects(() => stepSth(id, "other", false, true, empty), /operator/);
      const a = order(1),
        b = order(2);
      const step = (read: Parameters<typeof stepSth>[4]) => stepSth(id, user, false, false, read);
      assert.equal((await step(async () => ok(page([a, b])))).phase, "details");
      assert.equal((await step(async () => ok(detail(a)))).completed, 2);
      const paused = await step(async () => ({ ok: false, status: 401 }));
      assert.ok(paused.error);
      assert.equal(paused.completed, 2);
      await assert.rejects(() => sthReport(id, user));
      const done = await step(async (lookup) => {
        assert.equal(lookup.name, "sth_delivery_details");
        assert.deepEqual(lookup.input, detail(b).deliveryIdentifiers);
        return ok(detail(b));
      });
      assert.equal(done.phase, "complete");
      assert.equal(done.completed, 3);
      assert.equal((await sthReport(id, user)).rows.length, 2);
      const run = await begin();
      const late = await stepSth(run.id, user, false, false, async () => {
        await assert.rejects(() => stepSth(run.id, user, false, false, empty), /Another window/);
        await stepSth(run.id, "admin", true, true, empty);
        return empty();
      });
      assert.equal(late.phase, "cancelled");
      await assert.rejects(() => sthReport(run.id, user));
      const next = await begin();
      const busy = await stepSth(next.id, user, false, false, async () => ({ status: 429, retryAfter: 3000 }));
      assert.ok(busy.pacing.retryMs > 0);
      assert.equal(busy.completed, 0);
      await stepSth(next.id, user, true, false, empty);
      assert.equal((await stepSth((await begin()).id, user, false, false, empty)).phase, "complete");
      assert.equal((await recentSth(user)).filter((r) => r.phase === "complete").length, 2);
    } finally {
      await prisma.sthSync.deleteMany({ where: { userId: user } });
      await prisma.$disconnect();
    }
  },
);
