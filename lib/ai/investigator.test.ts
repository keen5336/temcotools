import test from "node:test";
import assert from "node:assert/strict";
import { facts, recommendations, sample } from "./investigator";
import { defaults, selectModel, canRun, policy } from "./policy";
import { prepare, routes } from "./router";
import type { ResultRow } from "../property-reviews";
import type { Delivery } from "../dmp-deliveries";
import { warehouseCalendarDay } from "../pick-waves-manifest-core";

const endpoint = {
  model_id: defaults.model,
  tag: "example",
  safety_retention: false,
  pricing: { prompt: "0.000001", completion: "0.000002" },
  supported_parameters: ["reasoning", "structured_outputs"],
};
const catalog = [{ id: defaults.model, reasoning: { supported_efforts: ["low"] } }];
const list = routes(catalog, [endpoint]);
const reply = (...indexes: number[]) =>
  JSON.stringify({
    items: indexes.map((index) => ({ index, choice: "resolve", explanation: "Verify delivery." })),
  });

test("only strict zero retention endpoints and compatible reasoning are used", () => {
  for (const mismatch of [
    { safety_retention: true },
    { safety_retention: undefined },
    { supported_parameters: ["reasoning"] },
    { pricing: {} },
  ]) {
    assert.equal(routes(catalog, [{ ...endpoint, ...mismatch }]).length, 0);
  }
  assert.equal(
    routes(catalog, [endpoint, { ...endpoint, tag: "example/region", safety_retention: true }]).length,
    0,
  );
  assert.throws(() => selectModel({ ...defaults, effort: "high" }, list));
  assert.throws(() =>
    selectModel({ ...defaults, reconciliation: { ...defaults.reconciliation, model: "other/model" } }, list),
  );
  const route = selectModel(defaults, list);
  const request = JSON.parse(prepare(route, [], 1).body);
  assert.deepEqual(request.provider, {
    only: ["example"],
    allow_fallbacks: false,
    require_parameters: true,
    data_collection: "deny",
    zdr: true,
    max_price: { prompt: 1, completion: 2 },
  });
  assert.equal(request.response_format.json_schema.strict, true);
  assert.equal(request.reasoning.effort, "low");
  assert.equal(canRun(defaults, "user"), false);
  assert.equal(
    canRun({ ...defaults, reconciliation: { ...defaults.reconciliation, managers: false } }, "manager"),
    false,
  );
  assert.equal(canRun({ ...defaults, enabled: false }, "admin"), false);
  assert.equal(policy.safeParse({ ...defaults, monthly: -1 }).success, false);
});
test("only approved facts and signal categories leave the server, including on an exact serial match", () => {
  const row = {
    needsAnswer: true,
    kind: "Appliance",
    orderNumber: "SECRET1",
    serialNumber: "SECRET2",
    sku: "SECRET3",
    lpn: "SECRET4",
    trackingNumber: "SECRET5",
    identity: "SECRET",
    version: "SECRET",
    note: "SECRET",
    issues: [{ topic: "locate", reason: "SECRET", state: "Open" }],
    finding: { action: "candidate", at: "SECRET", note: "SECRET" },
  } as unknown as ResultRow;
  const delivery = {
    day: "2026-02-01",
    order: row.orderNumber,
    outcome: "Delivered",
    notes: ["SECRET"],
    reviewSignals: ["partial shipment", "SECRET"],
    lines: [{ model: row.sku, serial: row.serialNumber, quantity: 1 }],
  } as unknown as Delivery;
  const result = facts(row, [delivery], "2026-02-03", 0);
  assert.doesNotMatch(JSON.stringify(result.evidence), /SECRET/);
  assert.deepEqual(result.evidence.noteSignals, ["partial shipment"]);
  assert.equal(result.evidence.attempts[0].exactSerial, true);
  assert.equal(recommendations(reply(0), [result])[0].choice, "resolve");
  assert.throws(() => facts({ ...row, needsAnswer: false }, [], "", 0));
});
test("invalid batches are rejected and weak evidence cannot resolve", () => {
  for (const s of [undefined, "garbage", reply(), reply(1), reply(0, 1)])
    assert.throws(() => recommendations(s, [sample()]));
  assert.throws(() => recommendations(reply(0, 0), [sample(), sample()]));
  assert.equal(recommendations(reply(0), [sample()])[0].choice, "review");
});

