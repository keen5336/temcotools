import { setAllVerified, scanWarnings, ScanInterrupted } from "../../lib/warning-scan";
import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { warningFields, warningKey, warningLines } from "../../lib/warning-reader";

test("read only labeled Paycom metadata and keep incident and form dates independent", async () => {
  const text = `Form Date*: 2026-03-31
Employee Name & Code*: (EE01) Example
EE Department: Warehouse
EMPLOYEE LOCATION*: Example
DISCIPLINE TYPE (TERMS ONLY ON PAF)*: WRITTEN FINAL
AREA*: ATTENDANCE
Which Company Policy?*: private
DATE OF INSTANCE (OCCURANCE)*: 1/30/2026
DETAILS*: private`;
  const expected = {
    disciplineType: "WRITTEN FINAL",
    area: "ATTENDANCE",
    department: "Warehouse",
    formDate: "2026-03-31",
    instanceDate: "2026-01-30",
    verifiedCode: true,
    hasText: true,
  };
  for (const input of [text, text.replaceAll(": ", ":\n"), text.replaceAll("\n", " ")]) {
    assert.deepEqual(warningFields(input, "EE01"), expected);
  }
  assert.throws(() => warningFields(text, "EE02"), /mismatch/);
  assert.notEqual(await warningKey("EE01", "1"), await warningKey("EE01", "2"));
});

test("read the document type caption, including split headings, without guessing absent choices", () => {
  for (const caption of [
    "DISCIPLINE/DOCUMENT TYPE",
    "Discipline / Document\nType",
    "DISCIPLINE TYPE (TERMS ONLY ON\nPAF)*",
  ]) {
    const row = warningFields(
      "EE Department: Warehouse " + caption + ":\nCoaching / Document\nAREA: Attendance",
      "EE",
    );
    assert.equal(row.department, "Warehouse");
    assert.equal(row.disciplineType, "COACHING / DOCUMENT");
    assert.equal(row.area, "ATTENDANCE");
  }
  assert.equal(warningFields("DISCIPLINE/DOCUMENT TYPE:\nAREA: Attendance", "EE").disciplineType, "");
});

test("read fields independently, preserving wrapped choices without subsequent notes", () => {
  const area = "SAFETY (BACKING, SPEEDING, DVIR, DISTRACTIONS, MED CARD, PRE-TRIP & POST-TRIP, ACCIDENTS)";
  const fields = warningFields(
    "AREA*:\n" +
      area.replace("MED CARD", "MED\nCARD") +
      "\nAnother heading*:\nprivate\nForm Date*: 2026-02-30\nDetails*:\nDiscipline Type*: PRIVATE",
    "A",
  );
  assert.equal(fields.area, area);
  assert.equal(fields.disciplineType, "");
  assert.equal(fields.formDate, null);
  assert.equal(fields.verifiedCode, false);
  assert.equal(warningFields("AREA*:\nWhich Company Policy?*: private", "A").area, "");
  assert.equal(warningFields("", "A").hasText, false);
});

test("PDF positions reconstruct split and out-of-order fields", () => {
  const item = (str: string, x: number, y: number, width = 10) => ({ str, transform: [1, 0, 0, 1, x, y], width });
  const lines = warningLines([
    item("ATTENDANCE", 80, 200),
    item("AR", 40, 200),
    item("EA*:", 50, 200),
    item("WRITTEN", 60, 220),
    item("DISCIPLINE TYPE*:", 40, 240),
  ]);
  const data = warningFields(lines, "EE");
  assert.equal(data.disciplineType, "WRITTEN");
  assert.equal(data.area, "ATTENDANCE");
});

test("Verify all includes every checkable warning, skips missing type or Area and can be cleared", () => {
  const draft = {
    id: "1",
    employeeName: "Sample",
    employeeCode: "EE",
    revision: "v1",
    previousRevision: null,
    checked: false,
    ...warningFields("Discipline Type: Written Warning\nAREA*: Attendance", "EE"),
  };
  const rows = [
    draft,
    { ...draft, id: "5", disciplineType: " " },
    { ...draft, id: "2", area: "   " },
    { ...draft, id: "3", area: " A " },
    { ...draft, id: "4", checked: true, previousRevision: "v0", area: "Safety" },
  ];
  const selected = setAllVerified(rows, true);
  assert.deepEqual(
    selected.filter((r) => r.checked).map((r) => r.id),
    ["1", "4"],
  );
  assert.equal(draft.checked, false);
  assert.deepEqual(
    setAllVerified(selected, false),
    rows.map((row) => ({ ...row, checked: false })),
  );
});

