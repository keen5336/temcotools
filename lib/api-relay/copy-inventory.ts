import type { RelayDefinition } from "./model";

// A dev snapshot can contain editable production programs and operations.
// Never inject them or derive a Copy-mode destination from the snapshot.
const ajax = { "X-Requested-With": "XMLHttpRequest" };
const receiving = (name: string) => ({
  label: name, method: "GET", headers: ajax, timeoutMs: 60000,
  path: "/PODWeb/Receiving/" + name + "?warehouseUid=162&consignee=0&state=1&status={status}&searchByOption=&searchByValue=",
});

export const copyInventory: RelayDefinition = {
  id: "wms", name: "Dev · WMS inventory and staging reads", enabled: true, revision: 2,
  origins: ["https://temco.podirect.descartes.com"], pathPrefix: "/PODWeb",
  identityPath: "/PODWeb/", subjectPath: "subject",
  operations: {
    get_warehouse_routes: {
      label: "Staging lanes", method: "GET", headers: ajax,
      path: "/PODWeb/WarehouseOptions/GetWarehouseRoutes?warehouseUid=162",
    },
    get_delivery_routes: {
      label: "Dispatch Board", method: "POST", path: "/PODWeb/DeliveryPreparation/GetDeliveryRoutes",
      headers: {...ajax, "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8"},
      body: {warehouseUid: "162", dispatchDate: {$param: "dispatchDate"}},
    },
    get_delivery_route_details_tree: {
      label: "Dispatch order matches", method: "POST", path: "/PODWeb/DeliveryPreparation/GetDeliveryRouteDetailsTree",
      headers: {...ajax, "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8"},
      body: {warehouseUid: "162", dispatchDate: {$param: "dispatchDate"}, routeNumber: {$param: "routeNumber"}, columnName: {$param: "columnName"}},
    },
    custom_report_lpn: {
      label: "Shakopee LPN report", method: "POST", path: "/PODWeb/CustomReports/CustomReportRun",
      headers: { ...ajax, "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
      body: { filterSysID: "5296", poCustomReportUid: "16" },
      responseType: "base64", maxResponseBytes: 31457280, timeoutMs: 240000,
    },
    get_receiving_totals: receiving("GetReceivingTotals"),
    get_receiving_details: receiving("GetReceivingDetails"),
    get_receiving_detail_lpn: {
      label: "Shipment LPNs", method: "GET", headers: ajax, timeoutMs: 60000,
      path: "/PODWeb/Receiving/ShowReceivingDetailLpn?shipmentImportUid={shipmentImportUid}&blNumberContainer={blNumberContainer}&equipment={equipment}&eta={eta}&state=1&shipmentStatus={shipmentStatus}&carrier={carrier}&liveDrop={liveDrop}&expected={expected}&cancelled={cancelled}&received={received}&overages={overages}",
    },
  },
  // Same HTML identity check as the managed WMS program. Only the standard
  // connection controls are mounted. No native warehouse actions are loaded.
  program: String.raw`const nativeFetch = window.fetch.bind(window);

async function fetch(input, init) {
  const url = new URL(typeof input === "string" ? input : input.url, location.origin);
  const method = (init?.method || "GET").toUpperCase();
  if (method === "GET" && url.pathname === "/PODWeb/") {
    const checkUrl = location.pathname.startsWith("/PODWeb/") ? new URL(location.pathname, location.origin).href : url.href;
    const res = await nativeFetch(checkUrl, init);
    const text = await res.text();
    if (!res.ok) return new Response(text, { status: res.status, headers: res.headers });
    const ct = res.headers.get("content-type") || "";
    if (ct.includes("application/json")) return new Response(text, { status: res.status, headers: res.headers });
    if (/auth\.gln\.com|type=["']password["']/i.test(text)) {
      return new Response(JSON.stringify({ error: "Signed out" }), { status: 401, headers: { "Content-Type": "application/json" } });
    }
    const m = text.match(/(?:userName|username|currentUser|loggedInUser)["']?\s*[:=]\s*["']([^"'<>\r\n]{1,120})["']/i);
    const subject = m ? m[1].trim() : "podweb-session";
    return new Response(JSON.stringify({ subject }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  return nativeFetch(input, init);
}


function startTemcoSiteRelay(config) {
  startDmpRelay(config);
}`,
};
