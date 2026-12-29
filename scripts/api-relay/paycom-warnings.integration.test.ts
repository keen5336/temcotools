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
    employeeName: "Sample, Test",
    employeeCode: "EE01",
    warningType: "WRITTEN WARNING",
    category: "ATTENDANCE",
  };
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
    assert.equal((await send("POST", { rows: [row] }, "https://other.invalid")).status, 403);
    assert.equal((await send("POST", { rows: [{ ...row, notes: "not allowed" }] })).status, 400);
    for (const count of [1, 0]) assert.deepEqual(await (await send("POST", { rows: [row] })).json(), { count });
    assert.deepEqual(
      (await (await send("GET")).json()).rows.find((r: typeof row) => r.id === row.id),
      row,
    );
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
