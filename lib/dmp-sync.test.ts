import assert from "node:assert/strict";
import test from "node:test";
import { currentPace } from "./dmp-pacing";
import {
  parseDeliveries,
  report,
  followUps,
  fallbackTasks,
  combine,
  type SyncPlan,
  type JobResult,
} from "./dmp-deliveries";
import { parseLookup, readEvidence } from "./dmp-core";

const day = "2026-12-17",
  next = "2026-12-18";
const plan: SyncPlan = {
  today: day,
  dispatch: day,
  dates: [day],
  budget: 10,
  mode: "date",
  seeds: [],
  inventoryAt: null,
  previous: null,
  skippedDates: 0,
};
function record(id = "1", order = "A", date = day, outcome = "Missed with attempt", serial = "S") {
  return {
    referenceId: id,
    deliveryDate: date,
    customerDetail: { custOrdId: order, phone: "secret" },
    deliveryDetail: {
      poDetailList: [
        {
          msNbr: "M",
          lineLevelDetailList: [
            { modelNbr: "Fridge", skuNbr: "123", lineNbr: "1", quantity: "1", serialNbr: serial },
          ],
        },
      ],
    },
    deliveryWindowDetail: {
      orderEvents: ["11:30 AM", "10:00 AM"].map((time, i) => ({
        orderEventCode: "event",
        orderEventDescription: i ? "Order processed" : outcome,
        orderEventCrtTimeStamp: "12/17/26 " + time,
      })),
    },
  };
}
const body = (...rows: ReturnType<typeof record>[]) => JSON.stringify([{ unassignedOrders: rows }]);
const job = (...rows: ReturnType<typeof record>[]): JobResult => ({
  kind: "order",
  query: "A",
  reason: "test",
  deliveries: parseDeliveries(body(...rows), parseLookup("order", "A")!),
});
test("follow the merchandise across attempts, never just the order or a blank serial", () => {
  const a = record(),
    b = record("2", "A", next, "Order processed");
  const r = job(a, b, a);
  assert.equal(r.deliveries.length, 2);
  assert.ok(!JSON.stringify(r).includes("secret"));
  assert.equal(report(plan, [r], []).decisions[0].flag, "Rescheduled");
  assert.equal(report(plan, [job(a)], []).decisions[0].flag, "No new date");
  assert.equal(report(plan, [{ ...job(a), kind: "date", query: day }], []).decisions[0].flag, "Review");
  for (const serial of ["OTHER", "NOSERIAL", ""]) {
    assert.equal(
      report(plan, [job(a, record("2", "A", next, "Order processed", serial))], []).decisions[0].flag,
      "Review",
    );
  }
  assert.equal(
    combine(r.deliveries[0], job(record("1", "A", day, "Delivered", "")).deliveries[0]).lines[0].serial,
    "S",
  );
  b.deliveryDetail.poDetailList[0].lineLevelDetailList[0].modelNbr = "Revisit";
  assert.deepEqual(
    report(plan, [job(a, b)], []).decisions.map((d) => d.flag),
    ["No new date", "Revisit"],
  );
  a.deliveryDetail.poDetailList[0].lineLevelDetailList[0].quantity = "0";
  assert.equal(report(plan, [job(a)], []).decisions[0].flag, "Review");
  assert.equal(report(plan, [job(record("2", "A", day, "Cancelled"))], []).decisions[0].flag, "Cancellation");
});
test("reject partial, mismatched or ambiguous responses and expose actual DMP identifiers", () => {
  const lookup = parseLookup("date", day)!;
  for (const s of [
    "<html>",
    "{}",
    "[{}]",
    '[{"hasMore":true,"unassignedOrders":[]}]',
    body(record("1", "A", next)),
    body(record(), record("1", "B")),
  ]) {
    assert.throws(() => parseDeliveries(s, lookup));
  }
  const text = JSON.stringify(readEvidence(body(record()))?.evidence.rows);
  for (const s of ["referenceId", "custOrdId", "msNbr", "serialNbr", "orderEventDescription"])
    assert.ok(text.includes(s));
  assert.ok(!text.includes("secret"));
});
test("prioritize misses, deduplicate, escalate only after an order check and retain gaps", () => {
  const p = {
    ...plan,
    seeds: [
      { order: "B", msn: "X", reason: "Manifest" },
      { order: "B", id: "6", reason: "Prior" },
      { order: "C", reason: "ASN" },
    ],
  };
  const dateJob = { ...job(record()), kind: "date" as const, query: day };
  assert.deepEqual(
    followUps(p, [dateJob]).map((t) => t.query),
    ["A", "B", "C"],
  );
  assert.equal(fallbackTasks(p, [dateJob]).length, 0);
  const missing = { ...job(), query: "B" };
  assert.deepEqual(
    fallbackTasks(p, [missing]).map((t) => t.kind),
    ["msn", "id"],
  );
  assert.equal(report(p, [missing], []).issues.length, 3);
});
test("a different MSN or attempt on the expected day cannot hide a date discrepancy", () => {
  const sibling = record("1", "A", day, "Order processed");
  sibling.deliveryDetail.poDetailList[0].msNbr = "OTHER";
  const found = job(sibling, record("2", "A", next, "Order processed"));
  const seeds = [
    { order: "A", msn: "M", day, reason: "Manifest" },
    { order: "A", id: "2", day, reason: "Previous appointment" },
    { order: "A", msn: "OTHER", day, reason: "Manifest" },
  ];
  const result = report({ ...plan, seeds }, [found], []);
  assert.deepEqual(
    result.issues.map((s) => [s.msn ?? s.id, s.dmpDays]),
    [
      ["M", [next]],
      ["2", [next]],
    ],
  );
});
const placeholder = "12345678-ABCD-4123-ADEF-000000000000";
test("invalid orders use only validated alternate identifiers, unambiguous MSN evidence recovers the order", () => {
  assert.equal(parseLookup("order", placeholder.toLowerCase()), null);
  assert.equal(parseLookup("msn", placeholder), null);
  const p = {
    ...plan,
    seeds: [
      { order: placeholder, msn: "M", reason: "Manifest" },
      { order: placeholder, reason: "Other" },
    ],
  };
  const lookups = followUps(p, []);
  assert.deepEqual(
    lookups.map((t) => [t.kind, t.query]),
    [["msn", "M"]],
  );
  const result = { ...lookups[0], deliveries: parseDeliveries(body(record("33", "WK567890")), lookups[0]) };
  const saved = report(p, [result], []);
  assert.equal(saved.issues.length, 1);
  assert.equal(saved.recovered[0].order, "WK567890");
  assert.equal(
    report(p, [{ ...result, deliveries: [...result.deliveries, ...job(record()).deliveries] }], []).recovered
      .length,
    0,
  );
  assert.throws(() => parseDeliveries(body(record()), { kind: "msn", query: "WRONG" }));
  assert.deepEqual(
    followUps(
      { ...plan, seeds: Array.from({ length: 400 }, (_, i) => ({ order: "X" + i, reason: "Physical inventory" })) },
      [],
    ).length,
    400,
  );
});
const url = process.env.DMP_TEST_DATABASE_URL;
test(
  "isolated database run, retries, busy leases, cancellation, review and atomic publication",
  { skip: !url },
  async () => {
    assert.equal(url, process.env.DATABASE_URL);
    assert.match(url!, /^postgresql:\/\/\w+@127\.0\.0\.1:55477\/dmp_qa$/);
    assert.ok(!process.env.TEMCO_DEV_MODE);
    const { prisma } = await import("./db/warehouse");
    const { makePlan, preview } = await import("./dmp-plan");
    const { start, step, readReport, status } = await import("./dmp-sync");
    const operator = "test";
    const rows = Array.from({ length: 11 }, (_, i) => record(String(i + 1), "A" + i));
    const ok = (s: string) => ({ ok: true, status: 200, body: s });
    const empty = async () => ok("[]");
    const begin = () => start(operator, plan, preview(plan).digest);
    try {
      await prisma.dmpSync.deleteMany();
      await prisma.dmpDelivery.deleteMany();
      const draft = await makePlan(day, "morning", 10);
      assert.equal(new Set(draft.dates).size, draft.dates.length);
      await assert.rejects(() => start(operator, plan, "stale"));
      const runs = await Promise.allSettled([begin(), begin()]);
      assert.equal(runs.filter((r) => r.status === "fulfilled").length, 1);
      const [{ id }] = await status(operator);
      const go = (read = empty) => step(id, operator, false, "step", read);
      await assert.rejects(() => step(id, "other", false, "step", empty));
      assert.ok((await go(async () => ok("<html>"))).error);
      assert.equal(
        (
          await go(async () => {
            await assert.rejects(() => go());
            return ok(body(...rows));
          })
        ).completed,
        1,
      );
      assert.equal((await go()).total, 11);
      for (let i = 0; i < 12; i++) if ((await go()).phase === "review") break;
      assert.equal((await status(operator))[0].phase, "review");
      assert.equal(await prisma.dmpDelivery.count(), 0);
      assert.equal((await readReport(id)).deferred.length, 1);
      assert.equal((await step(id, operator, false, "extend", empty)).total, 12);
      await go();
      assert.equal((await go()).phase, "complete");
      assert.equal((await readReport(id)).jobs[0].attempts, 2);
      assert.equal(await prisma.dmpDelivery.count(), 11);
      const partial = await begin();
      const advance = () => step(partial.id, operator, false, "step", async () => ok("[]"));
      await step(partial.id, operator, false, "step", async () => ok(body(...rows)));
      for (let i = 0; i < 13; i++) if ((await advance()).phase === "review") break;
      assert.equal((await step(partial.id, operator, false, "finish", empty)).phase, "limited");
      const aborted = await begin();
      await step(aborted.id, operator, false, "step", async () => {
        await step(aborted.id, "admin", true, "cancel", empty);
        return ok(body(record("99")));
      });
      assert.equal((await readReport(aborted.id)).decisions.length, 0);
      const automatic = await makePlan(day, "morning", 0);
      assert.equal(automatic.budget, 0);
      // Recreate a saved run from the previous app with a rejected UUID and deferred work.
      const stalled = await prisma.dmpSync.create({
        data: {
          userId: operator,
          phase: "orders",
          active: "warehouse",
          plan: {
            ...plan,
            budget: 25,
            seeds: [
              { order: placeholder, msn: "M", reason: "Manifest" },
              { order: "BAD", msn: "MISSING", reason: "Physical inventory" },
            ],
          },
          deferred: Array.from({ length: 211 }, (_, i) => ({ kind: "order", query: "Q" + i, reason: "Manifest" })),
          jobs: {
            create: [
              ...Array.from({ length: 66 }, (_, i) => ({
                kind: "order",
                query: "OLD" + i,
                reason: "Manifest",
                ordinal: i,
                checkedAt: new Date(0),
                result: [],
              })),
              {
                kind: "order",
                query: placeholder,
                ordinal: 66,
                reason: "Manifest",
                attempts: 8,
                error: "HTTP 400",
              },
              { kind: "order", query: "BAD", ordinal: 67, reason: "Physical inventory" },
            ],
          },
        },
      });
      assert.match((await status(operator))[0].recovery!, /MSN|MS number/i);
      const called: string[] = [];
      const resumed = await step(stalled.id, operator, false, "all", async (lookup) => {
        called.push(lookup.kind + ":" + lookup.query);
        return ok(body(record("99", "WK567890", day, "Order processed")));
      });
      assert.deepEqual(called, ["msn:M"]);
      assert.equal(resumed.completed, 67);
      assert.equal(resumed.budget, 0);
      const rejected = await step(stalled.id, operator, false, "step", async () => ({ ok: false, status: 400 }));
      assert.equal(rejected.error, "");
      assert.equal(rejected.failed, 1);
      const nextBatch = await step(stalled.id, operator, false, "step", empty);
      assert.equal(nextBatch.deferred, 0);
      assert.equal(nextBatch.total, 68 + 211 + 2);
      assert.equal(await prisma.dmpSyncJob.count({ where: { syncId: stalled.id, kind: "msn", query: "M" } }), 1);
      assert.equal(
        await prisma.dmpSyncJob.count({ where: { syncId: stalled.id, kind: "msn", query: "MISSING" } }),
        1,
      );
      // A session error still pauses, preserving every completed check.
      assert.match(
        (await step(stalled.id, operator, false, "step", async () => ({ ok: false, status: 401 }))).error,
        /401/,
      );
      // Resume the old run. A throttled peer must not discard or duplicate its three successes.
      const follow = (read: Parameters<typeof step>[4]) => step(stalled.id, operator, false, "step", read);
      let group = await follow(empty);
      while (group.pacing!.limit < 4 && group.completed < 100) group = await follow(empty);
      assert.equal(group.pacing!.limit, 4);
      const seen = new Set<string>();
      let limited = "";
      const mixed = await follow(async (lookup) => {
        if (!limited) {
          limited = lookup.query;
          await assert.rejects(() => follow(empty), /in progress/);
          return { status: 429, retryAfter: 2200 };
        }
        seen.add(lookup.query);
        return ok("[]");
      });
      assert.equal(mixed.completed, group.completed + 3);
      assert.equal(mixed.pacing?.limit, 1);
      assert.equal(mixed.error, "");
      assert.ok(mixed.pacing!.retryMs > 0);
      let leaked = false;
      await follow(async () => {
        leaked = true;
        return ok("[]");
      });
      assert.equal(leaked, false);
      await new Promise((resolve) => setTimeout(resolve, mixed.pacing!.retryMs + 20));
      let inFlight = 0,
        peak = 0;
      const observed: string[] = [];
      const read = async ({ query }: { query: string }) => {
        observed.push(query);
        peak = Math.max(peak, ++inFlight);
        await new Promise((resolve) => setTimeout(resolve, 8));
        --inFlight;
        return ok("[]");
      };
      let after = await follow(read);
      assert.deepEqual(observed, [limited]);
      for (let i = 0; !after.finished && i < 220; i++) after = await follow(read);
      assert.equal(peak, 4);
      assert.equal(after.phase, "complete");
      assert.ok(observed.length > 190);
      assert.equal(new Set([...seen, ...observed]).size, seen.size + observed.length);
      assert.equal(after.completed, after.total);
      assert.equal(after.deferred, 0);
      assert.equal(await prisma.dmpSyncJob.count({ where: { syncId: stalled.id, claimedAt: { not: null } } }), 0);
      const exhausted = await begin();
      await prisma.dmpSync.update({
        where: { id: exhausted.id },
        data: {
          plan: { ...plan, pacing: { ...currentPace(undefined, Date.now()), lastAt: Date.now(), failures: 2 } },
        },
      });
      const timeout = await step(exhausted.id, operator, false, "step", async () => ({
        ok: false,
        error: "API request timed out.",
      }));
      assert.match(timeout.error, /timed out/);
      assert.ok(timeout.pacing!.retryMs > 0);
      assert.equal(timeout.completed, 0);
      await step(exhausted.id, operator, false, "cancel", empty);
      const freshPlan = { ...plan, budget: 0, seeds: [{ order: placeholder, msn: "M", reason: "Manifest" }] };
      const fresh = await start(operator, freshPlan, preview(freshPlan).digest);
      const resume = (reader = empty) => step(fresh.id, operator, false, "step", reader);
      assert.match(
        (await step(fresh.id, operator, false, "step", async () => ({ ok: false, status: 400 }))).error,
        /400/,
      );
      await resume();
      assert.equal((await resume()).total, 2);
      await resume(async () => ok(body(record("99", "WK567890", day, "Order processed"))));
      assert.match((await resume()).next, /WK567890/);
      await resume(async () => ok(body(record("99", "WK567890", day, "Order processed"))));
      assert.equal((await resume()).phase, "complete");
      assert.equal((await readReport(fresh.id)).recovered[0].order, "WK567890");
      assert.equal(
        (await prisma.dmpDelivery.findUniqueOrThrow({ where: { referenceId: "99" } })).orderNumber,
        "WK567890",
      );
      assert.equal(await prisma.dmpDelivery.count(), 12);

      // A second morning can discover many more dates than the initial run.
      // Include two appointments on the same order, even beyond the daily report cap.
      const future = (n: number) => new Date(Date.parse(draft.today) + n * 86400000).toISOString().slice(0, 10);
      const appointments = Array.from({ length: 26 }, (_, i) =>
        record(String(1000 + i), "LATER" + Math.min(i, 24), future(i + 2), "Order processed"),
      );
      await prisma.propertyUnit.createMany({
        data: appointments.slice(0, 25).map((r, i) => ({
          lpn: "QA" + i,
          orderNumber: r.customerDetail.custOrdId,
          sku: "ITEM",
          serialNumber: "",
          trackingNumber: "",
          firstSeenAt: new Date(),
          lastSeenAt: new Date(),
          lastAuditId: "fixture",
        })),
        skipDuplicates: true,
      });
      await prisma.dmpDelivery.createMany({
        data: appointments.map((r) => ({
          referenceId: r.referenceId,
          orderNumber: r.customerDetail.custOrdId,
          day: r.deliveryDate,
          outcome: "Order processed",
          syncId: fresh.id,
          checkedAt: new Date(),
          observation: parseDeliveries(body(r), { kind: "date", query: r.deliveryDate })[0],
        })),
      });
      const full = await makePlan(future(1), "morning", 0);
      assert.equal(full.dates.length, 12);
      assert.equal(preview(full).targetedDates, 17);
      assert.equal(full.skippedDates, 0);
      const requests: string[] = [];
      let run = await start(operator, full, preview(full).digest);
      for (let i = 0; !run.finished && i < 60; i++) {
        run = await step(run.id, operator, false, "step", async (lookup) => {
          requests.push(lookup.kind + ":" + lookup.query);
          const matches = appointments.filter((r) =>
            lookup.kind === "date"
              ? r.deliveryDate === lookup.query
              : lookup.kind === "order"
                ? r.customerDetail.custOrdId === lookup.query && r.referenceId !== "1025"
                : r.referenceId === lookup.query,
          );
          return ok(body(...matches));
        });
        assert.equal(run.error, "");
      }
      assert.equal(run.phase, "complete");
      assert.equal(requests.filter((q) => q.startsWith("date:")).length, 12);
      assert.equal(requests.filter((q) => q === "order:LATER24").length, 1);
      assert.ok(requests.includes("id:1025"));
      assert.equal(
        await prisma.dmpDelivery.count({ where: { syncId: run.id, orderNumber: { startsWith: "LATER" } } }),
        26,
      );
      await prisma.propertyUnit.deleteMany({ where: { lastAuditId: "fixture" } });
    } finally {
      await prisma.$disconnect();
    }
  },
);

