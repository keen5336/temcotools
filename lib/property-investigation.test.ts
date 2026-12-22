import test from "node:test";
import assert from "node:assert/strict";
import { parseDeliveries } from "./dmp-deliveries";
import { applianceFinding, investigate, SourceUnavailable } from "./property-investigation";
import type { ResultRow } from "./property-reviews";
import { warehouseCalendarDay } from "./pick-waves-manifest-core";

const day = "2026-12-22";
const row = {
  identity: "one",
  version: "abc",
  kind: "Appliance",
  orderNumber: "TEST1",
  sku: "MODEL",
  trackingNumber: "MS1",
  serialNumber: "SN123456",
  lpn: "LP1",
  previous: "2026-12-18T19:30:00Z",
  observed: "",
  date: "",
  eligible: true,
  history: [],
  needsAnswer: true,
  issues: [{ topic: "locate", state: "Open", reason: "Unaccounted for" }],
} as unknown as ResultRow;

function fixture() {
  return {
    referenceId: "123",
    deliveryDate: "2026-12-21",
    customerDetail: { custOrdId: "TEST1" },
    deliveryDetail: {
      woDetail: { lineLevelDetailList: [{ skuNbr: "174602", modelNbr: "M901" }] },
      poDetailList: [
        {
          msNbr: "MS1",
          lineLevelDetailList: [
            { modelNbr: "MODEL", skuNbr: "1000000001", quantity: 1, serialNbr: "SN123456" },
            { modelNbr: "OTHER", skuNbr: "1000000002", quantity: 1, serialNbr: "SN999999" },
          ],
        },
      ],
    },
    deliveryWindowDetail: {
      orderEvents: [
        {
          orderEventCode: "ARRIVAL",
          orderEventDescription: "At Location",
          orderEventCrtTimeStamp: "12/21/26 01:00 PM",
        },
        {
          orderEventCode: "COMPLETE",
          orderEventDescription: "Delivered with exception",
          orderEventCrtTimeStamp: "12/21/26 01:30 PM",
        },
      ],
    },
    deliveryNoteList: [
      { deliveryNoteText: "Private text" },
      { deliveryNoteText: "EXCEPTION-174602-Private text" },
      {
        deliveryNoteText:
          'More information.{"sku":"174602","statusCode":"EXCEPTION","skuDescription":"Haul Away","comment":"Private text"}',
      },
    ],
  };
}
const body = (d = fixture()) => JSON.stringify([{ completedOrders: [d] }]);
const parse = (d = fixture()) => parseDeliveries(body(d), { kind: "order", query: "TEST1" });
test("only a confirmed service exception can qualify and raw notes never persist", () => {
  const deliveries = parse();
  assert.ok(!JSON.stringify(deliveries).includes("Private"));
  assert.equal(applianceFinding(row, deliveries, day).action, "candidate");
  const d = fixture();
  d.deliveryNoteList.push({ deliveryNoteText: "EXCEPTION-1000000002-Damage" });
  assert.equal(applianceFinding(row, parse(d), day).action, "suggest");
  d.deliveryNoteList.push({ deliveryNoteText: "EXCEPTION-1000000001-Damage" });
  assert.equal(applianceFinding(row, parse(d), day).action, "hold");
  d.deliveryNoteList = [{ deliveryNoteText: "EXCEPTION-174602-Unknown" }];
  assert.equal(applianceFinding(row, parse(d), day).action, "hold");
});
test("later evidence, date conflicts, missing identity, reopened cases and revisits block automatic resolution", () => {
  const deliveries = parse();
  for (const patch of [
    { serialNumber: "" },
    { observed: "2026-12-21T20:00:00Z" },
    { manual: true },
    { history: [{ action: "reopen" }] },
    { marsRequest: "42" },
    { critical: "due" },
    { route: "SH01" },
    { eligible: false },
    { date: "2026-12-24" },
    { previous: "2026-12-22T11:00:00Z" },
  ])
    assert.notEqual(applianceFinding({ ...row, ...patch } as ResultRow, deliveries, day).action, "candidate");
  const d = fixture();
  d.deliveryDate = "2027-01-14";
  assert.match(applianceFinding(row, parse(d), day).note, /Completion recorded 2026-12-21/);
  d.deliveryDetail.poDetailList[0].lineLevelDetailList.forEach((l) => (l.modelNbr = "Revisit"));
  assert.equal(applianceFinding(row, [...deliveries, ...parse(d)], day).action, "hold");
  const dock = fixture();
  dock.deliveryNoteList.push({ deliveryNoteText: "Private text about dock search" });
  assert.match(applianceFinding(row, parse(dock), day).note, /location problem/);
  assert.equal(applianceFinding(row, parse(dock), day).action, "hold");
  const clean = fixture();
  clean.deliveryWindowDetail.orderEvents[1].orderEventDescription = "Delivered";
  clean.deliveryNoteList = [];
  assert.equal(applianceFinding(row, parse(clean), day).action, "candidate");
});
test("one call per order, skip answered items and keep failures separate from other sources", async () => {
  let n = 0,
    s = 0;
  const results = await investigate(
    [
      row,
      { ...row, identity: "two" },
      { ...row, needsAnswer: false },
      { ...row, orderNumber: "BAD" },
      { ...row, orderNumber: "SKIPPED" },
      { ...row, kind: "STH" },
    ],
    day,
    {
      appliance: async (order) => {
        n++;
        if (order === "BAD") throw new SourceUnavailable();
        return body();
      },
      sth: async () => {
        s++;
        throw Error();
      },
    },
    async () => {},
  );
  assert.equal(n, 2);
  assert.equal(s, 1);
  assert.deepEqual(
    results.map((r) => r.action),
    ["candidate", "candidate", "unavailable", "unavailable", "unavailable"],
  );
});

