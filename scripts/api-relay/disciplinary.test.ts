import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { warehouseCalendarDay } from "../../lib/pick-waves-manifest-core";
import {
  attendanceReview,
  bundleDraft,
  safetyArea,
  levels,
  newDraft,
  incidentInfo,
  type Employee,
  type Board,
} from "../../lib/disciplinary";
import {
  safetyPreview,
  safetyRows,
  type SafetyRow,
} from "../../lib/safety-report";
const code = "QA_DAF",
  key = "a".repeat(64);
const employee: Employee = {
  code,
  name: "TEST, FIRST",
  version: "",
  warnings: [],
  points: {
    employeeCode: code,
    employeeName: "TEST, FIRST",
    observedAt: "2026-12-29T01:02:03Z",
    throughDate: "2026-12-29",
    startDate: "2025-12-30",
    total: 1100,
    events: ["2026-12-20", "2026-12-01", "2026-12-22", "2026-12-23"].map(
      (date, i) => ({
        key: i ? String(i).repeat(64) : key,
        date,
        kind: "Day In Late",
        changes: [
          {
            at: "2026-12-29",
            value: [100, 1000, 0, null][i],
            missing: false,
            expires: null,
            overridden: i === 3,
          },
        ],
      }),
    ),
  },
};
const incident = { source: "Attendance", code, key } as const;
test("one attendance step, same-date exclusions, no inferred discipline or earlier notice", () => {
  const e = structuredClone(employee);
  assert.equal(attendanceReview(e).group, levels[0]);
  assert.equal(newDraft(e, incident).level, "");
  const form = {
    department: null,
    instanceDate: "2026-12-01",
    formDate: "2026-12-01",
    area: "ATTENDANCE",
    disciplineType: levels[0],
  };
  e.warnings = [form];
  assert.equal(attendanceReview(e).since, 1);
  assert.equal(attendanceReview(e).group, levels[1]);
  assert.equal(incidentInfo(e, { ...incident, key: "1".repeat(64) }), null);
  e.warnings = [{ ...form, disciplineType: levels[1] }];
  assert.equal(attendanceReview(e).group, "Check history");
  e.warnings.push({ ...form, formDate: "2026-05-05" });
  assert.equal(attendanceReview(e).group, levels[2]);
  e.warnings[0].formDate = "2026-12-20";
  assert.equal(attendanceReview(e).group, "No new points");
});
test("report spans year, continues across pages, retains unlinked rows and rejects incomplete input", () => {
  const text =
    "Safety Events by Driver\nLast 30 days: Dec 20, 2026 to Jan 19, 2027 (Eastern Time)\n2 safety events across 2 drivers\n(QA)Example (1 event)\nDate and time Vehicle Behavior Review status\nDec 22, 12:03 AM 001 Harsh Turn In Coaching\nPerson (1 event)\nJan 2, 12:02 PM 001 Eating Needs Review";
  assert.deepEqual(
    safetyRows(text).map((r) => [r.code, r.date, r.time]),
    [
      ["QA", "2026-12-22", "00:03"],
      ["", "2027-01-02", "12:02"],
    ],
  );
  assert.throws(() => safetyRows(text.replace("Eating Needs Review", "bad")));
});
test("safety preview allows partial imports and distinguishes saved, repeated and unmatched alerts", () => {
  const row: SafetyRow = {
    code,
    driver: employee.name,
    date: "2026-12-23",
    time: "09:12",
    vehicle: "QA1",
    behavior: "Harsh Turn",
    status: "Reviewed",
  };
  const board = { employees: [employee], alerts: [], cases: [] };
  const second = { ...row, time: "09:13" };
  const preview = safetyPreview(
    [
      row,
      { ...row, behavior: "harsh  turn", status: "Needs Review" },
      { ...row, code: "UNKNOWN" },
      { ...row, time: "" },
      second,
    ],
    board,
    [],
  );
  assert.deepEqual(
    preview.map((c) => c.issue),
    [
      "",
      "Repeated in this preview",
      "Match this employee",
      "Check the date, time, vehicle and behavior",
      "",
    ],
  );
  const first = preview[0];
  assert.equal("driver" in first.incident, false);
  assert.deepEqual(
    safetyPreview([row, second], board, [first.key]).map((c) => c.issue),
    ["Already saved", ""],
  );
  assert.equal(
    safetyPreview([row], { ...board, alerts: [first.incident] }, [])[0].issue,
    "Already saved",
  );
});
const url = process.env.API_RELAY_TEST_DATABASE_URL;
test(
  "admin case access, field limits, concurrent revisions, duplicate alerts and stale evidence",
  { skip: !url },
  async () => {
    assert.equal(url, "postgresql://postgres@127.0.0.1:55475/relay_qa");
    process.env.DATABASE_URL = url;
    process.env.API_RELAY_PUBLIC_ORIGIN = "https://temco.test";
    const { prisma } = await import("../../lib/db");
    const { withApplicationSession } = await import(
      "../../lib/auth/application-context"
    );
    const { GET, POST } = await import(
      "../../app/api/admin/disciplinary-cases/route"
    );
    const userId = "qa-admin-daf";
    const send = (body?: object, origin = "https://temco.test") =>
      withApplicationSession(
        async () => ({
          userId,
          username: userId,
          role: "admin",
          displayName: "test",
          isActive: true,
        }),
        () =>
          (body ? POST : GET)(
            new NextRequest("https://temco.test/api/admin/disciplinary-cases", {
              method: body ? "POST" : "GET",
              headers: { origin },
              body: JSON.stringify(body),
            }),
          ),
      );
    const board = async (): Promise<Board> => (await send()).json();
    try {
      await prisma.user.create({
        data: {
          id: userId,
          username: userId,
          pinHash: "unused",
          displayName: "QA",
          role: "admin",
        },
      });
      await prisma.paycomPointHistory.create({
        data: {
          ...employee.points!,
          observedAt: new Date(),
          events: JSON.parse(JSON.stringify(employee.points!.events)),
        },
      });
      const e = (await board()).employees.find((e) => e.code === code)!;
      const draft = {
        ...newDraft(e, incident),
        department: "Warehouse",
        level: levels[0],
        verified: true,
      };
      const save = {
        op: "save",
        incidents: [incident],
        revision: 0,
        state: "Ready",
        version: e.version,
        draft,
      };
      assert.equal((await send(save, "https://forms.temco.ai")).status, 403);
      assert.equal(
        (await send({ ...save, draft: { ...draft, verified: false } })).status,
        400,
      );
      assert.equal((await send(save)).status, 200);
      assert.equal((await send(save)).status, 409);
      const c = (await board()).cases.find(
        (c) => c.incidents[0].code === code,
      )!;
      const fill = { op: "fill", id: c.id, revision: 1 };
      assert.deepEqual(Object.keys(await (await send(fill)).json()).sort(), [
        "action",
        "area",
        "code",
        "date",
        "department",
        "details",
        "division",
        "formDate",
        "generalManagerEmail",
        "level",
        "region",
        "regionalManagerEmail",
        "site",
      ]);
      const alert = {
        source: "Safety",
        code,
        vehicle: "004",
        time: "11:34",
        date: "2026-12-29",
        behavior: "Eating",
        status: "Reviewed",
      };
      assert.deepEqual(
        await (
          await send({
            op: "import",
            rows: [alert, { ...alert, status: "In Coaching" }],
          })
        ).json(),
        { count: 1 },
      );
      assert.equal(
        (await send({ op: "import", rows: [{ ...alert, code: "UNKNOWN" }] }))
          .status,
        400,
      );
      const prior = { ...incident, key: "1".repeat(64) };
      const groupedDraft = {
        ...bundleDraft(e, [prior, incident]),
        department: "Warehouse",
        level: levels[0],
        verified: true,
      };
      assert.match(groupedDraft.details, /2026-12-20.+2026-12-01/);
      const grouped = {
        ...save,
        caseId: c.id,
        revision: 1,
        incidents: [prior, incident],
        draft: groupedDraft,
      };
      assert.equal(
        (await send({ ...grouped, incidents: [incident, incident] })).status,
        400,
      );
      assert.equal(
        (await send({ ...grouped, incidents: [incident, alert] })).status,
        400,
      );
      assert.equal(
        (
          await send({
            ...grouped,
            incidents: [incident, { ...prior, code: "ELSE" }],
          })
        ).status,
        400,
      );
      assert.equal((await send({ ...save, incidents: [prior] })).status, 409);
      assert.equal((await send(grouped)).status, 200);
      assert.equal((await send(grouped)).status, 409);
      assert.equal((await send(fill)).status, 409);
      const single = (await board()).cases.filter((v) => v.id === c.id);
      assert.equal(single.length, 1);
      assert.equal(single[0].incidents.length, 2);
      const combined = await (await send({ ...fill, revision: 2 })).json();
      assert.equal(combined.date, "2026-12-20");
      assert.equal(combined.formDate, warehouseCalendarDay());
      assert.equal(combined.details, groupedDraft.details);
      const { readEmployeeData } = await import("../../lib/mcp/employee-data");
      const actor = {
        userId,
        username: userId,
        displayName: "test",
        role: "admin",
        isActive: true,
      } as const;
      const read = (
        action: string,
        input: Parameters<typeof readEmployeeData>[1],
      ) => readEmployeeData(action, input, actor, ["temco.read"]);
      const listing = await read("disciplinary.cases", {
        employeeCode: code,
        source: "Attendance",
        limit: 1,
      });
      assert.ok("items" in listing);
      assert.equal(listing.total, 1);
      assert.equal(listing.nextOffset, null);
      assert.ok(!("draft" in listing.items[0]));
      const detail = await read("disciplinary.case", { caseId: c.id });
      assert.ok("incidents" in detail);
      assert.equal(detail.incidents.length, 2);
      assert.equal(detail.evidenceChanged, false);
      assert.equal(detail.draft.details, groupedDraft.details);
      const records = await read("paycom.records", { employeeCode: code });
      assert.ok("report" in records);
      assert.equal(records.annualPoints, 11);
      assert.deepEqual(
        records.report?.exceptions.map((x) => x.changes[0].points),
        [1, 10, 0, null],
      );
      const directory = await read("paycom.employees", { search: code });
      assert.ok("items" in directory);
      assert.equal(directory.total, 1);
      assert.ok(!("report" in directory.items[0]));
      await assert.rejects(
        read("paycom.records", { employeeCode: "ABSENT" }),
        /No matching/,
      );
      await assert.rejects(
        readEmployeeData("paycom.records", { employeeCode: code }, actor, []),
        /administrator/,
      );
      await assert.rejects(
        readEmployeeData(
          "paycom.records",
          { employeeCode: code },
          { ...actor, role: "user", jobRole: "driver_manager" },
          ["temco.read"],
        ),
        /administrator/,
      );
      process.env.TEMCO_DEV_MODE = "copy";
      try {
        await assert.rejects(read("disciplinary.cases", {}), /administrator/);
      } finally {
        delete process.env.TEMCO_DEV_MODE;
      }
      await prisma.user.update({
        where: { id: userId },
        data: { role: "user", jobRole: "driver_manager" },
      });
      assert.equal((await send()).status, 200);
      // Manual cases stand alone, even when the employee already has a reviewed case.
      const manualIncident = {
        source: "Manual",
        code,
        title: "Uniform follow-up",
        date: "2026-12-17",
        key: crypto.randomUUID(),
      };
      const manualDraft = {
        op: "save",
        state: "Draft",
        version: e.manualVersion,
        revision: 0,
        incidents: [manualIncident],
        draft: {
          level: "",
          area: "",
          department: "",
          details: "Draft",
          action: "",
          verified: false,
        },
      };
      assert.equal(
        (await send({ ...manualDraft, state: "Ready" })).status,
        400,
      );
      assert.equal(
        (
          await send({
            ...manualDraft,
            incidents: [{ ...manualIncident, title: " " }],
          })
        ).status,
        400,
      );
      assert.equal(
        (
          await send({
            ...manualDraft,
            incidents: [{ ...manualIncident, date: "2026-13-31" }],
          })
        ).status,
        400,
      );
      assert.equal(
        (await send({ ...manualDraft, incidents: [manualIncident, incident] }))
          .status,
        400,
      );
      const manualId = (await (await send(manualDraft)).json()).caseId;
      assert.ok(manualId);
      assert.equal((await send(manualDraft)).status, 409);
      const manualFill = { op: "fill", id: manualId, revision: 1 };
      assert.equal((await send(manualFill)).status, 409);
      const second = {
        ...manualIncident,
        key: crypto.randomUUID(),
        title: "Second write-up",
      };
      assert.equal(
        (await send({ ...manualDraft, incidents: [manualIncident, second] }))
          .status,
        400,
      );
      const secondId = (
        await (await send({ ...manualDraft, incidents: [second] })).json()
      ).caseId;
      assert.ok(secondId && secondId !== manualId);
      const readyManual = {
        ...manualDraft,
        caseId: manualId,
        revision: 1,
        state: "Ready",
        incidents: [
          { ...manualIncident, title: "Uniform policy", date: "2026-12-18" },
        ],
        draft: {
          ...draft,
          area: "UNIFORM / DRESS CODE",
          details: "Test observation",
          action: "Test follow-up",
        },
      };
      assert.equal(
        (await send({ ...readyManual, incidents: [second] })).status,
        409,
      );
      assert.equal(
        (
          await send({
            ...readyManual,
            draft: { ...readyManual.draft, verified: false },
          })
        ).status,
        400,
      );
      assert.equal(
        (await send({ ...grouped, revision: 2, draft: readyManual.draft }))
          .status,
        400,
      );
      assert.equal((await send(readyManual)).status, 200);
      assert.equal((await send(readyManual)).status, 409);
      assert.equal((await send(manualFill)).status, 409);
      const manualReady = { ...manualFill, revision: 2 };
      const manualFields = await (await send(manualReady)).json();
      assert.deepEqual(manualFields, {
        code,
        site: "19600-Shakopee MN 3PL",
        generalManagerEmail: "ronald.melara@temcologistics.com",
        division: "APPLIANCE NORTH",
        region: "Appl-Northern Plains",
        regionalManagerEmail: "tyagi.dhruv@temcologistics.com",
        formDate: warehouseCalendarDay(),
        level: draft.level,
        department: "Warehouse",
        date: "2026-12-18",
        area: "UNIFORM / DRESS CODE",
        details: "Test observation",
        action: "Test follow-up",
      });
      const currentManual = await read("disciplinary.cases", {
        source: "Manual",
        employeeCode: code,
      });
      assert.ok("items" in currentManual);
      assert.equal(currentManual.total, 2);
      const singleManual = await read("disciplinary.case", {
        caseId: manualId,
      });
      assert.ok("incidents" in singleManual);
      assert.deepEqual(singleManual.incidents, readyManual.incidents);
      assert.equal(
        (
          await send({
            ...manualDraft,
            caseId: secondId,
            revision: 1,
            state: "Dismissed",
            incidents: [second],
          })
        ).status,
        200,
      );
      assert.equal(
        (
          await send({
            ...manualDraft,
            caseId: secondId,
            revision: 2,
            incidents: [second],
          })
        ).status,
        200,
      );
      const nextAlert = { ...alert, date: "2026-12-21" };
      assert.equal(
        (await send({ op: "import", rows: [nextAlert] })).status,
        200,
      );
      const alerts = (await board()).alerts.filter((i) => i.code === code);
      assert.equal(alerts.length, 2);
      const pending = await read("disciplinary.alerts", {
        employeeCode: code,
        limit: 1,
      });
      assert.ok("items" in pending);
      assert.equal(pending.total, 2);
      assert.equal(pending.nextOffset, 1);
      const { saveToolFavorites, getToolFavorites } = await import(
        "../../lib/tool-favorites-store"
      );
      const mark = {
        action: "set",
        toolId: "disciplinary-cases",
        favorite: true,
      } as const;
      assert.deepEqual((await saveToolFavorites(userId, mark)).favoriteIds, [
        mark.toolId,
      ]);
      const safetyCase = {
        ...save,
        incidents: alerts,
        draft: { ...draft, area: safetyArea },
      };
      const prepared = await (await send(safetyCase)).json();
      assert.ok(prepared.caseId);
      const relay = { op: "fill", id: prepared.caseId, revision: 1 };
      assert.equal((await send(relay)).status, 200);
      assert.equal(
        (
          await send({
            ...safetyCase,
            revision: 1,
            caseId: prepared.caseId,
            incidents: [alerts[0]],
            state: "Handled",
          })
        ).status,
        200,
      );
      assert.equal(
        (await board()).alerts.filter((i) => i.code === code).length,
        1,
      );
      assert.equal((await send(relay)).status, 409);
      const { GET: warningLookup } = await import(
        "../../app/api/admin/employee-warnings/route"
      );
      assert.equal(
        (
          await withApplicationSession(
            async () => ({
              userId,
              username: userId,
              role: "user",
              jobRole: "driver_manager",
              displayName: "Test",
              isActive: true,
            }),
            () =>
              warningLookup(
                new NextRequest(
                  "https://temco.test/api/admin/employee-warnings",
                ),
              ),
          )
        ).status,
        200,
      );
      await prisma.user.update({
        where: { id: userId },
        data: { jobRole: "unassigned" },
      });
      assert.equal((await send({ ...fill, revision: 2 })).status, 403);
      assert.deepEqual((await getToolFavorites(userId)).favoriteIds, []);
      await assert.rejects(saveToolFavorites(userId, mark), /unavailable/);
      await prisma.user.update({
        where: { id: userId },
        data: { role: "admin" },
      });
      await prisma.paycomPointHistory.update({
        where: { employeeCode: code },
        data: { total: 0 },
      });
      assert.equal((await send(fill)).status, 409);
      assert.equal((await send({ ...fill, revision: 2 })).status, 409);
      assert.equal((await send({ ...grouped, revision: 2 })).status, 409);
      assert.equal(
        (await send(manualReady)).status,
        200,
        "a point change must not invalidate a manual case",
      );
      await prisma.paycomPointHistory.update({
        where: { employeeCode: code },
        data: { employeeName: "CHANGED, NAME" },
      });
      assert.equal(
        (await send(manualReady)).status,
        409,
        "changed employee identity needs review",
      );
      process.env.TEMCO_DEV_MODE = "copy";
      assert.equal((await send()).status, 403);
      delete process.env.TEMCO_DEV_MODE;
      for (const role of ["manager", "user"] as const) {
        await prisma.user.update({ where: { id: userId }, data: { role } });
        for (const body of [
          undefined,
          fill,
          save,
          { op: "import", rows: [alert] },
        ])
          assert.equal((await send(body)).status, 403);
      }
    } finally {
      delete process.env.TEMCO_DEV_MODE;
      await prisma.disciplinaryCase.deleteMany({
        where: { employeeCode: code },
      });
      await prisma.paycomPointHistory.deleteMany({
        where: { employeeCode: code },
      });
      await prisma.user.deleteMany({ where: { id: userId } });
      await prisma.$disconnect();
    }
  },
);

