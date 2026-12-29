import test from "node:test";
import assert from "node:assert/strict";
import { warningDocuments } from "./paycom-warnings.mjs";

const url =
  "/v4/cl/web.php/../web.php/Doc/Download/index?srctype=1&folderid=1234&eecode=EE01&docid=1255&fhsh=fixture&form15=1&fromForm15Dir=-1";
const row = { docId: 1255, docName: "Employee Warning", fileExtension: "pdf", viewDocumentUrlInfo: { url } };
const list = (...docRows) => ({ success: true, docCounts: docRows.length, docRows });

test("strict warning category and verified download URL", () => {
  const result = warningDocuments(
    list({ ...row, docName: "Employee Warning History" }, row, { ...row, docName: "Other" }),
    "EE01",
  );
  assert.equal(result.size, 1);
  assert.equal(result.get("1255").url, new URL(url, "https://www.paycomonline.net").href);
  for (const bad of [
    url.replace("EE01", "EE02"),
    url.replace("1255", "1256"),
    url.replace("Download", "Delete"),
    "https://other.invalid" + url,
    url + "&docid=1255",
    url.replace("fhsh", "secret"),
  ])
    assert.equal(
      warningDocuments(list({ ...row, viewDocumentUrlInfo: { url: bad } }), "EE01").get("1255").url,
      null,
    );
  assert.throws(() => warningDocuments(list(row, row), "EE01"));
  assert.throws(() => warningDocuments({ ...list(row), docCounts: 52 }, "EE01"));
  assert.equal(warningDocuments(list({ ...row, fileExtension: "doc" }), "EE01").get("1255").url, null);
});

test("warning metadata remains stable across signed links and changes with either Paycom marker", () => {
  const sample = { ...row, docVersion: 1, lastModifiedTime: "04/01/2026, 12:57:38 PM" };
  const stamp = (change) => warningDocuments(list({ ...sample, ...change }), "EE01").get("1255").stamp;
  assert.ok(stamp({}));
  assert.equal(stamp({ viewDocumentUrlInfo: { url: url.replace("fixture", "rotated") } }), stamp({}));
  assert.notEqual(stamp({ docVersion: 2 }), stamp({}));
  assert.notEqual(stamp({ lastModifiedTime: "04/02/2026, 12:57:38 PM" }), stamp({}));
  assert.equal(stamp({ lastModifiedTime: null }), null);
});
