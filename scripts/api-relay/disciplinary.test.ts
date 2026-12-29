import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import {
  attendanceReview,
  levels,
  newDraft,
  incidentInfo,
  type Employee,
  type Board,
} from "../../lib/disciplinary";
import { safetyRows } from "../../lib/safety-report";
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
        incident,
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
      const c = (await board()).cases.find((c) => c.incident.code === code)!;
      const fill = { op: "fill", id: c.id, revision: 1 };
      assert.deepEqual(Object.keys(await (await send(fill)).json()).sort(), [
        "action",
        "area",
        "code",
        "date",
        "department",
        "details",
        "level",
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
      await prisma.paycomPointHistory.update({
        where: { employeeCode: code },
        data: { total: 0 },
      });
      assert.equal((await send(fill)).status, 409);
      assert.equal((await send({ ...save, revision: 1 })).status, 409);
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