test("Paycom search keeps warning-only employees, zero totals and full history for each match", async () => {
  const { paycomRoster, matchesPaycom } = await import(
    "../../lib/paycom-roster"
  );
  const w = {
    id: "1",
    revision: "a",
    employeeCode: code,
    employeeName: employee.name,
    area: "Safety",
    formDate: "2026-12-12",
    instanceDate: null,
    department: null,
    disciplineType: null,
  };
  const rows = paycomRoster(
    [
      w,
      { ...w, id: "2", area: "Attendance", formDate: "2026-12-20" },
      { ...w, employeeCode: "OTHER" },
    ],
    [{ ...employee.points!, total: 0 }],
  );
  assert.equal(rows.length, 2);
  const person = rows.find((p) => p.code === code)!;
  assert.equal(person.history?.total, 0);
  assert.equal(person.warnings[0].area, "Attendance");
  assert.ok(matchesPaycom(person, "safety"));
  assert.equal(person.warnings.length, 2);
  assert.ok(matchesPaycom(person, "day in late"));
  assert.ok(!matchesPaycom(person, "unknown"));
  assert.equal(rows.find((p) => p.code === "OTHER")?.history, undefined);
});

test("employee MCP catalog only supports bounded reads and exact detail keys", async () => {
  const { ALL_ACTIONS } = await import("../../lib/mcp/catalog");
  const actions = ALL_ACTIONS.filter((a) =>
    /^(disciplinary|paycom)\./.test(a.name),
  );
  assert.equal(actions.length, 5);
  assert.ok(actions.every((a) => a.mode === "read" && a.service === a.name));
  for (const a of actions)
    assert.equal(a.schema.safeParse({ op: "save" }).success, false);
  assert.equal(
    actions.find((a) => a.name === "paycom.records")!.schema.safeParse({})
      .success,
    false,
  );
  assert.equal(
    actions
      .find((a) => a.name === "disciplinary.cases")!
      .schema.safeParse({ limit: 101 }).success,
    false,
  );
  assert.equal(
    actions
      .find((a) => a.name === "disciplinary.case")!
      .schema.safeParse({ caseId: "fake" }).success,
    false,
  );
});