test("check all active lists, download changed and unsaved files, hash unversioned files", async () => {
  const people = ["EE01", "EE02", "EE03"].map((code) => ({ code, name: "Sample" }));
  let revision = "v1",
    extracted = 0,
    reads = 0;
  const ask = async (message: object) => {
    const { type, code } = message as { type: string; code: string };
    if (type === "roster") return { people };
    if (code === "EE02") throw Error("Unavailable");
    if (type === "list") return { documents: [{ id: "1", stamp: code === "EE01" ? revision : null }] };
    reads++;
    return { pdf: new ArrayBuffer(20) };
  };
  const options = {
    ask,
    stopped: () => false,
    progress: () => {},
    extract: async () => {
      extracted++;
      return warningFields("DISCIPLINE TYPE*: Written\nAREA*: ATTENDANCE", "EE01");
    },
  };
  const first = await scanWarnings({ ...options, rows: [] });
  assert.equal(first.checked, 2);
  assert.ok(first.drafts.every((r) => !r.source));
  assert.equal(first.issues.length, 1);
  assert.equal(first.drafts.length, 2);
  assert.notEqual(first.drafts[0].id, first.drafts[1].id);
  assert.ok(first.drafts.every((r) => !r.checked && r.previousRevision === null));
  const rows = first.drafts;
  const again = await scanWarnings({ ...options, rows });
  assert.equal(again.unchanged, 2);
  assert.equal(again.drafts.length, 0);
  assert.equal(reads, 3);
  assert.equal(extracted, 2);
  revision = "v2";
  const update = await scanWarnings({ ...options, rows });
  assert.equal(update.drafts.length, 1);
  assert.equal(update.drafts[0].previousRevision, rows[0].revision);
  assert.notEqual(update.drafts[0].revision, rows[0].revision);
  assert.equal(update.drafts[0].checked, false);
  assert.equal(extracted, 3);
});

test("stop and access interruption preserve completed drafts and stop further reads", async () => {
  for (const expired of [false, true]) {
    let reads = 0;
    const result = await scanWarnings({
      rows: [],
      progress: () => {},
      stopped: () => !expired && reads === 1,
      extract: async () => {
        reads++;
        return warningFields("", "EE01");
      },
      ask: async (message) => {
        const { type } = message as { type: string };
        if (type === "roster") return { people: [{ name: "Sample", code: "EE01" }] };
        if (type === "list") return { documents: ["1", "2", "3"].map((id) => ({ id, stamp: "v1" })) };
        if (reads) throw new ScanInterrupted("expired");
        return { pdf: new ArrayBuffer(20) };
      },
    });
    assert.equal(result.interruption, expired ? "expired" : "");
    assert.equal(result.drafts.length, 1);
    assert.equal(result.checked, 0);
    assert.equal(result.drafts[0].source?.type, "application/pdf");
    assert.equal(result.drafts[0].checked, false);
  }
});

