import test from "node:test";
import assert from "node:assert/strict";
import { deviceExperience, requiredExperience, readExperience, singleOpenWave } from "./experience";
import { toolSections, toolsForRole } from "./tools";

test("Zebras, phones, tablets and narrow desktop windows use the right default", () => {
  assert.equal(deviceExperience("Zebra TC52", false, 1250), "mobile");
  assert.equal(deviceExperience("Android 14", true, 960), "mobile");
  assert.equal(deviceExperience("iPhone", true, 390), "mobile");
  assert.equal(deviceExperience("Macintosh", true, 820), "mobile");
  assert.equal(deviceExperience("Windows", false, 480), "desktop");
  assert.equal(deviceExperience("Windows", true, 1536), "desktop");
  for (const invalid of ["", "phone", null, "Desktop", "auto"]) assert.equal(readExperience(invalid), null);
  for (const valid of ["mobile", "desktop"]) assert.equal(readExperience(valid), valid);
});

test("favorites stay scoped to the role and active task view", () => {
  const ids = ["labels", "finals", "scanner-diagnostic", "pick-waves", "users", "mars"];
  const mobile = toolSections("user", ids, "mobile");
  assert.deepEqual(mobile.favorites.map(item => item.id), ["finals", "mars"]);
  assert.equal(mobile.favorites[1].href, "/tools/mars/audit");
  assert.deepEqual(mobile.remaining.map(item => item.id), ["property-audit", "reconciliation", "ship-to-home", "worklist", "parts", "scan-lists", "wms-inventory"]);
  const desktop = toolSections("admin", ids, "desktop");
  assert.deepEqual(desktop.favorites.map(item => item.id), ["labels", "finals", "users", "mars"]);
  assert.equal(desktop.favorites.at(-1)?.href, "/tools/mars");
  for (const role of ["user", "manager", "admin"] as const) {
    const all = new Set();
    for (const mode of ["desktop", "mobile"] as const) {
      const { favorites, remaining } = toolSections(role, ids, mode);
      for (const tool of [...favorites, ...remaining]) {
        assert.ok([null, mode].includes(requiredExperience(tool.href.split("#")[0])));
        all.add(tool.id);
      }
    }
    assert.equal(all.has("pick-waves"), false);
    assert.deepEqual(all, new Set(toolsForRole(role).map(tool => tool.id)));
  }
});

test("setup, board and relay links require Desktop, shared tasks and sign-in do not", () => {
  for (const path of ["/tools/pick-waves/create", "/tools/finals/create", "/tools/finals/f1/board",
    "/tools/staging-lanes/apply", "/tools/api-relay/pair", "/configuration", "/tools/mars/import", "/admin/users"]) {
    assert.equal(requiredExperience(path), "desktop", path);
  }
  for (const path of ["/", "/signin", "/account/security", "/tools/pick-waves/w1", "/tools/finals/f1",
    "/tools/finals/f1/lanes/STG-9-C", "/tools/mars/audit/123", "/tools/inventory"]) {
    assert.equal(requiredExperience(path), null, path);
  }
  assert.equal(requiredExperience("/admin/scanner-diagnostic"), "mobile");
});

test("only an unambiguous unfinished active wave opens automatically", () => {
  const wave = { id: "one", archivedAt: null, scannedCount: 1, itemCount: 2 };
  const other = [{ ...wave, archivedAt: "yesterday" }, { ...wave, scannedCount: 2 }, { ...wave, itemCount: 0, scannedCount: 0 }];
  assert.equal(singleOpenWave(other), null);
  assert.equal(singleOpenWave([...other, wave]), "one");
  assert.equal(singleOpenWave([wave, { ...wave, id: "two" }]), null);
});
