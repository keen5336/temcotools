import assert from "node:assert/strict";
import test from "node:test";
import { changeFavorites, FavoriteError, parseFavoriteChange } from "../lib/tool-favorites";
import { TOOLS, toolSections, toolsForRole, visibleFavoriteIds } from "../lib/tools";

test("catalog identifiers and destinations are unique", () => {
  assert.equal(new Set(TOOLS.map((t) => t.id)).size, TOOLS.length);
  assert.equal(new Set(TOOLS.map((t) => t.href)).size, TOOLS.length);
});
test("restricted tools follow the current role", () => {
  assert.equal(toolsForRole("user").some((t) => t.id === "users" || t.id === "api-relay-manager"), false);
  assert.equal(toolsForRole("user").some((t) => t.id === "labels" && t.href === "/configuration"), true);
  assert.equal(toolsForRole("manager").some((t) => t.id === "labels"), true);
  assert.equal(toolsForRole("manager").some((t) => t.id === "files"), false);
  assert.equal(toolsForRole("manager").some((t) => t.id === "api-relay-manager"), false);
  assert.equal(toolsForRole("admin").some((t) => t.id === "users"), true);
});
test("set operations are idempotent and append new favorites without losing others", () => {
  const set = { action: "set", toolId: "parts", favorite: true } as const;
  const first = changeFavorites(["scan-lists"], "user", set);
  assert.deepEqual(first, ["scan-lists", "parts"]);
  assert.deepEqual(changeFavorites(first, "user", set), first);
  assert.deepEqual(changeFavorites(first, "user", { ...set, favorite: false }), ["scan-lists"]);
});
test("reordering retains a favorite added concurrently in another tab", () => {
  assert.deepEqual(changeFavorites(["mars", "parts", "scan-lists"], "user", { action: "reorder", order: ["parts", "mars"] }), ["parts", "mars", "scan-lists"]);
});
test("hidden role-specific favorites are retained without leaking into navigation", () => {
  const stored = changeFavorites(["users", "mars", "api-relay-manager", "parts"], "user", { action: "reorder", order: ["parts", "mars"] });
  assert.deepEqual(stored, ["users", "parts", "api-relay-manager", "mars"]);
  assert.deepEqual(visibleFavoriteIds(stored, "user"), ["parts", "mars"]);
  assert.deepEqual(visibleFavoriteIds(stored, "admin"), stored);
});
test("stale reorder cannot resurrect a tool another tab removed", () => {
  assert.throws(() => changeFavorites(["mars"], "user", { action: "reorder", order: ["parts", "mars"] }), (e) => e instanceof FavoriteError && e.status === 409);
});
test("unauthorized or unknown tool IDs cannot be starred or reordered", () => {
  for (const toolId of ["users", "not-a-tool", "__proto__"]) {
    assert.throws(() => changeFavorites([], "user", { action: "set", toolId, favorite: true }), (e) => e instanceof FavoriteError && e.status === 403);
  }
});
test("request parsing rejects ambiguous input and discards client authority", () => {
  for (const data of [null, {}, { action: "set", toolId: "mars", favorite: "yes" }, { action: "reorder", order: ["mars", "mars"] }, { action: "reorder", order: [7] }]) assert.throws(() => parseFavoriteChange(data), FavoriteError);
  assert.deepEqual(parseFavoriteChange({ action: "set", toolId: "mars", favorite: true, userId: "someone-else", role: "admin" }), { action: "set", toolId: "mars", favorite: true });
});
test("favorites keep their order and appear only once across dashboard sections", () => {
  const sections = toolSections("user", ["parts", "scan-lists", "parts", "users", "retired-tool"]);
  assert.deepEqual(sections.favorites.map((t) => t.id), ["parts", "scan-lists"]);
  assert.equal(sections.remaining.some((t) => ["parts", "scan-lists", "users"].includes(t.id)), false);
  assert.equal(sections.favorites.length + sections.remaining.length, toolsForRole("user").length);
});

test("unlisted Pick Waves stays registered and saved across visible favorite changes", () => {
  assert.equal(TOOLS.find(t => t.id === "pick-waves")?.href, "/tools/pick-waves");
  const stored = changeFavorites(["mars", "pick-waves", "parts"], "user", { action: "reorder", order: ["parts", "mars"] });
  assert.deepEqual(stored, ["parts", "pick-waves", "mars"]);
  for (const role of ["user", "manager", "admin"] as const) {
    assert.deepEqual(visibleFavoriteIds(stored, role), ["parts", "mars"]);
    for (const mode of ["desktop", "mobile"] as const) {
      for (const ids of [[], stored]) {
        const { favorites, remaining } = toolSections(role, ids, mode);
        assert.ok([...favorites, ...remaining].every(t => t.href !== "/tools/pick-waves"));
      }
    }
  }
});

test("discipline is a single favorite on both layouts, hidden when job access is removed", () => {
  const id = "disciplinary-cases";
  const add = { action:"set", toolId:id, favorite:true } as const;
  const saved = changeFavorites([], "user", add, true);
  assert.deepEqual(saved, [id]);
  assert.throws(() => changeFavorites([], "manager", add, false), FavoriteError);
  for (const mode of ["mobile","desktop"] as const) {
    assert.deepEqual(toolSections("user", saved, mode, true).favorites.map(t=>t.id), [id]);
    assert.deepEqual(toolSections("admin", saved, mode, true).favorites.map(t=>t.id), [id]);
    assert.equal(toolSections("user", saved, mode, false).favorites.length, 0);
    assert.equal(toolSections("admin", saved, mode, false).favorites.length, 0);
  }
});