const url = process.env.API_RELAY_TEST_DATABASE_URL;
test("admins and Driver Managers can import warnings, only admins can remove them, replay is idempotent", { skip: !url }, async () => {
  assert.equal(url, "postgresql://postgres@127.0.0.1:55475/relay_qa");
  process.env.DATABASE_URL = url;
  process.env.API_RELAY_PUBLIC_ORIGIN = "https://temco.test";
  const { prisma } = await import("../../lib/db");
  const { withApplicationSession } = await import("../../lib/auth/application-context");
  const api = await import("../../app/api/admin/employee-warnings/route");
  const userId = "qa-warnings";
  const send = (method: "GET" | "POST" | "DELETE", data?: object, origin = "https://temco.test") =>
    withApplicationSession(
      async () => ({ userId, username: userId, role: "admin", displayName: "Test", isActive: true }),
      () =>
        api[method](
          new NextRequest("https://temco.test/api/admin/employee-warnings", {
            method,
            headers: { origin },
            body: JSON.stringify(data),
          }),
        ),
    );
  const row = {
    id: await warningKey("EE01", "1"),
    revision: "a".repeat(64),
    employeeName: "Sample, Test",
    employeeCode: "EE01",
    disciplineType: "WRITTEN FINAL",
    area: "ATTENDANCE",
    department: "Warehouse",
    formDate: "2026-01-03",
    instanceDate: "2026-01-02",
  };
  const initial = { ...row, previousRevision: null };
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
    assert.equal((await send("POST", { rows: [initial] }, "https://other.invalid")).status, 403);
    assert.equal((await send("POST", { rows: [{ ...initial, notes: "not allowed" }] })).status, 400);
    assert.equal((await send("POST", { rows: [{ ...initial, formDate: "2026-02-30" }] })).status, 400);
    for (const count of [1, 0])
      assert.deepEqual(await (await send("POST", { rows: [initial] })).json(), { count });
    for (const disciplineType of ["", undefined]) {
      assert.equal((await send("POST", { rows: [{ ...initial, disciplineType }] })).status, 400);
    }
    assert.equal((await send("POST", { rows: [{ ...initial, disciplineType: "Written" }] })).status, 409);
    assert.deepEqual(
      (await (await send("GET")).json()).rows.find((r: typeof row) => r.id === row.id),
      row,
    );
    assert.equal((await send("POST", { rows: [{ ...initial, instanceDate: null }] })).status, 409);
    await prisma.user.update({ where: { id: userId }, data: { role: "user", jobRole: "driver_manager" } });
    assert.equal((await send("GET")).status, 200);
    assert.equal((await send("DELETE", { id: row.id })).status, 403);
    const next = { ...row, revision: "b".repeat(64), area: "SAFETY", disciplineType: "WRITTEN WARNING" };
    for (const count of [1, 0])
      assert.deepEqual(
        await (await send("POST", { rows: [{ ...next, previousRevision: row.revision }] })).json(),
        { count },
      );
    assert.equal((await send("POST", { rows: [initial] })).status, 409);
    assert.equal(
      (await send("POST", { rows: [{ ...next, revision: "c".repeat(64), previousRevision: row.revision }] }))
        .status,
      409,
    );
    assert.deepEqual(await prisma.employeeWarning.findMany({ where: { id: row.id } }), [next]);
    const minimal = {
      id: row.id,
      employeeCode: row.employeeCode,
      employeeName: row.employeeName,
      disciplineType: "Written Final",
      area: "Attendance",
      revision: "d".repeat(64),
      previousRevision: next.revision,
    };
    assert.equal((await send("POST", { rows: [{ ...minimal, area: " " }] })).status, 400);
    assert.deepEqual(await (await send("POST", { rows: [minimal] })).json(), { count: 1 });
    assert.deepEqual(await prisma.employeeWarning.findUnique({ where: { id: row.id } }), {
      ...row,
      revision: minimal.revision,
      department: null,
      formDate: null,
      instanceDate: null,
    });
    await prisma.user.update({ where: { id: userId }, data: { role: "manager", jobRole: "warehouse" } });
    for (const method of ["GET", "POST", "DELETE"] as const)
      assert.equal((await send(method, method === "GET" ? undefined : { id: row.id })).status, 403);
    await prisma.user.update({ where: { id: userId }, data: { role: "admin" } });
    assert.equal((await send("DELETE", { id: row.id })).status, 200);
    assert.equal(await prisma.employeeWarning.count({ where: { id: row.id } }), 0);
  } finally {
    await prisma.employeeWarning.deleteMany({ where: { id: row.id } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  }
});

test("Paycom pairing uses the live job role and ignores client permission flags", { skip: !url }, async t => {
  assert.equal(url, "postgresql://postgres@127.0.0.1:55475/relay_qa");
  process.env.DATABASE_URL = url;
  process.env.API_RELAY_PUBLIC_ORIGIN = "https://temco.test";
  process.env.SESSION_SECRET = "test-only-".repeat(4);
  const { prisma } = await import("../../lib/db");
  const { withApplicationSession } = await import("../../lib/auth/application-context");
  const { POST } = await import("../../app/api/api-relay/[action]/route");
  const sent: { debugAdmin: boolean; paycomImport: boolean }[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return Response.json({ ok: true });
  });
  const userId = "qa-paycom-pair";
  const pair = () => withApplicationSession(
    async () => ({ userId, username: userId, displayName: "Test", role: "user", jobRole: "driver_manager", isActive: true, apiRelaySessionId: "test" }),
    () => POST(new NextRequest("https://temco.test/api/api-relay/pair", {
      method: "POST", headers: { origin: "https://temco.test" },
      body: JSON.stringify({ relayId: "paycom", relayRevision: 1, origin: "https://www.paycomonline.net",
        pathname: "/v4/cl/web.php/", debugAdmin: true, paycomImport: true }),
    }), { params: Promise.resolve({ action: "pair" }) }),
  );
  await prisma.user.create({ data: { id: userId, username: userId, displayName: "Test", pinHash: "unused", role: "user", jobRole: "driver_manager", isActive: true } });
  try {
    assert.equal((await pair()).status, 200);
    assert.equal(sent[0].paycomImport, true);
    assert.equal(sent[0].debugAdmin, false);
    process.env.TEMCO_DEV_MODE = "copy";
    assert.equal((await pair()).status, 404);
    delete process.env.TEMCO_DEV_MODE;
    await prisma.user.update({ where: { id: userId }, data: { jobRole: "office" } });
    assert.equal((await pair()).status, 404);
    assert.equal(sent.length, 1);
  } finally {
    delete process.env.TEMCO_DEV_MODE;
    await prisma.user.delete({ where: { id: userId } });
    await prisma.$disconnect();
  }
});
