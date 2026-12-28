import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import assert from "node:assert/strict";
import test from "node:test";
import OrderReferences from "../components/inventory/OrderReferences";

const appliance = { kind: "Appliance", orderNumber: "H2833-366877", trackingNumber: "AESH113423", sku: "SAMPLE" };
function links(row: Parameters<typeof OrderReferences>[0]["row"]) {
  const html = renderToStaticMarkup(createElement(OrderReferences, { row }));
  const anchors = Array.from(html.matchAll(/<a [^>]+>/g), (m) => m[0]);
  return anchors.map((a) => {
    assert.match(a, /target="_blank"/);
    assert.match(a, /rel="noopener noreferrer"/);
    return /href="([^"]+)"/.exec(a)![1].replaceAll("&amp;", "&");
  });
}
test("order and MSN open independent, named DMP searches in new tabs", () => {
  assert.deepEqual(links(appliance), [
    "https://dmp.extapps.homedepot.com/?type=OrderNumber&input=H2833-366877",
    "https://dmp.extapps.homedepot.com/?type=MSNumber&input=AESH113423",
  ]);
});
test("both Ship to Home identifiers open the parent order, including manifest gaps", () => {
  const row = { ...appliance, kind: "STH", orderNumber: "WH51632355", trackingNumber: "WH51632355-12345678" };
  const parent =
    "https://delivery-management.homedepot.com/dmp/search?searchType=customerOrderNumber&searchTerm=WH51632355&page=1&pageSize=100";
  assert.deepEqual(links(row), [parent, parent]);
  assert.deepEqual(
    links({
      ...row,
      kind: "Manifest",
      trackingNumber: "",
      manifestReference: { sth: true, trackingNumber: row.trackingNumber },
    }),
    [parent, parent],
  );
  assert.deepEqual(links({ ...row, orderNumber: "" }), []);
});
test("invalid orders leave a valid MSN usable without linking placeholders or injecting parameters", () => {
  assert.deepEqual(links({ ...appliance, orderNumber: "53ABCCE7-4193-4827-A895-54E1915540BB" }), [
    "https://dmp.extapps.homedepot.com/?type=MSNumber&input=AESH113423",
  ]);
  assert.deepEqual(links({ ...appliance, orderNumber: "", trackingNumber: "AESH113423&input=OTHER" }), []);
  assert.deepEqual(links({ ...appliance, orderNumber: "", trackingNumber: "" }), []);
});
