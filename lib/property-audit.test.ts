import { completeFinalsSyncs } from "./finals-test-fixture";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";

import { sthPlan } from "./sth";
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
    const { getLpnPutAwayFromInventory } = await import("./wms-inventory");
    const received = await getLpnPutAwayFromInventory("2026-11-01");
    assert.deepEqual(received.rows.map(r=>r.lpn), ["LPN1"]);
    assert.deepEqual(received.counts, { received: 2, staging: 0, putAway: 0, other: 1, remaining: 1 });
    assert.deepEqual(received.availableDates, [{ date: "2026-11-01", count: 2 }]);
    assert.equal(received.manifest, null);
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
    const { dailyCycle } = await import("./daily-cycle");
    const { previewFinalsReport, createFinalsReport, scanFinalsReport, toggleFinalsItemManual, updateFinalsReport } =
      await import("./finals");
    const { dailyProgressDay } = await import("./daily-history");
    const dailyHistory = async (input: string, today: string) => (await dailyProgressDay(input, today))?.history;
    const { offsetDay } = await import("./warehouse-days");
    const { closeRequest,finishDay,reopenDay } = await import("./daily-close");
    const { dailyStages, stageAction, nextStage } = await import("./daily-stages");
    const empty = await dailyCycle();
    assert.deepEqual(dailyStages(empty).map(s=>s.percent),[0,0,0,0,0]);
    assert.equal(stageAction(empty,empty.phases[0]).href,"/tools/inventory");
    assert.deepEqual(empty.phases.map(p => p.name), ["Morning audit", "Reconciliation", "Receiving", "Finals", "Parts"]);
    assert.equal(empty.done, 0);
    const completeRequest = closeRequest.parse({day:empty.day,revision:0,confirmedEarly:false});
    const earlyRequest = {...completeRequest, confirmedEarly:true};
    await assert.rejects(finishDay(earlyRequest,actor),/Administrator/);
    const closer = await prisma.user.create({data:{username:"supervisor",displayName:"Shift lead",role:"admin",pinHash:"unused"}});
    await assert.rejects(finishDay({...earlyRequest,day:offsetDay(empty.day,-1)},closer.id),/changed/);
    await assert.rejects(finishDay(completeRequest,closer.id),/confirm closing early/);
    assert.equal(await prisma.dailyClosure.count(),0);
    assert.equal(nextStage(empty)?.id,"audit");
    assert.equal(empty.dispatch, dispatch);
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
        createdByUserId: actor,
        routeCount: 1,
        stopCount: 1,
        itemCount: 1,
        physicalCount: 1,
        serviceCount: 0,
        addedCount: 0,
        removedCount: 0,
        movedCount: 0,
        changedCount: 0,
        routesJson: [{ routeCode: "SH01", driverName: "Fixture", totalDistance: 123 }],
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
    await prisma.routeManifestItem.create({ data: {
      snapshotId: manifest.id, rowIndex: 1, routeCode: "SH01", stopNumber: 1, stopType: "", serviceType: "",
      customerOrderNumber: "ORDER1", clientName: "", address: "", sku: "932694", description: "M925 Washer hoses",
      qty: 3, itemKey: "hose", isServiceOrAccessory: true,
    } });
    const { reservePropertyLabel, finishPropertyLabel, previewPropertyLabel } = await import(
      "./property-label-jobs"
    );
    const printer = await prisma.labelPrinter.create({
      data: { name: "Simulated", endpoint: "https://printer.invalid" },
    });
    const printerId = printer.id;
    await prisma.stagingLaneRule.create({ data: { lane: "STG-9-A", door: 9, letter: "A" } });
    const plan = await makePlan(dispatch, "morning", 25);
    assert.ok(plan.seeds.some((s) => s.order === "ORDER2" && s.reason === "Physical inventory"));
    assert.equal((await previewAudit(dispatch)).dmpReady, false);
    const other = await prisma.dmpSync.create({
      data: { userId: actor, phase: "limited", plan: { ...plan, dispatch: plan.today, skippedDates: 16 }, deferred: [], finishedAt: new Date() },
    });
    const mismatch = await previewAudit(dispatch);
    assert.equal(mismatch.ready, false);
    assert.ok(mismatch.dmpMessage.includes(plan.today + " (partial)"));
    assert.ok(mismatch.dmpMessage.includes("Morning sync for " + dispatch));
    await prisma.dmpSync.delete({where:{id:other.id}});
    const dmp = await prisma.dmpSync.create({
      data: { userId: actor, phase: "limited", plan, deferred: [], finishedAt: new Date() },
    });
    assert.equal((await previewAudit(dispatch)).dmpReady, false);
    assert.match((await previewAudit(dispatch)).dmpMessage, /Partial sync/);
    await prisma.dmpSync.update({ where: { id: dmp.id }, data: { phase: "complete" } });
    const delivery = {
      id: "d",
      order: "ORDER2",
      day: dispatch,
      scheduled: dispatch,
      proposed: "",
      outcome: "Order processed",
      events: [],
      conflict: false,
      lines: [{ id: "1", number: "1", sku: "ITEM2", model: "ITEM2", quantity: 1, serial: "1234562", msn: "" }],
    };
    await prisma.dmpDelivery.create({
      data: {
        referenceId: "d",
        orderNumber: "ORDER2",
        day: dispatch,
        outcome: delivery.outcome,
        observation: delivery,
        syncId: dmp.id,
        checkedAt: new Date(),
      },
    });
    const missing = await previewAudit(dispatch);
    assert.ok(!missing.ready && !missing.sthReady && !missing.inventoryReady);
    await assert.rejects(beginAudit(dispatch, missing.digest, actor));
    await prisma.wmsInventorySync.update({ where: { id: inv.id }, data: { asnSummary: { shipments: 0 } } });
    const dates = sthPlan(dispatch, "morning", plan.today).dates;
    const returnSample = { orderNumber: "OTHER", msNumber: "MS1", requestNumber: "123", modelNumber: "ITEM2",
      serialNumber: "1234562", returnStatus: "NOT SHIPPED", requested: plan.today, reasonCode: "CANCELLATION", vendorRaNumber: "" };
    const state = { mars: { batchId:"first", at:new Date().toISOString(), rows:[returnSample] }, dates, dayIndex: dates.length, pages: dates.length, page: 1, error: "", targets: [], rows: [] };
    const sth = await prisma.sthSync.create({
      data: { userId: actor, mode: "date", dispatch, phase: "complete", finishedAt: new Date(), state },
    });
    assert.equal((await previewAudit(dispatch)).sthReady, false);
    const updateSth = async (data: import("@prisma/client").Prisma.SthSyncUpdateInput) => {
      await prisma.sthSync.update({ where: { id: sth.id }, data });
      return previewAudit(dispatch);
    };
    assert.equal((await updateSth({ mode: "mars" })).sthReady, false);
    assert.equal((await dailyCycle()).phases[0].steps.find(step => step.name === "STH / MARS")?.done, false);
    assert.equal((await updateSth({ mode: "morning", dispatch: plan.today })).sthReady, false);
    assert.equal((await updateSth({ dispatch, startedAt: new Date(0) })).sthReady, false);
    assert.equal((await updateSth({ startedAt: new Date(), phase: "details", finishedAt: null })).sthReady, false);
    assert.equal((await updateSth({ phase: "cancelled", finishedAt: new Date() })).sthReady, false);
    assert.equal((await updateSth({ phase: "complete", state: { ...state, rejected: [{ order: "X", status: 400 }] } })).sthReady, false);
    assert.equal((await updateSth({ state: { ...state, rows: [{}] } })).sthReady, false);
    assert.equal((await updateSth({state:{...state,mars:null}})).sthReady, false);
    const unmatched = await updateSth({ state: {
      ...state, orders: ["WN999"], orderIndex: 1, targets: [{ order: "WN999", work: "WN999-12345678" }],
    } });
    assert.ok(unmatched.ready);
    assert.equal(unmatched.sources.sthUnmatched, 1);
    const stale = await updateSth({ state });
    assert.ok(stale.ready);
    const review = await updateSth({ revision: { increment: 1 } });
    await assert.rejects(beginAudit(dispatch, stale.digest, actor));
    assert.equal(review.sources.sthId, sth.id);
    assert.ok(review.ready);
    assert.equal(review.dmpMessage, "");
    await assert.rejects(beginAudit(dispatch, "changed", actor));
    const {recordReview,reviewReport}=await import("./property-reviews");
    const {previewRecovery, recoverWave, recoveryChoices} = await import("./property-recovery");
    await prisma.stagingLaneRule.update({where:{lane:"STG-9-A"},data:{blocked:true}});
    const blocked = await previewAudit(dispatch);
    assert.equal(blocked.stagingReady,false);
    assert.equal(blocked.ready,false);
    await assert.rejects(beginAudit(dispatch, review.digest, actor));
    await prisma.stagingLaneRule.update({where:{lane:"STG-9-A"},data:{blocked:false}});
    // Finals also loads the other configured doors. Keep the pick in the
    // employee zone throughout both counts, even when higher doors appear.
    await prisma.stagingLaneConfig.update({ where: { id: "default" }, data: { doorZones: { 9: "ic" } } });
    assert.equal((await previewAudit(dispatch)).stagingReady, false);
    await prisma.stagingLaneConfig.update({
      where: { id: "default" },
      data: { doorZones: { 9: "employee", 10: "ic", 11: "ic", 12: "ic" } },
    });
    const putAway = await getLpnPutAwayFromInventory();
    assert.equal(putAway.dispatchDate, dispatch);
    assert.equal(putAway.manifest?.revision, manifest.revision);
    assert.ok(putAway.manifest?.items.length);
    assert.ok(putAway.manifest.items.every(i => !i.isServiceOrAccessory));
    const prepared = await dailyCycle();
    assert.equal(prepared.phases[0].steps[1].detail, "Fixture");
    assert.equal(prepared.done, 6);
    assert.equal(stageAction(prepared,prepared.phases[0]).label,"Begin audit");
    assert.equal(prepared.phases[0].steps.find(step => step.name === "Appliance DMP")?.detail, "Fixture");
    const id = await beginAudit(dispatch, review.digest, actor);
    assert.equal((await getLpnPutAwayFromInventory()).dispatchSource, "audit");
    const manualDispatch = await getLpnPutAwayFromInventory(undefined, offsetDay(dispatch, 1));
    assert.equal(manualDispatch.dispatchDate, offsetDay(dispatch, 1));
    assert.equal(manualDispatch.dispatchSource, "manual");
    assert.equal((await getLpnPutAwayFromInventory()).dispatchDate, dispatch);
    await assert.rejects(createFinalsReport({ userId: actor, dispatchDate: dispatch }), /Finish scanning/);
    const started = await dailyCycle();
    assert.equal(started.done, 7);
    await assert.rejects(finishDay(earlyRequest,closer.id),/open count/);
    assert.equal(await prisma.dailyClosure.count(),0);
    const openAtClose = await finishDay({...earlyRequest,openCount:{id,count:0,finish:false,explanation:""}},closer.id);
    assert.equal(openAtClose.live?.closed,false);
    assert.equal(openAtClose.closure?.reason,"");
    assert.equal((await prisma.propertyAudit.findUniqueOrThrow({where:{id}})).active,"warehouse");
    const reopen = {day:started.day,revision:openAtClose.revision,reopen:true as const};
    await assert.rejects(reopenDay(reopen,actor),/Administrator/);
    await assert.rejects(reopenDay({...reopen,day:offsetDay(started.day,-1)},closer.id),/changed/);
    await reopenDay(reopen,closer.id);
    await assert.rejects(finishDay(earlyRequest,closer.id),/changed/);
    const signOff = await prisma.dailyClosure.findUniqueOrThrow({where:{id:reopen.revision}});
    assert.equal(signOff.reopenedBy,closer.id);
    assert.ok(signOff.reopenedAt);
    assert.equal((await dailyCycle()).closure,null);
    assert.equal((await dailyProgressDay("today",started.day))?.history,null);
    assert.equal((await dailyCycle()).openCount?.id,id);
    assert.ok(stageAction(started,started.phases[0]).href.includes(id));
    assert.equal(stageAction(started,started.phases[4]).label,"Continue scanning");
    assert.equal(started.live?.count, 0);
    const open = await previewAudit(dispatch);
    assert.equal(open.openId, id);
    assert.ok(open.stagingReady && open.inventoryReady && open.dmpReady && open.sthReady && !open.ready);
    const firstReview=await reviewReport(id);
    const reviewer = { id: actor, name: "Test manager", role: "manager" };
    const operator = { ...reviewer, role: "user" };
    const skip = (row: { identity: string; version: string }) => ({
      id, identity: row.identity, version: row.version, topic: "unit", choice: "no_action" as const, note: "",
    });
    assert.equal(firstReview.reconciliation.complete, false);
    await assert.rejects(recordReview(skip(firstReview.rows[0]), reviewer), /Finish scanning/);
    assert.ok(firstReview.rows.find(r=>r.lpn==="LPN2")?.critical);
    assert.equal(firstReview.rows.find(r=>r.lpn==="LPN3"),undefined);
    // A later receipt cannot change the expectation for an earlier count.
    await prisma.wmsInventoryItem.update({where:{lpn:"LPN3"},data:{asnOnly:false,reportPending:false}});
    assert.equal((await reviewReport(id)).rows.find(r=>r.lpn==="LPN3"),undefined);
    await prisma.wmsInventoryItem.update({where:{lpn:"LPN3"},data:{asnOnly:true,reportPending:true}});
    await assert.rejects(beginAudit(dispatch, review.digest, actor));
    const record = (value: string, operationId = randomUUID(), user = actor) =>
      observe({ value, operationId, source: "scanner", id }, user);
    const op = randomUUID();
    const first = await record("LPN1", op);
    assert.equal(first.line?.route, "SH01");
    assert.equal(first.line?.labelKind, "pick");
    const auto = { lpn: "LPN1", auditId: id, observationId: op };
    const preview = await previewPropertyLabel({ lpn: auto.lpn }, actor);
    assert.equal(preview.data.lane, "STG-9-A");
    const sample = await reservePropertyLabel({ lpn: auto.lpn }, actor, {
      printerId,
      revision: preview.revision,
      selection: { test: true, kind: "mars", date: "", lane: "" },
    });
    assert.ok(sample.id);
    await finishPropertyLabel(sample.id, actor, "sent");
    await assert.rejects(reservePropertyLabel(auto, "other", { printerId }));
    const tickets = await Promise.all([1, 2].map(() => reservePropertyLabel(auto, actor, { printerId })));
    assert.equal(tickets.filter((t) => t.id).length, 1);
    const ticket = tickets.find((t) => t.id)!;
    assert.match(ticket.zpl!, /\^FD>:LPN1/);
    await assert.rejects(finishPropertyLabel(ticket.id!, "other", "sent"));
    await finishPropertyLabel(ticket.id!, actor, "sent");
    await assert.rejects(
      reservePropertyLabel({ lpn: auto.lpn }, actor, {
        printerId,
        revision: preview.revision,
        selection: { test: false, kind: "pick", date: "", lane: "" },
      }),
    );
    assert.equal((await record("LPN1", op)).observation.id, first.observation.id);
    await assert.rejects(record("OTHER", op));
    assert.equal((await record("LPN1")).duplicate, true);
    await assert.rejects(cancelEmpty(id, actor));
    await Promise.all([record("LPN3"), record("LPN3", randomUUID(), "actor-2")]);
    assert.equal((await record("OTHER")).line, null);
    await auditNote(id, "LPN2", "Check route");
    await assert.rejects(finishAudit(id, actor, 3, ""));
    await assert.rejects(finishAudit(id, actor, 0, "Stale screen"), /Refresh/);
    const ongoing = await dailyCycle();
    assert.equal(ongoing.percent, 58);
    assert.equal(ongoing.live?.count, 5);
    assert.deepEqual(ongoing.live?.operators, ["Fixture", "Operator unavailable"]);
    await finishAudit(id, actor, 5, "Test");
    const finished = await dailyCycle();
    assert.equal(finished.live?.closed, true);
    assert.equal(finished.percent, 67);
    assert.equal(finished.next.href, "/tools/reconciliation?id=" + id);
    const {worklist,recordWork}=await import("./property-work");
    const physical=()=>reviewReport(id,"reconciliation");
    const checklist=await physical();
    assert.ok(!checklist.rows.some(r=>r.issues.some(i=>["age","stage","date","mars"].includes(i.topic))));
    const dockJob=async()=> (await worklist()).tasks.find(t=>t.lpn==="LPN2" && t.topic==="dock")!;
    const dock=await dockJob();
    assert.equal(dock.state,"Open");
    const assignment={id:dock.id,version:dock.version,choice:"plan" as const,owner:"Receiving",due:"2025-02-03",priority:"High" as const,note:"Check behind staging"};
    await assert.rejects(recordWork(assignment,operator),/Manager/);
    await recordWork(assignment,reviewer);
    await assert.rejects(recordWork(assignment,reviewer),/changed/);
    assert.ok((await dockJob()).overdue);
    assert.equal((await dockJob()).owner,"Receiving");
    assert.deepEqual((await physical()).reconciliation,checklist.reconciliation);
    const results = await reviewReport(id);
    const critical = results.rows.find(r => r.lpn === "LPN2")!;
    assert.ok(critical.critical && critical.needsAnswer);
    assert.equal(results.reconciliation.remaining, results.rows.filter(r => r.needsAnswer).length);
    await assert.rejects(recordReview(skip(critical), operator), /Manager/);
    await assert.rejects(recordReview({ ...skip(critical), topic: "mars" }, reviewer), /current/);
    await recordReview({ ...skip(critical), choice: "note", note: "Investigating" }, reviewer);
    await assert.rejects(recordReview(skip(critical), reviewer), /changed/);
    const withNote = await reviewReport(id);
    assert.deepEqual(withNote.reconciliation, results.reconciliation);
    // A note is not a resolution. Closing a physical discrepancy needs no
    // second note and retires the implicit dock check without a handoff.
    const noted = (await physical()).rows.find(r => r.lpn === "LPN2")!;
    const resolve = { ...skip(noted), view: "reconciliation" as const, choice: "resolve" as const, topic: "critical" };
    await assert.rejects(recordReview(resolve, operator), /Manager/);
    await assert.rejects(recordReview({ ...resolve, choice: "note", topic: "unit" }, reviewer), /note/);
    await recordReview(resolve, reviewer);
    await assert.rejects(recordReview(resolve, reviewer), /changed/);
    const afterResolve = await physical();
    const resolvedUnit = afterResolve.rows.find(r => r.identity === noted.identity)!;
    assert.equal(afterResolve.reconciliation.remaining, withNote.reconciliation.remaining - 1);
    assert.equal(resolvedUnit.needsAnswer, false);
    assert.equal(resolvedUnit.noAction, false);
    assert.equal(resolvedUnit.observed, noted.observed);
    assert.equal(resolvedUnit.issues.find(i => i.topic === "critical")?.state, "Resolved");
    assert.equal(resolvedUnit.history[0].action, "resolve");
    assert.equal(resolvedUnit.history[0].actorName, reviewer.name);
    assert.equal(resolvedUnit.history[0].note, "");
    assert.deepEqual(resolvedUnit.history[0].tasks, []);
    assert.equal(resolvedUnit.history[1].note, "Investigating");
    assert.equal(await dockJob(), undefined);
    await recordReview({ ...resolve, version: resolvedUnit.version, choice: "reopen", note: "Check again" }, reviewer);
    assert.equal((await physical()).reconciliation.remaining, withNote.reconciliation.remaining);
    const unknown = withNote.rows.find(r => r.kind === "Unknown")!;
    await recordReview({ ...skip(unknown), choice: "resolve", topic: "unknown", note: "Identified" }, reviewer);
    const resolved = await reviewReport(id);
    assert.equal(resolved.reconciliation.remaining, withNote.reconciliation.remaining - 1);
    const identified = resolved.rows.find(r => r.identity === unknown.identity)!;
    await assert.rejects(recordReview(skip(identified), reviewer), /current/);
    await recordReview({ ...skip(identified), choice: "reopen", topic: "unknown", note: "Verify" }, reviewer);
    const reopened = await reviewReport(id);
    assert.equal(reopened.reconciliation.remaining, withNote.reconciliation.remaining);
    for (const row of reopened.rows.filter(r => r.needsAnswer)) {
      await recordReview(skip(row), reviewer);
    }
    const checked = await reviewReport(id);
    const answered = checked.rows.find(r => r.lpn === "LPN2")!;
    assert.ok(checked.reconciliation.complete && answered.noAction && !answered.needsAnswer);
    assert.deepEqual(checked.reconciliation.reviewers, ["Test manager"]);
    assert.ok(answered.issues.some(i => i.topic === "critical" && i.state === "Open"));
    assert.equal(answered.history[0].until, "");
    assert.equal((await dockJob()).state,"Open");
    assert.equal((await dailyCycle()).percent, 75);
    assert.ok((await dailyCycle()).phases[3].checks!.every(c => !c.done));
    await assert.rejects(createFinalsReport({ userId: actor, dispatchDate: dispatch }), /Refresh/);
    const fresh = await prisma.wmsInventorySync.create({ data: { ...inv, id: undefined, createdAt: new Date(), asnSummary: { shipments: 0 } } });
    const reload = await prisma.routeManifestSnapshot.update({
      where: { id: manifest.id }, data: { lastLoadedAt: new Date() },
    });
    const partialReady = await previewFinalsReport(dispatch);
    assert.ok(partialReady.readiness.inventoryReady && partialReady.readiness.manifestReady);
    assert.ok(!partialReady.readiness.dmpReady && !partialReady.readiness.sthReady);
    const runs = await completeFinalsSyncs(prisma, actor, dispatch);
    assert.equal((await dailyCycle()).next.label, "Generate Final");
    const incoming = { lpn: "INBOUND", orderNumber: "ORDERX", sku: "SKU", trackingNumber: "",
      vendor: "", description: "", status: "Inbound", receivedDate: "" };
    const truck = { ...incoming, shipmentImportUid: 123, eta: plan.today, received: false, expected: 1,
      cancelled: 0, overages: 0, shipmentStatus: "In Transit", carrier: "WMS" };
    await prisma.wmsInventoryItem.create({ data: { ...incoming, asnOpen: true, asnOnly: true, asn: truck } });
    const unloading = await dailyCycle();
    assert.equal(unloading.total, 12);
    assert.equal(unloading.phases[2].receiving?.expected, 1);
    assert.equal(unloading.phases[2].steps[0].done, false);
    assert.equal(unloading.next.label, "Generate Final");
    const final = (await createFinalsReport({ userId: actor, dispatchDate: dispatch })).report;
    assert.equal((await dailyCycle()).percent, 75);
    assert.equal((await dailyCycle()).phases[4].steps[0].done, false);
    const { getParts, recordPart } = await import("./parts");
    const bin = (await getParts(final.id)).bins[0];
    assert.equal(bin.lines[0].expected, 3);
    const part = { id: final.id, route: "SH01", code: "M925", version: 0, amendmentCount: 0,
      expected: 3, placed: 2, note: "Only two available", method: "scanner" as const };
    await assert.rejects(recordPart({ ...part, note: "   " }, actor), /Explain/);
    await assert.rejects(recordPart({ ...part, placed: 4 }, actor), /exceeds/);
    await assert.rejects(recordPart({ ...part, route: "SH02" }, actor), /changed/);
    await assert.rejects(recordPart({ ...part, expected: 2 }, actor), /changed/);
    await assert.rejects(recordPart({ ...part, amendmentCount: 1 }, actor), /changed/);
    const second = await prisma.user.create({ data: { username: "qa2", displayName: "Second", pinHash: "unused" } });
    const races = await Promise.allSettled([recordPart(part, actor), recordPart(part, second.id)]);
    assert.match(races.find(r => r.status === "rejected")!.reason.message, /changed/);
    assert.equal(races.filter(r => r.status === "fulfilled").length, 1);
    const packed = await getParts(final.id);
    assert.equal(packed.complete, 1);
    assert.equal(packed.shortages, 1);
    assert.equal(packed.bins[0].lines[0].confirmation?.note, part.note);
    assert.equal((await dailyCycle()).percent, 83);
    assert.match((await dailyCycle()).phases[4].steps[0].detail, /1 short/);
    assert.equal((await dailyCycle()).finals?.finalized, 0);
    const reopenedBin = await recordPart({ ...part, version: packed.bins[0].lines[0].version, placed: null }, actor);
    assert.equal(reopenedBin.complete, 0);
    await assert.rejects(recordPart(part, actor), /changed/);
    const corrected = await recordPart({ ...part, version: reopenedBin.bins[0].lines[0].version, placed: 3 }, actor);
    assert.equal(corrected.shortages, 0);
    assert.equal(corrected.bins[0].lines[0].confirmation?.by, "Fixture");
    assert.equal(await prisma.partsEvent.count({ where: {reportId:final.id} }), 3);
    assert.equal((await dailyCycle()).finals?.total, 1);
    await scanFinalsReport({ id: final.id, userId: actor, scannedValue: "LPN1" });
    await prisma.routeManifestSnapshot.update({ where: { id: manifest.id }, data: { lastLoadedAt: manifest.lastLoadedAt } });
    assert.equal((await dailyCycle()).percent, 92);
    await prisma.wmsInventoryItem.update({ where: { lpn: incoming.lpn }, data: {
      asnOpen: false, asnOnly: false, receivedDate: plan.today,
    } });
    const done = await dailyCycle();
    assert.equal(done.phases[2].receiving?.received, 1);
    await prisma.wmsInventoryItem.delete({ where: { lpn: incoming.lpn } });
    assert.equal(done.percent, 100);
    assert.equal(nextStage(done),null);
    const fullClose = await finishDay({...completeRequest,revision:done.revision},closer.id);
    assert.equal(fullClose.closure?.by,"Shift lead");
    assert.equal(fullClose.closure?.reason,"");
    assert.equal((await dailyCycle()).percent,100);
    await assert.rejects(reopenDay(reopen,closer.id),/changed/);
    await reopenDay({...reopen,revision:fullClose.revision},closer.id);
    assert.equal((await dailyCycle()).percent,100);
    assert.deepEqual(dailyStages(done).map(s=>s.percent),[100,100,100,100,100]);
    assert.ok(stageAction(done,done.phases[0]).href.includes("results=1"));
    assert.ok(stageAction(done,done.phases[4]).href.includes(final.id));
    const tomorrow = offsetDay(plan.today, 1);
    const pastDay = await dailyHistory(plan.today, tomorrow);
    assert.equal(pastDay?.cycle.live?.count, done.live?.count);
    assert.equal(pastDay?.cycle.finals?.finalized, 1);
    assert.equal(pastDay?.cycle.parts?.complete, done.parts?.complete);
    assert.equal(pastDay?.cycle.phases[2].receiving?.current, false);
    assert.equal(pastDay?.cycle.done, done.done - 1);
    const priorDay = await dailyHistory(offsetDay(plan.today, -1), tomorrow);
    assert.equal(priorDay?.cycle.done, 0);
    assert.equal(priorDay?.cycle.live, null);
    assert.equal(priorDay?.cycle.finals, null);
    assert.equal(priorDay?.cycle.phases[3].checks?.length, 0);
    for (const input of [undefined, "today", plan.today]) {
      const view = await dailyProgressDay(input, plan.today);
      assert.equal(view?.day, plan.today);
      assert.equal(view?.history, null);
      assert.equal(view?.dates.at(-1)?.date, plan.today);
    }
    const lastCount = await dailyProgressDay("history", tomorrow);
    assert.equal(lastCount?.history?.cycle.day, plan.today);
    assert.equal(lastCount?.dates.at(-1)?.date, tomorrow);
    assert.equal(lastCount?.dates.length, 7);
    assert.equal(done.phases[3].checks![0].at, reload.lastLoadedAt!.toISOString());
    assert.equal(done.finals?.finalized, 1);
    await toggleFinalsItemManual({ id: final.id, userId: actor, itemId: final.items[0].id, finalized: false });
    assert.equal((await dailyCycle()).percent, 92);
    await updateFinalsReport({ id: final.id, archived: true });
    assert.equal((await dailyCycle()).finals, null);
    assert.equal((await dailyHistory(plan.today, tomorrow))?.cycle.archived, true);
    await assert.rejects(recordPart(part, actor), /archived/);
    await prisma.dmpSync.delete({ where: { id: runs.dmp.id } });
    await prisma.sthSync.delete({ where: { id: runs.sth.id } });
    await prisma.wmsInventorySync.delete({ where: { id: fresh.id } });
    await recordReview({ ...skip(answered), choice: "undo_no_action" }, reviewer);
    assert.equal((await dailyCycle()).reconciliation?.answered, checked.reconciliation.total - 1);
    assert.equal(finished.phases[0].steps.at(-1)?.detail, "Fixture");
    await assert.rejects(record("LPN2"));
    assert.equal((await auditDetail(id)).lines.find((l) => l.lpn === "LPN2")?.note, "Check route");
    assert.ok((await auditHome()).units.find((u) => u.lpn === "LPN2")?.unverifiedSince);
    const asn = { lpn: "LPN2", orderNumber: "ORDER2", sku: "ITEM2", serialNumber: "1234562", appointmentDate: dispatch };
    await prisma.wmsInventoryItem.update({ where: { lpn: "LPN2" }, data: { asn } });
    const again = await beginAudit(dispatch, (await previewAudit(dispatch)).digest, actor);
    assert.equal((await auditDetail(again)).lines.filter((l) => l.expected).length, 3);
    assert.equal((await previewPropertyLabel({ lpn: auto.lpn, auditId: again }, actor)).suggested, "pick");
    const observationId = randomUUID();
    const firstDated = await observe({ value: "LPN2", operationId: observationId, source: "manual", id: again }, actor);
    // First DMP date is already on the receiving sticker. No replacement is needed.
    assert.equal(firstDated.line?.labelKind, "standard");
    const unchanged = await reservePropertyLabel({ lpn: "LPN2", auditId: again, observationId }, actor, { printerId });
    assert.equal(unchanged.id, undefined);
    assert.match(unchanged.message, /Receiving label matches/);
    assert.equal(
      (await prisma.propertyUnit.findUniqueOrThrow({ where: { lpn: "LPN2" } })).lastDeliveryDate,
      dispatch,
    );
    const reviewed = {...earlyRequest, revision:fullClose.revision, openCount:{id:again,count:1,finish:true,explanation:""}};
    await assert.rejects(finishDay({...reviewed,openCount:{...reviewed.openCount,count:0}},closer.id),/latest scans/);
    assert.ok((await auditDetail(again)).active);
    const finishedTogether = await finishDay(reviewed,closer.id);
    assert.equal(finishedTogether.openCount,null);
    assert.equal(finishedTogether.live?.count,1);
    assert.equal(finishedTogether.live?.closed,true);
    await reopenDay({...reopen,revision:finishedTogether.revision},closer.id);
    assert.equal((await auditDetail(again)).observations[0].id,observationId);
    assert.equal((await dailyCycle()).live?.closed,true);
    assert.equal(nextStage(await dailyCycle())?.id,"reconciliation");
    assert.ok((await dailyCycle()).next.href.includes(id));
    const previous = await reviewReport(id);
    const stillOpen = previous.rows.find(r => r.lpn === "LPN2")!;
    assert.equal(stillOpen.needsAnswer, true);
    assert.equal(previous.editable, false);
    await recordReview(skip(stillOpen), reviewer);
    assert.equal((await reviewReport(id)).reconciliation.complete, true);
    const repeat = await reviewReport(again);
    assert.ok(repeat.rows.every(r => !r.noAction && !r.history.some(h => h.action === "no_action")));
    assert.ok(repeat.reconciliation.remaining > 0);
    assert.ok((await dailyCycle()).next.href.includes(again));
    // Hand off a closed, earlier count while the newer checklist remains independent.
    const missingUnit=async()=>(await physical()).rows.find(r=>r.lpn==="LPN2")!;
    const answer=async()=>({...skip(await missingUnit()),view:"reconciliation" as const});
    await recordReview({...await answer(),choice:"undo_no_action"},reviewer);
    const refer={...await answer(),topic:"critical",choice:"refer" as const,tasks:["dock" as const],note:"Check the dock"};
    await assert.rejects(recordReview({...refer,note:""},reviewer),/note/);
    await assert.rejects(recordReview({...refer,tasks:[]},reviewer),/task/);
    await recordReview(refer,reviewer);
    assert.ok((await physical()).reconciliation.complete);
    const dockTask=await dockJob();
    assert.equal(dockTask.state,"Open");
    const escalate={id:dockTask.id,version:dockTask.version,choice:"refer" as const,tasks:["replacement" as const,"freight" as const],note:"Not on the dock"};
    await assert.rejects(recordWork({...escalate,note:""},reviewer),/Explain/);
    await recordWork(escalate,reviewer);
    await assert.rejects(recordWork(escalate,reviewer),/changed/);
    assert.equal((await dockJob()).state,"Resolved");
    const jobs=async()=>(await worklist()).tasks.filter(t=>t.lpn==="LPN2" && ["replacement","freight"].includes(t.topic));
    assert.equal((await jobs()).length,2);
    assert.ok((await jobs()).every(t=>t.state==="Open"&&!t.eligible));
    const claim=async()=>(await jobs()).find(t=>t.topic==="freight")!;
    const claimKey=async()=>{const {id,version}=await claim();return {id,version}};
    await assert.rejects(recordWork({...await claimKey(),choice:"mars",note:"No physical unit"},reviewer),/physical/);
    await recordWork({...await claimKey(),choice:"snooze",hours:24,note:"Waiting on carrier"},reviewer);
    assert.equal((await claim()).state,"Snoozed");
    await recordWork({...await claimKey(),choice:"resolve",note:"Carrier confirmed"},reviewer);
    assert.equal((await claim()).state,"Resolved");
    assert.deepEqual((await reviewReport(again,"reconciliation")).reconciliation,repeat.reconciliation);
    await recordReview({...await answer(),topic:"critical",choice:"reopen",note:"Review receiving"},reviewer);
    assert.ok((await missingUnit()).needsAnswer);
    await recordReview({...await answer(),topic:"critical",choice:"short_ship",note:"Shipment confirmed short"},reviewer);
    assert.ok((await physical()).reconciliation.complete);
    assert.equal((await missingUnit()).history[0].action,"short_ship");
    assert.equal((await auditHome()).units.find((u) => u.lpn === "LPN2")?.unverifiedSince, null);
    assert.equal((await auditDetail(id)).observations.length, 5);
    assert.equal((await auditDetail(id)).lines.find((l) => l.lpn === "LPN3")?.receivedDate, null);
    assert.equal((await auditDetail(id)).lines.find((l) => l.lpn === "LPN1")?.receivedDate, "2026-11-03");
    assert.equal((await auditDetail(imported.id)).lines[0].receivedDate, "2026-11-01");
    const moved = { ...delivery, day: "2099-01-01", scheduled: "2099-01-01" };
    await prisma.dmpDelivery.update({ where: { referenceId: "d" }, data: { observation: moved, day: moved.day } });
    // The last scan already saw the new appointment, but no replacement was printed.
    await prisma.propertyUnit.update({ where: { lpn: "LPN2" }, data: { lastDeliveryDate: moved.day } });
    const movedAudit = await beginAudit(dispatch, (await previewAudit(dispatch)).digest, actor);
    const change = { lpn: "LPN2", auditId: movedAudit, observationId: randomUUID() };
    await observe(
      { value: change.lpn, operationId: change.observationId, source: "manual", id: movedAudit },
      actor,
    );
    const relabel = await previewPropertyLabel(change, actor);
    assert.equal(relabel.suggested, "standard");
    assert.equal(relabel.data.deliveryDate, moved.day);
    assert.ok(relabel.reason.includes(dispatch));
    assert.equal(relabel.history, "");
    const replacement = await reservePropertyLabel(change, actor, { printerId });
    assert.ok(replacement.id);
    assert.equal(replacement.message, "Standard");
    await finishPropertyLabel(replacement.id, actor, "uncertain");
    const manualPreview = await previewPropertyLabel(change, actor);
    assert.equal(manualPreview.suggested, null);
    assert.match(manualPreview.reason, /unconfirmed/);
    assert.equal((await reservePropertyLabel(change, actor, { printerId })).id, undefined);
    const retry = await reservePropertyLabel({lpn:change.lpn, auditId:movedAudit},actor,{
      printerId,revision:manualPreview.revision,selection:{kind:"standard",test:false,date:"",lane:""}
    });
    assert.ok(retry.id);
    assert.ok(!retry.zpl?.includes("TEST PRINT"));
    await finishPropertyLabel(retry.id,actor,"submitted");
    assert.equal((await previewPropertyLabel(change, actor)).suggested,null);
    assert.equal((await reservePropertyLabel(change, actor, { printerId })).message, "Label already submitted");
    await finishAudit(movedAudit, actor, 1, "");
    assert.equal((await jobs()).length,2);
    assert.equal((await claim()).state,"Resolved");
    assert.equal((await jobs()).find(t=>t.topic==="replacement")!.state,"Open");
    // A real reprint remains the baseline in a later audit, even when the ASN is older.
    const followingAudit = await beginAudit(dispatch, (await previewAudit(dispatch)).digest, actor);
    const following = { lpn: "LPN2", auditId: followingAudit, observationId: randomUUID() };
    await observe({ value: following.lpn, operationId: following.observationId, source: "scanner", id: followingAudit }, actor);
    const same = await reservePropertyLabel(following, actor, { printerId });
    assert.equal(same.id, undefined);
    assert.equal(same.message, "Label already submitted");
    await finishAudit(followingAudit, actor, 1, "");
    const cancelled = { ...delivery, outcome: "Cancelled" };
    await prisma.dmpDelivery.update({
      where: { referenceId: "d" },
      data: { observation: cancelled, outcome: cancelled.outcome, day: dispatch },
    });
    const conflictDelivery = {...delivery,order:"ORDER1",id:"cancelled-item",
      lines:[{...delivery.lines[0],model:"ITEM1",sku:"ITEM1",serial:"1234561",cancelled:true}]};
    await prisma.dmpDelivery.create({data:{referenceId:conflictDelivery.id,orderNumber:"ORDER1",day:dispatch,
      outcome:delivery.outcome,observation:conflictDelivery,syncId:dmp.id,checkedAt:new Date()}});
    const third = await beginAudit(dispatch, (await previewAudit(dispatch)).digest, actor);
    const request = { lpn: "LPN2", auditId: third, observationId: randomUUID() };
    await observe({ value: request.lpn, operationId: request.observationId, source: "scanner", id: third }, actor);
    const mars = await reservePropertyLabel(request, actor, { printerId });
    assert.ok(mars.id);
    assert.equal(mars.message, "Send to MARS");
    await finishPropertyLabel(mars.id, actor, "uncertain");
    assert.equal((await reservePropertyLabel(request, actor, { printerId })).id, undefined);
    const conflictScan = await observe({id:third,value:"LPN1",source:"scanner",operationId:randomUUID()},actor);
    assert.equal(conflictScan.line?.labelKind,"mars");
    assert.equal(conflictScan.line?.lane,"STG-9-A");
    await finishAudit(third, actor, 2, "");
    const cancellation = (await reviewReport(third,"reconciliation")).rows.find(r=>r.lpn==="LPN1")!;
    assert.ok(cancellation.needsAnswer);
    assert.ok(cancellation.issues.some(i=>i.topic==="cancelledDispatch" && i.reason.includes("SH01")));
    await prisma.dmpDelivery.delete({where:{referenceId:conflictDelivery.id}});
    assert.equal(await prisma.pickWave.count(), 1);
    assert.equal(await prisma.pickWaveScan.count(), 4);
    assert.equal(await prisma.wmsInventoryItem.count(), 3);
    assert.equal(
      (await prisma.routeManifestSnapshot.findUniqueOrThrow({ where: { id: manifest.id } })).revision,
      1,
    );
    // An unplanned unit uses the same completed STH run as the rest of this audit.
    const workOrder = "WN123-12345678";
    const lpn = "DTR12345678";
    const row = {
      workOrder, customerOrderNumber: "WN123", scheduledDeliveryDate: dispatch, deliveryStatus: "CANCELLED",
      detail: { status: "Cancelled", items: [{ skuNumber: "SKU1", quantity: 1 }] },
    };
    await prisma.wmsInventoryItem.create({ data: {
      lpn, trackingNumber: workOrder, orderNumber: "WN123", sku: "SKU1", status: "Placing",
      receivedDate: plan.today, description: "", vendor: "",
    } });
    const cancelledReview = await updateSth({ state: { ...state, rows: [row] }, revision: { increment: 1 } });
    const walk = await beginAudit(dispatch, cancelledReview.digest, actor);
    const delivered = { ...row, deliveryStatus: "COMPLETED", detail: { ...row.detail, status: "COMPLETED" } };
    await prisma.sthSync.create({ data: {
      userId: actor, mode: "morning", dispatch, phase: "complete", finishedAt: new Date(),
      state: { ...state, rows: [delivered] },
    } });
    const scanId = randomUUID();
    const scanned = await observe({ value: lpn, operationId: scanId, source: "scanner", id: walk }, actor);
    assert.match(scanned.line!.labelReason, /STH canceled/);
    assert.equal(scanned.line!.labelKind, "hold");
    assert.equal((await reservePropertyLabel({ lpn, auditId: walk, observationId: scanId }, actor, { printerId })).id, undefined);
    await finishAudit(walk, actor, 1, "");
    const { shipBoard, saveReview }=await import("./ship-to-home");
    const onBoard=async()=> (await shipBoard()).rows.find(r=>r.lpn===lpn)!;
    const currentSth=await onBoard();
    assert.equal(currentSth.location,"In warehouse");
    assert.equal(currentSth.status,"COMPLETED");
    assert.equal(currentSth.ready,false);
    const hold={identity:currentSth.identity,version:currentSth.version,reason:"partial" as const,note:"Second box pending",reviewDay:"2099-01-05"};
    await assert.rejects(saveReview(hold,operator),/Manager/);
    await assert.rejects(saveReview({...hold,reviewDay:plan.today},reviewer),/future/);
    await saveReview(hold,reviewer);
    await assert.rejects(saveReview(hold,reviewer),/Refresh/);
    const paused=await onBoard();
    assert.equal(paused.followUp,"On hold");
    await saveReview({...hold,version:paused.version,reason:"clear",reviewDay:null,note:"Arrived"},reviewer);
    assert.equal((await onBoard()).events.length,2);
    assert.equal((await onBoard()).followUp,"");
    assert.ok(!(await worklist()).tasks.some(t=>t.lpn===lpn&&t.topic==="age"));
    assert.ok(!(await reviewReport(walk,"reconciliation")).rows.find(t=>t.lpn===lpn)!.issues.length);
    const next = await beginAudit(dispatch, (await previewAudit(dispatch)).digest, actor);
    const found = await observe({ value: lpn, operationId: randomUUID(), source: "scanner", id: next }, actor);
    assert.equal(found.line!.expected, false);
    assert.match(found.line!.labelReason, /STH delivered/);
    const resultRow=async(id:string,lpn:string)=>(await reviewReport(id)).rows.find(r=>r.lpn===lpn)!;
    const historical=await reviewReport(third);
    assert.equal(historical.editable,false);
    assert.ok(historical.rows.find(r=>r.lpn==="LPN2")?.automatic);
    assert.ok((await resultRow(next,lpn)).issues.every(i=>i.topic!=="date"));
    const before=await resultRow(next,"LPN1");
    const manual={id:next,identity:before.identity,version:before.version,topic:"mars",choice:"mars" as const,note:"Approved for return"};
    await assert.rejects(recordReview(manual,operator),/Manager/);
    await recordReview(manual,reviewer);
    await assert.rejects(recordReview(manual,reviewer),/changed/);
    assert.ok((await resultRow(next,"LPN1")).manual);
    const unscanned={...manual,version:(await resultRow(next,"LPN1")).version,choice:"moved" as const};
    await assert.rejects(recordReview(unscanned,operator),/scan/);
    const observed={id:next,value:"LPN1",operationId:randomUUID(),source:"scanner"};
    assert.equal((await observe(observed,actor)).line?.labelKind,"mars");
    const print={lpn:"LPN1",auditId:next,observationId:observed.operationId};
    const job=await reservePropertyLabel(print,actor,{printerId});
    assert.match(job.zpl!,/_4d_41_52_53_20_49_54_45_4d/);
    await finishPropertyLabel(job.id!,actor,"sent");
    assert.equal((await reservePropertyLabel(print,actor,{printerId})).id,undefined);
    assert.ok(!(await resultRow(next,"LPN1")).moved);
    await recordReview({...unscanned,version:(await resultRow(next,"LPN1")).version},operator);
    const held=await previewPropertyLabel({lpn:"LPN1",auditId:next},actor);
    assert.equal(held.hold,true);
    assert.ok((await resultRow(next,"LPN1")).moved);
    assert.equal((await auditDetail(next)).lines.find(l=>l.lpn==="LPN1")?.labelKind,"pick");
    const returns = async (returnStatus:string) => prisma.sthSync.create({data: {
      userId:actor, mode:"mars", dispatch:plan.today, phase:"complete", finishedAt:new Date(),
      state:{...state, mars:{batchId:randomUUID(), at:new Date().toISOString(), rows:[{...returnSample,orderNumber:"ORDER2",returnStatus}]}}
    }});
    await returns("NOT SHIPPED");
    const registered = await resultRow(next,"LPN2");
    assert.equal(registered.marsRequest, "123");
    assert.equal(registered.automatic, false);
    assert.ok(!registered.issues.some(i=>i.topic==="mars"));
    assert.equal((await previewPropertyLabel({lpn:"LPN2",auditId:next},actor)).hold,true);
    assert.equal((await auditDetail(next)).lines.find(l=>l.lpn==="LPN2")?.labelKind,"mars");
    await finishAudit(next, actor, 2, "");
    const beforeRefresh = await previewAudit(dispatch);
    const shipped = await returns("SHIPPED");
    const refreshed = await previewAudit(dispatch);
    assert.equal(refreshed.sources.sthId,beforeRefresh.sources.sthId);
    assert.equal(refreshed.sources.sthAt,beforeRefresh.sources.sthAt);
    assert.equal(refreshed.sources.marsSyncId,shipped.id);
    assert.ok(refreshed.ready);
    assert.notEqual(refreshed.digest,beforeRefresh.digest);
    const gone = await resultRow(next,"LPN2");
    assert.equal(gone.category,"MARS departed");
    assert.equal(gone.issues.length,0);
    const checkMars = await beginAudit(dispatch,(await previewAudit(dispatch)).digest,actor);
    const returnOp = randomUUID();
    const match = await observe({ value:"LPN2", operationId:returnOp, source:"scanner", id:checkMars }, actor);
    assert.equal(match.line?.labelKind,"hold");
    assert.match(match.line!.labelReason,/MARS #123/);
    assert.equal((await reservePropertyLabel({lpn:"LPN2",auditId:checkMars,observationId:returnOp},actor,{printerId})).id,undefined);
    assert.ok((await resultRow(checkMars,"LPN2")).issues.some(i=>i.topic==="return"));
    const missed = await prisma.pickWave.create({data:{name:"Recovery",sourceFilename:"fixture",dispatchDate:dispatch}});
    const read = (scannedValue:string) => prisma.pickWaveScan.create({data:{scannedValue,pickWaveId:missed.id,scannedByUserId:actor}});
    const original = await read("lpn1");
    await assert.rejects(previewRecovery(missed.id),/Finish the open count/);
    await finishAudit(checkMars,actor,1,"");
    await read("LPN1");
    await read("UNKNOWN");
    await prisma.wmsInventoryItem.create({data:{lpn:"NEW",sku:"ITEM4",orderNumber:"ORDER4",trackingNumber:"",vendor:"",description:"",status:"",receivedDate:plan.today}});
    const untouched = await prisma.propertyUnit.findUniqueOrThrow({where:{lpn:"LPN2"}});
    const labelCount = await prisma.propertyLabelJob.count();
    const partial = await previewRecovery(missed.id);
    await read("NEW");
    await assert.rejects(recoverWave(missed.id,partial.digest,actor),/changed/);
    assert.ok((await recoveryChoices()).some(w=>w.id===missed.id));
    const ready = await previewRecovery(missed.id);
    assert.deepEqual([ready.scans,ready.identified,ready.added,ready.unresolved],[4,2,1,1]);
    const importedId = await recoverWave(missed.id,ready.digest,actor);
    await assert.rejects(recoverWave(missed.id,ready.digest,actor),/already been imported/);
    assert.ok(!(await recoveryChoices()).some(w=>w.id===missed.id));
    const recovered = await auditDetail(importedId);
    assert.equal(recovered.mode,"recovery");
    assert.ok(recovered.finishedAt && !recovered.active);
    assert.equal(recovered.observations.length,4);
    assert.equal(recovered.observations.filter(o=>!o.lpn).length,1);
    assert.equal(recovered.observations[0].sourceScanId,original.id);
    assert.deepEqual(recovered.observations[0].observedAt,original.createdAt);
    assert.equal(recovered.observations[0].operatorId,actor);
    assert.deepEqual(await prisma.propertyUnit.findUnique({where:{lpn:"LPN2"}}),untouched);
    assert.equal((await prisma.propertyUnit.findUniqueOrThrow({where:{lpn:"NEW"}})).lastAuditId,importedId);
    assert.equal(await prisma.propertyLabelJob.count(),labelCount);
    assert.equal(await prisma.pickWaveScan.count({where:{pickWaveId:missed.id}}),4);
    assert.equal((await previewAudit(dispatch)).sources.previousAudit,checkMars);
    assert.ok((await reviewReport(checkMars)).editable);
    await assert.rejects(reviewReport(importedId));
    const cancelledWalk = await beginAudit(dispatch, (await previewAudit(dispatch)).digest, actor);
    await cancelEmpty(cancelledWalk, actor);
    assert.equal((await auditDetail(cancelledWalk)).mode, "cancelled");
    const zero = await beginAudit(dispatch, (await previewAudit(dispatch)).digest, actor);
    await assert.rejects(finishAudit(zero, actor, 0, "  "), /Explain/);
    assert.ok((await auditDetail(zero)).active);
    const zeroClose = {...earlyRequest,revision:finishedTogether.revision,openCount:{id:zero,count:0,finish:true,explanation:"   "}};
    await assert.rejects(finishDay(zeroClose,closer.id),/Explain/);
    assert.ok((await auditDetail(zero)).active);
    assert.equal((await dailyCycle()).closure,null);
    zeroClose.openCount.explanation="  Shift reassigned  ";
    const zeroFinished = await finishDay(zeroClose,closer.id);
    await reopenDay({...reopen,revision:zeroFinished.revision},closer.id);
    const zeroResult = await reviewReport(zero);
    assert.equal(zeroResult.scans, 0);
    assert.equal(zeroResult.zeroScanClose?.by, "Shift lead");
    assert.equal(zeroResult.zeroScanClose?.at, (await auditDetail(zero)).finishedAt?.toISOString());
    assert.equal(zeroResult.notes, "Shift reassigned");
    const many = await dailyHistory(plan.today, tomorrow);
    assert.ok(many && many.counts.length >= 2);
    assert.equal(many.counts.find(c => c.id === zero)?.notes, "Shift reassigned");
    assert.ok(zeroResult.reconciliation.remaining > 0);
    assert.equal(zeroResult.reconciliation.complete, false);
    assert.equal((await dailyCycle()).live?.closed, true);
    assert.equal((await dailyCycle()).live?.count, 0);
    assert.equal((await auditDetail(zero)).finishedBy, closer.id);
    await assert.rejects(finishAudit(zero, actor, 0, "Changed"), /closed/);
    for (const row of zeroResult.rows.filter(r => r.needsAnswer)) {
      await recordReview({ ...skip(row), id: zero }, reviewer);
    }
    assert.ok((await reviewReport(zero)).reconciliation.complete);
    assert.equal((await auditDetail(zero)).observations.length, 0);
    assert.equal(await prisma.propertyLabelJob.count(), labelCount);
    await prisma.routeManifestSnapshot.update({ where: { id: manifest.id }, data: { createdAt: new Date() } });
    const changedManifest = await previewAudit(dispatch);
    assert.ok(!changedManifest.ready && !changedManifest.sthReady && !changedManifest.dmpReady);
    await prisma.routeManifestSnapshot.update({ where: { id: manifest.id }, data: { createdAt: manifest.createdAt } });
    await prisma.wmsInventorySync.update({ where: { id: inv.id }, data: { createdAt: new Date() } });
    const newer = await previewAudit(dispatch);
    assert.ok(!newer.ready && !newer.dmpReady && !newer.sthReady);
    // A refresh after close must not erase a completed walk.
    assert.ok((await dailyCycle()).phases[0].steps.every(step => step.done));
    // Simulate an earlier walk that stayed open and a recovered Pick Wave today.
    await prisma.propertyAudit.updateMany({ where: { mode: "walk" }, data: { startedAt: new Date(0) } });
    await prisma.propertyAudit.update({where:{id:checkMars},data:{active:"warehouse",finishedAt:null,startedAt:new Date(1000)}});
    const rollover = await dailyCycle();
    assert.ok(rollover.earlier);
    assert.equal(rollover.live, null);
    assert.equal(rollover.partial?.count, 4);
    const historyRecovery = await dailyHistory(plan.today, tomorrow);
    assert.equal(historyRecovery?.cycle.partial?.count, 4);
    assert.equal(historyRecovery?.cycle.live, null);
    assert.equal(historyRecovery?.cycle.earlier, null);
    assert.equal(rollover.done, 4);
    assert.equal(rollover.percent, 33);
    assert.ok(rollover.next.href.includes(checkMars));
    await prisma.propertyAudit.update({where:{id:checkMars},data:{active:null,finishedAt:new Date()}});
    assert.equal((await dailyCycle()).done, 4);
    await prisma.routeManifestSnapshot.update({where:{id:manifest.id}, data:{lastLoadedAt:new Date(Date.now()+1)}});
    assert.equal((await dailyCycle()).phases[0].steps[1].detail, "Reloaded");
    await prisma.wmsInventorySync.update({ where: { id: inv.id }, data: { createdAt: new Date(0) } });
    assert.equal((await previewAudit(dispatch)).ready, false);
    const beforeClose = await dailyCycle();
    earlyRequest.revision=beforeClose.revision;
    const closed = await finishDay({...earlyRequest,reason:"Handled before tracking started"},closer.id);
    assert.equal(closed.percent,beforeClose.percent);
    assert.ok(closed.percent < 100);
    assert.equal(nextStage(closed),null);
    assert.equal((await finishDay(earlyRequest,closer.id)).closure?.reason,"Handled before tracking started");
    assert.equal(await prisma.dailyClosure.count({where:{reopenedAt:null}}),1);
    assert.equal((await dailyProgressDay("today",plan.today))?.history?.cycle.closure?.by,"Shift lead");
    await prisma.wmsInventorySync.update({where:{id:inv.id},data:{createdAt:new Date()}});
    const stored = await dailyCycle();
    assert.equal(stored.done,beforeClose.done);
    assert.equal(stored.partial?.count,4);
    const previousDay = await dailyProgressDay("history",tomorrow);
    assert.equal(previousDay?.history?.cycle.percent,beforeClose.percent);
    assert.equal(previousDay?.dates.find(d=>d.date===plan.today)?.closed,true);
    assert.equal(previousDay?.history?.cycle.closure?.reason,closed.closure?.reason);
    assert.equal((await dailyProgressDay("today",tomorrow))?.history,null);

    // An explicit historical review can settle a past day, even without a count.
    // Today's frozen report and the previously finished count stay unchanged.
    const prior = offsetDay(plan.today,-2);
    const older = offsetDay(prior,-1);
    assert.equal(closeRequest.safeParse({day:"2026-02-30",revision:0,historical:true,confirmedEarly:true}).success,false);
    const signPast = closeRequest.parse({day:prior,revision:0,historical:true,confirmedEarly:true});
    await assert.rejects(finishDay({...signPast,day:tomorrow},closer.id),/changed/);
    await assert.rejects(finishDay({...signPast,day:plan.today},closer.id),/changed/);
    await assert.rejects(finishDay(signPast,actor),/Administrator/);
    const at = new Date(prior + "T12:00:00Z");
    await prisma.propertyAudit.update({where:{id:checkMars},data:{startedAt:at}});
    await prisma.finalsReport.update({where:{id:final.id},data:{createdAt:at}});
    const beforePast = (await dailyHistory(prior,plan.today))!;
    assert.equal(beforePast.cycle.live?.count,1);
    assert.ok(beforePast.cycle.finals);
    await assert.rejects(finishDay({...signPast,confirmedEarly:false},closer.id),/confirm closing early/);
    const settled = await finishDay(signPast,closer.id);
    assert.equal(settled.percent,beforePast.cycle.percent);
    assert.deepEqual(settled.phases,beforePast.cycle.phases);
    assert.equal(settled.closure?.reason,"");
    assert.equal((await dailyHistory(prior,plan.today))?.counts[0]._count.observations,1);
    assert.equal((await dailyProgressDay(prior,plan.today))?.dates.find(d=>d.date===prior)?.closed,true);
    await assert.rejects(reopenDay({...reopen,day:prior,revision:settled.revision},closer.id),/changed/);
    const noCount = await finishDay({...signPast,day:older,reason:"Handled offline"},closer.id);
    assert.equal(noCount.live,null);
    assert.equal(noCount.closure?.reason,"Handled offline");
    assert.equal((await dailyCycle()).revision,stored.revision);
    assert.equal((await dailyCycle()).closure?.at,stored.closure?.at);
  } finally {
    await prisma.$disconnect();
  }
});