const url = process.env.DELIVERY_TEST_DATABASE_URL;
test(
  "preview leaves progress unchanged, auto resolution is recorded once and reopen wins",
  { skip: !url },
  async () => {
    assert.equal(url, "postgresql://postgres@127.0.0.1:55479/delivery_qa");
    assert.equal(process.env.DATABASE_URL, url);
    const { prisma } = await import("./db/warehouse");
    const { saveChecks } = await import("./property-checks");
    const { recordReview, reviewReport } = await import("./property-reviews");
    const previous = process.env.TEMCO_AUTO_RESOLVE_DELIVERIES;
    try {
      const now = new Date();
      const { id } = await prisma.propertyAudit.create({
        data: {
          sources: { day: warehouseCalendarDay(), inventoryAt: now.toISOString() },
          startedBy: "qa",
          mode: "walk",
          finishedAt: now,
          finishedBy: "qa",
          observations: { create: { value: "OTHER", source: "scanner", operatorId: "qa" } },
          lines: {
            create: {
              lpn: row.lpn,
              sku: row.sku,
              trackingNumber: row.trackingNumber,
              serialNumber: row.serialNumber,
              orderNumber: row.orderNumber,
              expected: true,
              wmsStatus: "",
              previousSeenAt: new Date(row.previous),
            },
          },
        },
      });
      await prisma.propertyReviewSnapshot.create({
        data: { auditId: id, receipts: [], staged: [], priorScans: {}, deliveries: {} },
      });
      const read = () => reviewReport(id, "reconciliation");
      const unit = async () => (await read()).rows.find((r) => r.lpn === row.lpn)!;
      const before = await unit();
      const owner = { userId: "qa", sessionId: "qa" };
      const start = new Date();
      const checks = await investigate(
        [before],
        day,
        { appliance: async () => body(), sth: async () => null },
        async () => {},
      );
      assert.equal(checks[0].action, "candidate");
      delete process.env.TEMCO_AUTO_RESOLVE_DELIVERIES;
      await saveChecks(id, checks, owner, start);
      const preview = await unit();
      assert.equal(preview.needsAnswer, true);
      assert.equal(preview.version, before.version);
      assert.equal(preview.finding?.action, "candidate");
      const { createElement } = await import("react");
      const { renderToStaticMarkup } = await import("react-dom/server");
      const { default: AuditResults } = await import("../components/inventory/AuditResults");
      const render = async (manager: boolean) =>
        renderToStaticMarkup(
          createElement(AuditResults, { initial: await read(), manager, reconcile: true }),
        );
      const markup = await render(true);
      for (const label of [
        "Only haul-away",
        "Accept resolution",
        "Check open orders",
        "Preview only",
        "Review suggestions",
        "Automatically resolved",
      ])
        assert.ok(markup.includes(label), label);
      assert.doesNotMatch(await render(false), /Accept resolution|Check open orders/);
      await assert.rejects(
        recordReview(
          {
            id,
            identity: before.identity,
            version: before.version,
            topic: "locate",
            view: "reconciliation",
            choice: "resolve",
            note: "Stale",
            findingAt: "2000-01-01T00:00:00Z",
          },
          { role: "manager", id: "qa", name: "Reviewer" },
        ),
        /evidence changed/,
      );
      process.env.TEMCO_AUTO_RESOLVE_DELIVERIES = "true";
      await saveChecks(id, checks, owner, new Date(Date.now() + 1));
      await saveChecks(id, checks, owner, new Date());
      const resolved = await unit();
      assert.equal(resolved.autoResolved, true);
      assert.equal(resolved.needsAnswer, false);
      assert.equal(resolved.history.length, 1);
      assert.match(resolved.history[0].note, /174602/);
      await recordReview(
        {
          id,
          identity: resolved.identity,
          version: resolved.version,
          topic: "locate",
          choice: "reopen",
          view: "reconciliation",
          note: "Check dock",
        },
        { role: "manager", id: "qa", name: "Reviewer" },
      );
      await saveChecks(id, checks, owner, new Date());
      const reopened = await unit();
      assert.equal(reopened.autoResolved, false);
      assert.equal(reopened.needsAnswer, true);
      assert.equal(applianceFinding(reopened, parse(), day).action, "hold");
    } finally {
      if (previous === undefined) delete process.env.TEMCO_AUTO_RESOLVE_DELIVERIES;
      else process.env.TEMCO_AUTO_RESOLVE_DELIVERIES = previous;
      await prisma.$disconnect();
    }
  },
);
