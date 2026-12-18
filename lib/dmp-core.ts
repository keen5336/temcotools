// Only literal observations are retained until DMP's lifecycle semantics are verified.
export const lookupNames = { date: "Delivery date", order: "Order number", msn: "MSN", id: "Delivery ID" };
export type LookupKind = keyof typeof lookupNames;
export type Lookup = { kind: LookupKind; query: string };
export type DmpRow = { path: string; fields: Record<string, string> };
export type Evidence = { rows: DmpRow[]; shape: string[]; limited: boolean; paging: boolean };
export type Summary = Lookup & { id: string; checkedAt: string; state: string; rowCount: number };
export type Check = Summary & { evidence: Evidence };

export function parseLookup(kind: unknown, input: unknown): Lookup | null {
  if (typeof input !== "string") return null;
  const query = input.trim().toUpperCase();
  if (kind === "date") {
    if (!/^20\d\d-\d\d-\d\d$/.test(query)) return null;
    const d = new Date(query + "T00:00:00Z");
    if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0,10) !== query) return null;
  } else if (kind === "id") {
    if (!/^\d{1,32}$/.test(query) || !/[1-9]/.test(query)) return null;
  } else if (kind === "order" || kind === "msn") {
    // Route Planner sometimes supplies its internal key in place of a customer order.
    if (/^[A-F0-9]{8}-(?:[A-F0-9]{4}-){3}[A-F0-9]{12}$/.test(query)) return null;
    if (!/^[A-Z0-9][A-Z0-9._-]{0,79}$/.test(query)) return null;
  } else return null;
  return { kind, query };
}

export function lookupOperation({kind, query}: Lookup) {
  switch (kind) {
    case "order": return { name: "delivery_by_order_number", input: { orderNumber: query } };
    case "msn": return { name: "delivery_by_ms_number", input: { msNumber: query } };
    case "id": return { name: "delivery_by_id", input: { deliveryId: query } };
    case "date": {
      const [year, month, day] = query.split("-");
      return { name: "deliveries", input: { deliveryDate: [month, day, year].join("/"), locationNumber: "5288" } };
    }
  }
}

const normalize = (key: string) => key.toLowerCase().replace(/[_ -]/g, "");
const identifiers: Record<string, LookupKind> = {
  custordid:"order", msnbr:"msn", referenceid:"id", ordernumber: "order", customerordernumber: "order", msnumber: "msn", msn: "msn", msnnumber: "msn", deliveryid: "id",
};
export function followUp(key: string, value: string) {
  return parseLookup(identifiers[normalize(key)], value);
}
export const columns = {
  order: "Order", msn: "MSN", id: "Delivery ID", date: "Date", status: "Status", item: "Item",
};
type Column = keyof typeof columns;
const byField: Record<string, Column> = {
  modelnbr:"item", skunbr:"item", serialnbr:"item", ordereventdescription:"status", ordereventcode:"status", newdeliverydate:"date",
  ...identifiers, deliverydate: "date", scheduleddate: "date", scheduleddeliverydate: "date", originaldeliverydate: "date",
  status: "status", deliverystatus: "status", orderstatus: "status", itemstatus: "status", stopstatus: "status",
  deliverystatusdescription: "status", deliverystatuscode: "status", attemptstatus: "status", reasoncode: "status",
  canceled: "status", cancelled: "status", iscancelled: "status", iscanceled: "status", deliverytype: "status",
  sku: "item", skunumber: "item", modelnumber: "item", lpn: "item", serialnumber: "item", trackingnumber: "item",
  orderlineid: "item", deliveryitemid: "item", quantity: "item", itemnumber: "item", routenumber: "item",
};
export function column(key: string) { return byField[normalize(key)]; }

export function readEvidence(body: string) {
  let payload: unknown;
  try { payload = JSON.parse(body); } catch { return null; }
  if (!payload || typeof payload !== "object") return null;
  const rows: DmpRow[] = [];
  const shape = new Set<string>();
  let limited = false, paging = false, failed = false, empty = false, visited = 0;
  function visit(value: unknown, path: string, depth: number) {
    if (!value || typeof value !== "object" || limited) return;
    if (depth > 15 || ++visited > 25000 || rows.length >= 2000) { limited = true; return; }
    if (Array.isArray(value)) {
      if (!value.length && (path === "$" || /\.(data|deliveries|results|driversDeliveries)$/i.test(path))) empty = true;
      for (let i = 0; i < value.length && !limited; i++) visit(value[i], path + "[" + i + "]", depth+1);
      return;
    }
    const fields: Record<string,string> = {};
    const children: [unknown,string][] = [];
    for (const [raw, v] of Object.entries(value)) {
      const key = normalize(raw);
      if (key === "referenceid" && !("customerDetail" in value && "deliveryDetail" in value)) continue;
      if (depth === 0 && key === "status" && /^(error|failed|unauthorized|forbidden|4\d\d|5\d\d)$/i.test(String(v))) failed = true;
      if (depth < 2 && (["success","ok"].includes(key) && v === false ||
          ["error","errors"].includes(key) && v && (!Array.isArray(v) || v.length))) failed = true;
      if (["hasmore","hasnextpage","nextpage","nextpagetoken","totalpages","pagesize","pagination","totalcount"].includes(key)) paging = true;
      // Record field names for mapping new shapes without storing arbitrary scalar values.
      const label = /^[A-Za-z_][A-Za-z_ -]{0,47}$/.test(raw) ? raw : "*";
      const child = path + "." + label;
      if (shape.size < 120) shape.add(child.replace(/\[\d+\]/g, "[]") + (Array.isArray(v) ? "[]" : ""));
      if (v && typeof v === "object") children.push([v,child]);
      else if (Object.hasOwn(byField,key) && label !== "*" && v != null && String(v).trim()) {
        if ((typeof v === "number" && !Number.isSafeInteger(v)) || String(v).length > 120 || String(v).includes("\0")) { limited = true; break; }
        fields[label] = String(v).trim();
      }
    }
    // Never combine different objects into an assumed order / delivery relationship.
    if (Object.keys(fields).length && !(depth === 0 && children.length && Object.keys(fields).every(k => normalize(k) === "status"))) {
      rows.push({ path, fields });
    }
    for (const [child, name] of children) visit(child, name, depth+1);
  }
  visit(payload,"$",0);
  if (failed) return null;
  const state = limited || paging ? "partial" : rows.length ? "observed" : empty ? "empty" : "unmapped";
  return { state, evidence: { rows, shape: [...shape], limited, paging } };
}
