import assert from "node:assert/strict";
import test from "node:test";
import { hashPassword, validatePassword, verifyPassword } from "../../lib/auth/passwords";
import { ENROLLMENT_MS, SESSION_MS } from "../../lib/auth/policy";

test("password policy accepts 6+ characters, spaces and Unicode without character-mix rules", () => {
  for (const value of ["abc123", "cedar sunset", "Temco2026", "🦓".repeat(5) + "x", "x".repeat(255) + "z"]) assert.doesNotThrow(() => validatePassword(value));
  for (const value of ["12345", "", "x".repeat(257), "🦓".repeat(5), "aaaaaa"]) assert.throws(() => validatePassword(value, "ashley"));
  assert.equal(SESSION_MS, 30 * 24 * 60 * 60_000);
  assert.equal(ENROLLMENT_MS, 7 * 24 * 60 * 60_000);
});
test("salted scrypt hashes verify exactly and fail safely for missing or malformed credentials", async () => {
  const value = "Synthetic cedar path 81";
  const first = await hashPassword(value), second = await hashPassword(value);
  assert.ok(first !== second); assert.ok(!first.includes(value));
  assert.ok(await verifyPassword(value, first));
  assert.ok(!await verifyPassword(value.toUpperCase(), first));
  assert.ok(!await verifyPassword(value, null));
  assert.ok(!await verifyPassword(value, "bad-hash"));
  assert.ok(!await verifyPassword({ password: value }, first));
  assert.ok(!await verifyPassword("x".repeat(2049), first));
});