test(
  "morning plans route only confirmed STH lines away and expand complete MSN bundles",
  { skip: !url },
  async () => {
    assert.equal(url, process.env.DATABASE_URL);
    assert.match(url!, /^postgresql:\/\/\w+@127\.0\.0\.1:55477\/dmp_qa$/);
    assert.ok(!process.env.TEMCO_DEV_MODE);
    const { prisma } = await import("./db/warehouse");
    const { makePlan } = await import("./dmp-plan");
    const { planTargets } = await import("./sth-sync");
    const dispatch = "2099-01-01";
    const a = "AGSH123456",
      b = "ALSHABC123";
    const lines = [
      ["MIX", "MIX-11111111", null],
      ["MIX", a + b + a, null],
      ["DWO", null, "DWO-22222222"],
      ["PART", a + "BAD", null],
      [placeholder, b + a, null],
    ] as const;
    const now = new Date();
    try {
      await prisma.routeManifestSnapshot.create({
        data: {
          manifestDate: dispatch,
          revision: 1,
          contentHash: "routing",
          routeCount: 1,
          stopCount: 1,
          itemCount: lines.length,
          physicalCount: lines.length,
          serviceCount: 0,
          routesJson: [],
          items: {
            create: lines.map(([customerOrderNumber, msnNumber, dwoNumber], rowIndex) => ({
              customerOrderNumber,
              msnNumber,
              dwoNumber,
              rowIndex,
              itemKey: String(rowIndex),
              routeCode: "SH01",
              stopNumber: 1,
              stopType: "",
              serviceType: "",
              clientName: "",
              address: "",
              sku: "ITEM",
              description: "",
              qty: 1,
            })),
          },
        },
      });
      await prisma.propertyUnit.createMany({
        data: [
          ["PHYS", "PHYS-33333333"],
          ["DEVICE", a + b],
        ].map(([orderNumber, trackingNumber]) => ({
          lpn: "ROUTE-" + orderNumber,
          orderNumber,
          trackingNumber,
          sku: "ITEM",
          serialNumber: "",
          firstSeenAt: now,
          lastSeenAt: now,
          lastAuditId: "routing",
        })),
      });
      await prisma.wmsInventoryItem.createMany({
        data: ["ASN", "NEW", "UNKNOWN"].map((orderNumber) => ({
          lpn: "ROUTE-" + orderNumber,
          orderNumber,
          asnOpen: orderNumber === "ASN",
          trackingNumber: orderNumber === "UNKNOWN" ? "OTHER-12345678" : orderNumber + "-44444444",
          status: "Placing",
          vendor: "",
          receivedDate: "",
          sku: "ITEM",
          description: "",
        })),
      });
      const draft = await makePlan(dispatch, "morning", 0);
      const msns = (order: string) => draft.seeds.filter((s) => s.order === order).map((s) => s.msn);
      for (const order of ["ASN", "NEW", "PHYS", "DWO"]) assert.deepEqual(msns(order), []);
      assert.deepEqual(msns("MIX"), [a, b]);
      assert.deepEqual(msns("DEVICE"), [a, b]);
      assert.deepEqual(msns("PART"), [a + "BAD"]);
      assert.deepEqual(msns("UNKNOWN"), [undefined]);
      assert.deepEqual(msns(placeholder), [b, a]);
      const tasks = followUps(draft, []).filter((t) => t.kind === "msn");
      assert.deepEqual(
        tasks.map((t) => t.query),
        [b, a],
      );
      const { targets } = await planTargets({ mode: "morning", dispatch, dates: [dispatch] });
      for (const order of ["ASN", "NEW", "PHYS", "DWO", "MIX"])
        assert.ok(targets.some((t) => t.order === order));
    } finally {
      await prisma.routeManifestSnapshot.deleteMany({
        where: { manifestDate: dispatch, contentHash: "routing" },
      });
      await prisma.propertyUnit.deleteMany({ where: { lastAuditId: "routing" } });
      await prisma.wmsInventoryItem.deleteMany({ where: { lpn: { startsWith: "ROUTE-" } } });
      await prisma.$disconnect();
    }
  },
);

