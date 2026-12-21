import assert from "node:assert/strict";
import test from "node:test";
import { withApplicationSession } from "./auth/application-context";
import { GET } from "../app/api/admin/daily-cycle/route";
import { cycleProgress } from "./daily-cycle";

test("the daily checklist is private to active admins", async () => {
  for (const role of ["manager", "user", "admin"] as const) {
    const response = await withApplicationSession(
      async () => ({
        userId: "test",
        username: "fixture",
        displayName: "Fixture",
        isActive: role !== "admin",
        role,
      }),
      GET,
    );
    assert.equal(response.status, role === "admin" ? 401 : 403);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
  }
});

test("daily progress counts saved milestones across phases", () => {
  const step = { name: "Test", done: true, detail: "", at: null, href: "/" };
  const progress = cycleProgress([
    { name: "One", steps: [step, step] },
    { name: "Two", steps: [{ ...step, done: false }] },
  ]);
  assert.equal(progress.percent, 67);
  assert.equal(progress.done, 2);
  assert.equal(progress.total, 3);
});
