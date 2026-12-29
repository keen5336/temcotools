import { scanWarnings, ScanInterrupted } from "../../lib/warning-scan";
import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { warningFields, warningKey } from "../../lib/warning-reader";

test("warning extraction is confined to the labeled type and area", async () => {
  const text =
    "Employee Name & Code*: (EE01) Example DISCIPLINE TYPE (TERMS ONLY ON PAF)*: WRITTEN FINAL AREA*: ATTENDANCE Which Company Policy?*: test";
  assert.deepEqual(warningFields(text, "EE01"), {
    warningType: "WRITTEN FINAL",
    category: "ATTENDANCE",
    verifiedCode: true,
  });
  assert.throws(() => warningFields(text, "EE02"));
  assert.deepEqual(
    warningFields(
      "DISCIPLINE TYPE\n(TERMS ONLY ON PAF) COACHING / DOCUMENT\nAREA PERFORMANCE (COMMUNICATION, ETC)\nDATE OF INSTANCE",
      "EE01",
    ),
    { warningType: "COACHING / DOCUMENT", category: "PERFORMANCE (COMMUNICATION, ETC)", verifiedCode: false },
  );
  assert.equal(warningFields("DETAILS A WRITTEN WARNING for ATTENDANCE", "EE01"), null);
  assert.notEqual(await warningKey("EE01", "1"), await warningKey("EE01", "2"));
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
      return { verifiedCode: true, warningType: "WARNING", category: "ATTENDANCE" };
    },
  };
  const first = await scanWarnings({ ...options, rows: [] });
  assert.equal(first.checked, 2);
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
        return null;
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
    assert.equal(result.drafts[0].checked, false);
  }
});

const url = process.env.API_RELAY_TEST_DATABASE_URL;
test("only active admins can save or read minimal warnings, replay is idempotent", { skip: !url }, async () => {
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
    warningType: "WRITTEN WARNING",
    category: "ATTENDANCE",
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
    for (const count of [1, 0])
      assert.deepEqual(await (await send("POST", { rows: [initial] })).json(), { count });
    assert.deepEqual(
      (await (await send("GET")).json()).rows.find((r: typeof row) => r.id === row.id),
      row,
    );
    const next = { ...row, revision: "b".repeat(64), warningType: "WRITTEN FINAL" };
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
    await prisma.user.update({ where: { id: userId }, data: { role: "manager" } });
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
