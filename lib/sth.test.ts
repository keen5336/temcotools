import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import JSZip from "jszip";
import ExcelJS from "exceljs";
import test from "node:test";
import { readOrderPage, sthTarget, readPage, readDetail, sthPlan, sthOperations } from "./sth";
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
  const params = {
    origin: sthOrigin,
    nonce: randomUUID(),
    connectionId: randomUUID(),
    action: "date",
    date: day,
  };
  assert.equal(dmpLaunch({ ...params, action: "mars" }, sthOrigin)?.mode, "mars");
  assert.equal(dmpLaunch({ ...params, action: "mars", origin: "https://dmp.extapps.homedepot.com" }), null);
  assert.ok(dmpLaunch(params, sthOrigin));
  assert.equal(dmpLaunch(params), null);
  assert.equal(dmpLaunch({ ...params, origin: "https://dmp.extapps.homedepot.com" }, sthOrigin), null);
  assert.deepEqual(sthPlan(day, "morning", previous).dates, [day, previous, "2026-12-17", "2026-12-21"]);
  assert.deepEqual(sthPlan(day, "morning", day).dates, [day, previous, "2026-12-21", "2026-12-22"]);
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
function orderPage(rows: ReturnType<typeof order>[], index = 0, total = rows.length) {
  return {
    metadata: {
      filters: {
        customerOrderNumber: "WN123",
        deliveryType: "SHIP_TO_HOME",
        fulfillmentType: "SHIP_TO_HOME",
        latestReservationsOnly: "true",
      },
      pagination: { page: index, pageSize: 100, totalRecords: total, totalPages: Math.ceil(total / 100) },
    },
    deliveries: rows,
  };
}
test("customer search uses the exact unscoped GET and keeps only Shakopee results", () => {
  const launch = {
    origin: sthOrigin,
    nonce: randomUUID(),
    connectionId: randomUUID(),
    action: "order",
    date: day,
  };
  assert.equal(dmpLaunch(launch, sthOrigin)?.mode, "order");
  assert.equal(dmpLaunch({ ...launch, origin: "https://dmp.extapps.homedepot.com" }), null);
  const plan = sthPlan(null, "order", day, " wn123 ");
  assert.equal(plan.order, "WN123");
  assert.deepEqual(plan.dates, []);
  assert.throws(() => sthPlan(null, "order", day, randomUUID()));
  assert.throws(() => sthPlan(null, "order", day, "WN123-11111111"));
  assert.equal(sthTarget("WN123", "ALSHABC123"), null);
  assert.equal(sthTarget("WN123", "WN1234-11111111"), null);
  assert.deepEqual(sthTarget("H0000-123456", "H0000-123456-00001234"), {
    order: "H0000-123456",
    work: "H0000-123456-00001234",
  });
  const req = buildRelayRequest(sthOperations, "sth_by_order", { orderNumber: plan.order, page: 1 });
  assert.equal(req.method, "GET");
  assert.equal(
    req.path,
    "/api/dmp/v3/dmp/deliveryInfo?searchType=customerOrderNumber&searchTerm=WN123&pageNumber=1&pageSize=100&latestReservationsOnly=true&deliveryType=SHIP_TO_HOME",
  );
  const other = { ...order(1), deliveryLocation: "5257" };
  const response = orderPage([other, order(2)]);
  const rows = readOrderPage(response, "WN123", 1).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].workOrder, "WN123-2");
  assert.doesNotMatch(JSON.stringify(rows), /private/);
  assert.throws(() => readOrderPage(response, "WN124", 1));
  assert.throws(() => readOrderPage(orderPage([{ ...order(2), customerOrderNumber: "WN456" }]), "WN123", 1));
  assert.equal(readOrderPage(orderPage(Array(100).fill(other), 0, 101), "WN123", 1).more, true);
  assert.equal(readOrderPage(orderPage([order(3)], 1, 101), "WN123", 2, 101).rows.length, 1);
  assert.throws(() => readOrderPage(orderPage([order(3)], 1, 101), "WN123", 2, 102));
});
async function returnsZip(agent = "5288") {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Return Requests");
  sheet.addRow([
    "H# ",
    "MS# ",
    "Delivery Agent ",
    "Request Number ",
    "Model # ",
    "Serial # ",
    "Date Requested ",
    "Return Status ",
    "Reason Code ",
  ]);
  sheet.addRow(["ORD", "MS1", agent, "123", "MOD", "00123456", "2026-12-18", "NOT SHIPPED", "CANCELLATION"]);
  return new JSZip().file("returns.xlsx", await book.xlsx.writeBuffer()).generateAsync({ type: "base64" });
}
test("MARS reads the Shakopee workbook, preserves identifiers and rejects incomplete or foreign downloads", async () => {
  const { readMarsExport } = await import("./mars/sync");
  const req = buildRelayRequest(sthOperations, "mars_returns", {});
  assert.equal(
    req.path,
    "/api/mars/ApplianceReturnRequests/v1/returnRequests/download?deliveryAgentNbr=5288",
  );
  assert.equal(req.responseType, "base64");
  assert.equal(req.method, "GET");
  const { rows } = await readMarsExport(await returnsZip());
  assert.deepEqual(rows, [
    {
      orderNumber: "ORD",
      msNumber: "MS1",
      requestNumber: "123",
      modelNumber: "MOD",
      serialNumber: "00123456",
      returnStatus: "NOT SHIPPED",
      requested: "2026-12-18",
      reasonCode: "CANCELLATION",
      vendorRaNumber: "",
    },
  ]);
  await assert.rejects(readMarsExport(await returnsZip("5257")), /5288/);
  await assert.rejects(readMarsExport("html"), /ZIP/);
  await assert.rejects(readMarsExport(await new JSZip().generateAsync({ type: "base64" })), /ZIP/);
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
    const { startSth, stepSth: advanceOne, sthReport, recentSth, planTargets } = await import("./sth-sync");
    const user = randomUUID();
    const body = await returnsZip();
    const download = async (lookup: Parameters<Parameters<typeof advanceOne>[4]>[0]) => {
      assert.deepEqual(lookup, { name: "mars_returns", input: {} });
      return { ok: true, status: 200, body };
    };
    const stepSth = async (...args: Parameters<typeof advanceOne>) => {
      const r = await advanceOne(...args);
      return r.phase === "mars" ? advanceOne(r.id, user, false, false, download) : r;
    };
    await prisma.user.create({ data: { id: user, username: user, displayName: "Test", pinHash: "unused" } });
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
      const waiting = await advanceOne(id, user, false, false, async (lookup) => {
        assert.equal(lookup.name, "sth_delivery_details");
        assert.deepEqual(lookup.input, detail(b).deliveryIdentifiers);
        return ok(detail(b));
      });
      assert.equal(waiting.phase, "mars");
      assert.equal(waiting.completed, 3);
      const invalid = await advanceOne(id, user, false, false, async () => ok({}));
      assert.match(invalid.error, /MARS/);
      assert.equal(invalid.phase, "mars");
      await assert.rejects(sthReport(id, user));
      assert.equal(await prisma.marsImportBatch.count({ where: { uploadedByUserId: user } }), 0);
      const done = await advanceOne(id, user, false, false, download);
      assert.equal(done.phase, "complete");
      assert.equal(done.completed, 4);
      assert.equal(done.marsCount, 1);
      assert.equal(
        (await prisma.marsUnit.findUniqueOrThrow({ where: { requestNumber: "123" } })).orderNumber,
        "ORD",
      );
      const canceled = await begin();
      await advanceOne(canceled.id, user, false, false, empty);
      const lateMars = await advanceOne(canceled.id, user, false, false, async (lookup) => {
        await advanceOne(canceled.id, user, true, false, empty);
        return download(lookup);
      });
      assert.equal(lateMars.phase, "cancelled");
      assert.equal(await prisma.marsImportBatch.count({ where: { uploadedByUserId: user } }), 1);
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
      const busy = await stepSth(next.id, user, false, false, async () => ({
        status: 429,
        retryAfter: 3000,
      }));
      assert.ok(busy.pacing.retryMs > 0);
      assert.equal(busy.completed, 0);
      await stepSth(next.id, user, true, false, empty);
      assert.equal((await stepSth((await begin()).id, user, false, false, empty)).phase, "complete");
      assert.equal((await recentSth(user)).filter((r) => r.phase === "complete").length, 2);
      const only = await planTargets(sthPlan(undefined, "mars", day));
      assert.deepEqual(only, { plan: { mode: "mars", dispatch: day, dates: [] }, targets: [] });
      const returns = await startSth(only.plan, user);
      assert.equal(returns.phase, "mars");
      assert.equal(returns.total, 1);
      const retry = await advanceOne(returns.id, user, false, false, async (lookup) => {
        assert.equal(lookup.name, "mars_returns");
        return { status: 403 };
      });
      assert.equal(retry.phase, "mars");
      assert.match(retry.error, /MARS/);
      const synced = await advanceOne(returns.id, user, false, false, download);
      assert.equal(synced.mode, "mars");
      assert.equal(synced.phase, "complete");
      assert.equal(synced.marsCount, 1);
      assert.equal(synced.completed, 1);
      assert.equal(synced.orders, 0);
      assert.deepEqual((await sthReport(synced.id, user)).rows, []);
      const known = order(11111111),
        delayed = {
          ...order(22222222),
          scheduledDeliveryDate: "2026-11-28",
          promisedDeliveryDate: "2026-11-27",
          deliveryStartDateTime: "2026-12-17T08:00:00-06:00",
          deliveryEndDateTime: "2026-12-17T12:00:00-06:00",
          deliveryStatus: "COMPLETED",
        };
      const target = (r: ReturnType<typeof order>) => sthTarget(r.customerOrderNumber, r.workOrder)!;
      const missing = target(order(33333333));
      const follow = await startSth(sthPlan(day, "date", day), user, [
        target(known),
        target(delayed),
        missing,
      ]);
      const advance = (read: Parameters<typeof stepSth>[4]) => stepSth(follow.id, user, false, false, read);
      const afterDate = await advance(async () => ok(page([known])));
      assert.equal(afterDate.followUps, 1);
      assert.equal(afterDate.phase, "orders");
      assert.equal((await advance(async () => ({ status: 401 }))).checkedOrders, 0);
      assert.equal(
        (
          await advance(async (lookup) => {
            assert.deepEqual(lookup, { name: "sth_by_order", input: { orderNumber: "WN123", page: 1 } });
            return ok(orderPage([known, delayed, order(44444444)]));
          })
        ).orders,
        2,
      );
      await advance(async () => ok(detail(known)));
      const d = {
        ...detail(delayed),
        deliverySchedule: { deliveryStartDateTime: "2026-11-28T13:00:00" },
        itemDetails: [
          { skuNumber: "100", quantity: 1, comboLineType: "Parent" },
          { skuNumber: "101", quantity: 1, comboLineType: "Component" },
        ],
      };
      const final = await advance(async () => ok(d));
      assert.equal(final.phase, "complete");
      assert.equal(final.total, final.completed);
      const report = await sthReport(follow.id, user);
      assert.deepEqual(report.unmatched, [missing]);
      const extra = report.rows[1];
      assert.equal(extra.scheduledDeliveryDate, "2026-11-28");
      assert.equal(extra.deliveryStartDateTime, delayed.deliveryStartDateTime);
      assert.equal(extra.detail?.deliveryStartDateTime, d.deliverySchedule.deliveryStartDateTime);
      assert.equal(extra.detail?.items[1].comboLineType, "Component");
      assert.equal(extra.byOrder, true);
      const manual = await startSth(sthPlan(day, "order", day, "WN123"), user);
      assert.equal(
        (await stepSth(manual.id, user, false, false, async () => ok(orderPage([known, delayed])))).orders,
        2,
      );
      await stepSth(manual.id, user, true, false, empty);
      const none = await startSth(sthPlan(day, "order", day, "WN123"), user);
      assert.equal(
        (await stepSth(none.id, user, false, false, async () => ok(orderPage([])))).phase,
        "complete",
      );
      const rejected = await startSth(sthPlan(day, "order", day, "WN123"), user);
      await stepSth(rejected.id, user, false, false, async () => ({ status: 400 }));
      assert.deepEqual((await sthReport(rejected.id, user)).rejected, [{ order: "WN123", status: 400 }]);
      const delivered = { ...order(88888888), deliveryStatus: "COMPLETED" };
      const completedDetail = { ...detail(delivered), deliveryStatus: { status: "COMPLETED" } };
      const first = await begin();
      const dates = async () => ok(page([delivered]));
      assert.equal((await stepSth(first.id, user, false, false, dates)).phase, "details");
      await stepSth(first.id, user, false, false, async () => ok(completedDetail));
      const runAgain = async () => stepSth((await begin()).id, user, false, false, dates);
      const cached = await runAgain();
      assert.equal(cached.reused, 1);
      assert.equal(cached.completed, 2);
      assert.equal(cached.total, 2);
      assert.equal(cached.phase, "complete");
      const saved = (await sthReport(cached.id, user)).rows[0];
      assert.equal(saved.detailFrom, first.started);
      assert.equal(saved.detail?.items[0].skuNumber, "12345");
      const past = await startSth(sthPlan(previous, "date", day), user, [target(delivered)]);
      const result = await stepSth(past.id, user, false, false, async () =>
        ok({
          ...page([]),
          metadata: {
            ...page([]).metadata,
            filters: { ...page([]).metadata.filters, scheduledDeliveryDate: previous },
          },
        }),
      );
      assert.equal(result.phase, "complete");
      assert.equal(result.followUps, 0);
      assert.equal((await sthReport(result.id, user)).rows[0].detailFrom, first.started);
      const override = await startSth(sthPlan(null, "order", day, "WN123"), user);
      assert.equal(
        (await stepSth(override.id, user, false, false, async () => ok(orderPage([delivered])))).phase,
        "details",
      );
      await stepSth(override.id, user, true, false, empty);
      for (const change of [
        { reservationId: randomUUID() },
        { deliveryStatus: "COMP_W_EXP" },
        { deliveryStatus: "CANCELLED" },
        { deliveryStatus: "" },
        { deliveryStartDateTime: "2026-12-23T08:00:00" },
      ]) {
        const check = await begin();
        const fresh = await stepSth(check.id, user, false, false, async () =>
          ok(page([{ ...delivered, ...change }])),
        );
        assert.equal(fresh.reused, 0);
        assert.equal(fresh.phase, "details");
        await stepSth(check.id, user, true, false, empty);
      }
      await prisma.propertyUnit.create({
        data: {
          orderNumber: "WN123",
          trackingNumber: delivered.workOrder,
          sku: "12345",
          serialNumber: "",
          lpn: user,
          firstSeenAt: new Date(),
          lastSeenAt: new Date(),
          lastAuditId: user,
        },
      });
      const stillHere = await runAgain();
      assert.equal(stillHere.phase, "details");
      await stepSth(stillHere.id, user, true, false, empty);
      await prisma.propertyUnit.update({ where: { lpn: user }, data: { unverifiedSince: new Date() } });
      assert.equal((await runAgain()).reused, 1);
      await prisma.wmsInventoryItem.create({
        data: {
          lpn: user,
          orderNumber: "WN123",
          trackingNumber: delivered.workOrder,
          status: "In Transit",
          vendor: "",
          receivedDate: "",
          sku: "12345",
          description: "",
          asnOpen: true,
        },
      });
      const arrived = await runAgain();
      assert.equal(arrived.phase, "details");
      await stepSth(arrived.id, user, true, false, empty);
      await prisma.wmsInventoryItem.delete({ where: { lpn: user } });
      const revise = await startSth(sthPlan(null, "order", day, "WN123"), user);
      await stepSth(revise.id, user, false, false, async () => ok(orderPage([delivered])));
      await stepSth(revise.id, user, false, false, async () => ok(detail(delivered)));
      const newer = await runAgain();
      assert.equal(newer.reused, 0);
      assert.equal(newer.phase, "details");
    } finally {
      await prisma.wmsInventoryItem.deleteMany({ where: { lpn: user } });
      await prisma.propertyUnit.deleteMany({ where: { lastAuditId: user } });
      await prisma.sthSync.deleteMany({ where: { userId: user } });
      await prisma.marsEvent.deleteMany({ where: { userId: user } });
      await prisma.marsUnit.deleteMany({ where: { requestNumber: "123" } });
      await prisma.marsImportBatch.deleteMany({ where: { uploadedByUserId: user } });
      await prisma.user.delete({ where: { id: user } });
      await prisma.$disconnect();
    }
  },
);