const url = process.env.AI_TEST_DATABASE_URL;
test(
  "isolated ledger enforces roles, version changes, reservations and stale evidence",
  { skip: !url },
  async () => {
    assert.equal(url, "postgresql://postgres@127.0.0.1:55479/ai_qa");
    assert.equal(process.env.DATABASE_URL, url);
    const { prisma } = await import("../db");
    const { execute, current, save, lastRecommendations } = await import("./service");
    const { recordReview, reviewReport } = await import("../property-reviews");
    assert.equal(await prisma.aiRun.count(), 0);
    const actor = { userId: "test", displayName: "Test manager", role: "manager" };
    const admin = { ...actor, role: "admin" };
    const mock = {
      hasKey: () => true,
      models: async () => list,
      complete: async () => ({ tokens: 10, cost: 0.002, content: reply(0) }),
    };
    await assert.rejects(execute(actor, null, [sample()], "base", mock), /disabled/);
    await assert.rejects(execute(admin, null, [sample()], "stale", mock), /settings changed/);
    await assert.rejects(save(actor, "base", defaults), /Administrator/);
    const audit = await prisma.propertyAudit.create({
      data: {
        mode: "walk",
        startedBy: "test",
        finishedAt: new Date(),
        finishedBy: "test",
        sources: { day: warehouseCalendarDay(), inventoryAt: new Date().toISOString() },
        observations: { create: { value: "OTHER", source: "scanner", operatorId: "test" } },
        lines: {
          create: {
            lpn: "LP1",
            sku: "TEST",
            trackingNumber: "MS1",
            serialNumber: "TEST123",
            orderNumber: "TEST1",
            expected: true,
            wmsStatus: "",
            previousSeenAt: new Date(Date.now() - 86400000),
          },
        },
      },
    });
    const id = audit.id;
    await prisma.propertyReviewSnapshot.create({
      data: { auditId: id, receipts: [], staged: [], priorScans: {}, deliveries: {} },
    });
    const read = () => reviewReport(id, "reconciliation");
    const report = await read();
    const row = report.rows.find((r) => r.lpn === "LP1")!;
    const { orderContext } = await import("./order");
    const input = await orderContext(report, row);
    assert.equal(input.evidence.order.warehouse.live, false);
    assert.equal(input.evidence.mayResolve, false);
    const delivery = {
      day: "2026-01-01",
      scheduled: "2026-01-01",
      order: "TEST1",
      id: "PRIVATE",
      notes: ["PRIVATE"],
      events: [],
      reviewSignals: ["location problem", "PRIVATE"],
      outcome: "Missed with attempt",
      lines: [
        { model: "TEST", quantity: 1, serial: "TEST123" },
        { model: "TEST", quantity: 1, serial: "PRIVATE" },
      ],
    } as unknown as Delivery;
    const fresh = await orderContext(report, row, undefined, async () => ({
      appliance: [delivery],
      wms: [
        {
          lpn: "LP1",
          orderNumber: "TEST1",
          sku: "TEST",
          trackingNumber: "MS1",
          status: "Delivered",
          receivedDate: "",
          description: "PRIVATE",
          vendor: "PRIVATE",
        },
      ],
    }));
    assert.equal(fresh.evidence.order.warehouse.selectedLabelFound, true);
    assert.deepEqual(
      fresh.evidence.order.delivery.attempts[0].matchingModel.map((l) => l.serial),
      ["same", "different"],
    );
    assert.equal(fresh.evidence.mayResolve, false);
    assert.doesNotMatch(JSON.stringify(fresh.evidence), /PRIVATE|TEST123|TEST1|LP1|MS1|Delivered/);
    assert.deepEqual(fresh.evidence.noteSignals, ["location problem"]);
    const shipment = await orderContext(report, { ...row, kind: "STH" }, undefined, async () => ({ sth: [] }));
    assert.equal(shipment.evidence.order.delivery.source, "Ship to Home");
    assert.equal(shipment.evidence.order.delivery.found, 0);
    await assert.rejects(execute(actor, id, [input, input], "base", mock), /single item/);
    const result = await execute(actor, id, [input], "base", mock);
    assert.equal(result.items[0].choice, "review");
    assert.equal((await lastRecommendations(id, "base"))[0].version, row.version);
    assert.equal((await read()).reconciliation.remaining, report.reconciliation.remaining);
    await assert.rejects(execute(actor, id, [input], "base", mock), /Another reviewer/);
    const rechecked = await execute(actor, id, [fresh], "base", mock, result.run);
    assert.equal((await lastRecommendations(id, "base"))[0].run, rechecked.run);
    await assert.rejects(execute(actor, id, [fresh], "base", mock, result.run), /Another reviewer/);
    const reviewer = { id: "test", name: "Test", role: "manager" };
    const command = {
      id,
      view: "reconciliation" as const,
      identity: row.identity,
      version: row.version,
      topic: input.evidence.issue,
      choice: "refer" as const,
      tasks: ["dock" as const],
      note: "Check the dock",
      requireCurrent: true,
      findingAt: "",
    };
    await assert.rejects(recordReview({ ...command, findingAt: "stale" }, reviewer), /evidence changed/);
    await recordReview(command, reviewer);
    await assert.rejects(recordReview(command, reviewer), /changed|awaiting/);
    await assert.rejects(
      execute(admin, null, [sample()], "base", {
        ...mock,
        complete: async () => {
          throw Error("network");
        },
      }),
      /network/,
    );
    const uncertain = await prisma.aiRun.findFirstOrThrow({ where: { status: "Unconfirmed" } });
    assert.ok(uncertain.reserved > 0);
    await prisma.aiRevision.create({
      data: { site: uncertain.site, actor: "Test", settings: { ...defaults, monthly: 0.001 } },
    });
    await assert.rejects(execute(actor, id, [input], (await current()).revision, mock), /budget/);
    await save(admin, (await current()).revision, { ...defaults, enabled: false });
    await assert.rejects(execute(actor, id, [input], (await current()).revision, mock), /disabled/);
    await prisma.$disconnect();
  },
);