test("sync retains delivery notes and specific cancellation and exchange evidence", () => {
  const row = record("1","A",day,"Order processed");
  Object.assign(row, { deliveryNoteList: [{ deliveryNoteText: "Customer requested exchange" }] });
  Object.assign(row.deliveryDetail.poDetailList[0].lineLevelDetailList[0], {
    lineStatus: "Cancelled", replacementOrderNumber: "B"
  });
  const lookup = parseLookup("order","A")!;
  const [d] = parseDeliveries(body(row),lookup,true);
  assert.equal(d.lines[0].cancelled,true);
  assert.equal(d.lines[0].links?.[0].order,"B");
  assert.deepEqual(d.notes,["Customer requested exchange"]);
  assert.equal(parseDeliveries(body(row),lookup)[0].notes,undefined);
  const unit = { ...plan, seeds:[{order:"A", serial:"OTHER", sku:"FRIDGE", reason:"Physical inventory"}] };
  const result = {...lookup,reason:"check",deliveries:[d]};
  assert.ok(fallbackTasks(unit,[result]).some(t => t.query==="B"));
  assert.equal(report(unit,[result],[]).issues[0].reason,"Serial unconfirmed");
  const missing = job(record("1","A",day,"Order processed",""));
  assert.equal(followUps(unit,[missing])[0].query,"A");
  assert.equal(fallbackTasks(unit,[missing])[0].kind,"id");
});

test("a detail lookup may fill a missing serial without losing a cancellation in the same sync", () => {
  const date = job(record("1","A",day,"Order processed","")).deliveries[0];
  date.lines[0].cancelled = true;
  const detail = job(record("1","A",day,"Order processed","UNIT001")).deliveries[0];
  const enriched = combine(date,detail,true);
  assert.equal(enriched.conflict,false);
  assert.equal(enriched.lines[0].serial,"UNIT001");
  assert.equal(enriched.lines[0].cancelled,true);
  assert.equal(combine(date,detail).lines[0].cancelled,undefined);
  const replacement = job(record("1","A",day,"Order processed","UNIT002")).deliveries[0];
  assert.equal(combine(detail,replacement).conflict,true);
});
