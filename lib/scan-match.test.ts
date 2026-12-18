import { test } from "node:test";
import assert from "node:assert/strict";
import { directMatch, findScanChoices, labelTokens, type ScanTarget } from "./scan-match";

const first: ScanTarget = { id: "a", kind: "LPN", value: "00-001X-9999", serial: "SN1234", msn: ["AG002"],
  sku: "TOP123", order: "H100-2222", tracking: "TR12345", sscc: "00009876" };
const items = [first, { ...first, value: "AA002", id: "b", sku: "TOP456" },
  { ...first, value: "AA003", id: "c", serial: "ZX991", order: "WK1001", msn: ["AG003"] }];

test("LPN, serial, shared MSN, tracking, order and SSCC resolve without silently choosing a unit", () => {
  const exact = findScanChoices(items, ["00-001x-9999"]);
  assert.ok(directMatch(exact,"00-001x-9999"));
  for (const value of ["AG002", "sn1234", "H100-2222", "TR12345", "00009876"]) {
    const matches = findScanChoices(items, [value]);
    assert.ok(matches.length > 1);
    assert.equal(directMatch(matches, value), false);
  }
  assert.equal(directMatch(findScanChoices(items, ["TOP456"]), "TOP456"), false);
  assert.equal(findScanChoices(items, ["ZX991"])[0].id, "c");
});
test("OCR preserves leading zeroes, merges spaced separators, and never guesses O/0", () => {
  const fromFrame = labelTokens("ORDER # H100-2222\nLPN: 00 – 001X - 9999\nSKU TOP123", ["00-001X-9999"]);
  assert.deepEqual(findScanChoices(items, fromFrame).map(m => m.id), ["a"]);
  assert.equal(findScanChoices(items, labelTokens("LPN: OO-001X-9999")).length, 0);
  assert.ok(labelTokens("SERIAL: SN 1234").includes("SN1234"));
  assert.ok(labelTokens("MODEL: X", ["ABC"]).includes("ABC"));
});
test("two strong identifiers for different units stay visible and MARS matches return the request", () => {
  assert.deepEqual(findScanChoices(items, ["AA002","ZX991"]).map(m => m.id), ["b","c"]);
  assert.equal(findScanChoices([{ ...first, kind:"Request", value:"MAR123" }], ["sn1234"])[0].value,"MAR123");
});
test("printed IDs need six characters, words and short fragments stay out of suggestions", () => {
  const tokens = labelTokens("MODEL: ABCDEF\nS/N: AB 012 CD\nSKU XY\nX2\n0001\nA-B-123\nLPN: ABC-DEF\n" +
    "Refrigerator PRODUCT STAINLESS STEEL freezer\n000456\nA00001", ["007"]);
  assert.deepEqual(tokens, ["007", "AB012CD", "A00001", "000456"]);
  assert.deepEqual(labelTokens("ORDER NUMBER\nTRACKING NUMBER\nS/N\nSKU"), []);
  assert.deepEqual(labelTokens("ABCDEF\nCOOKING", [], false, [{ ...first, serial: "ABCDEF" }]), ["ABCDEF"]);
  assert.deepEqual(labelTokens("SN1234\nABC-123\nAB12C\n004123"), ["SN1234", "ABC-123", "004123"]);
});
test("serial readings survive noisy labels, multiple fields and wrapped headings", () => {
  for (const text of ["MODEL: ALT12345 S/N: 608VNTD16601", "Serial No.\n608VNTD16601", "SN#608 VNTD16601",
    "S / N 608VNTD16601 MODEL LTCS20020S", "S/N: 608VNTD16601 THD"]) {
    assert.equal(labelTokens(text)[0], "608VNTD16601", text);
  }
  const label = Array.from({length:60}, (_,i)=>"WORD"+i).join(" ")+"\nSERIAL: A00199";
  assert.equal(labelTokens(label)[0], "A00199");
});
test("single line keeps spaced codes and matches every ID type", () => {
  assert.deepEqual(labelTokens("00 AB 0123", [], true), ["00AB0123"]);
  const item = { ...first, msn: ["AGSHA02RBV"] };
  for (const text of ["MODEL: TOP123", "LPN 00-001X-9999", "MSN AGSHA02RBV", "ORDER H100-2222",
    "SERIAL: SN1234", "TR12345", "00009876"]) {
    assert.equal(findScanChoices([item], labelTokens(text, [], true))[0]?.id, "a", text);
  }
  assert.deepEqual(labelTokens("MODEL: ABCDEF", [], true, [{ ...item, sku: "ABCDEF" }]), ["ABCDEF"]);
  assert.deepEqual(labelTokens("", ["1234"], true), ["1234"]);
});

test("serial suffixes only suggest the longest saved prefix, with confirmation and ties", () => {
  const washer = { ...first, serial: "TD255705" };
  const short = { ...first, id: "short", serial: "TD2557" };
  const targets = [short, washer];
  const [choice] = findScanChoices(targets, ["td 255-705G7"]);
  assert.equal(choice.id, washer.id);
  assert.deepEqual(choice.evidence, ["Serial TD255705 · ignored suffix G7"]);
  assert.equal(directMatch([choice], "TD255705G7"), false);
  const tied = { ...first, id: "alias", serial: "DIFF001", serialAliases: ["td25-5705"] };
  assert.deepEqual(findScanChoices([...targets, tied], ["TD255705G"]).map(c => c.id), ["a","alias"]);
  const exact = { ...first, id: "full", serial: "TD255705G" };
  assert.deepEqual(findScanChoices([...targets, exact], ["TD255705G"]).map(c => c.id), ["full"]);
  assert.deepEqual(findScanChoices(targets, ["TD255", "XTD255705", "TD2S5705", "TD255X"]), []);
  assert.deepEqual(findScanChoices([{ ...first, serial: "TD255" }], ["TD2557"]), []);
  const mars = { ...washer, kind: "Request" as const, value: "MARS123" };
  assert.equal(findScanChoices([mars], ["TD255705G"])[0].value, "MARS123");
});

test("never remove suffixes from shipping identifiers or exact alternate IDs", () => {
  for (const id of ["00-000F-00004R3FT", "C1203588836", "DTR018367176", "AGSHA02RBV", "AOSH123456", "000123456123456789"]) {
    assert.deepEqual(findScanChoices([{ ...first, serial: id.slice(0,-1) }], [id]), []);
  }
  const sku = { ...first, id: "sku", sku: "TEST12345" };
  assert.deepEqual(findScanChoices([{ ...first, serial: "TEST123" }, sku], ["TEST12345"]).map(c => c.id), ["sku"]);
});

test("an 18-digit stored appliance serial can itself have a suffix on the unit", () => {
  const serial = "731234567890123456";
  assert.equal(findScanChoices([{ ...first, serial }], [serial + "A"])[0].id, "a");
});

test("inventory combines identifiers, ignores noise and keeps conflicting units visible", () => {
  const lookup = (...values: string[]) => findScanChoices(items, values, true).map(r => r.id).sort();
  assert.deepEqual(lookup("SN1234G", "TOP456", "junk987", "TOP456"), ["b"]);
  assert.deepEqual(lookup("AG002", "TOP123", "SN1234", first.value), ["a"]);
  assert.deepEqual(lookup("SN1234G", "AG002"), ["a", "b"]);
  assert.deepEqual(lookup(first.value, "ZX991"), ["a", "c"]);
  assert.deepEqual(lookup("unknown7", "unknown8"), []);
  assert.deepEqual(lookup("AA002", "AA003", "TOP456"), ["b", "c"]);
});
