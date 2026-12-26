export const plannerSchedule = "MDO3PLShakopee_Planning";
export const dispatchSchedule = "MDO3PLShakopee_Dispatch";

export function scheduleForDate(date, today) {
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date || date < today) {
    throw new Error("Choose today or a future dispatch date.");
  }
  return date === today ? dispatchSchedule : plannerSchedule;
}

export function plannerXml(text, Parser = DOMParser) {
  if (!text || /<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error("Sign in to Route Planner and refresh the dashboard.");
  const doc = new Parser().parseFromString(text, "application/xml");
  if (!doc.documentElement || doc.getElementsByTagName("parsererror").length || doc.getElementsByTagName("Error").length) {
    throw new Error("Route Planner returned an error. Refresh the dashboard and try again.");
  }
  return doc;
}

function plannerNodes(parent, tag) {
  return Array.from(parent.getElementsByTagName(tag));
}
function plannerCount(el, field) {
  const value = el.getAttribute(field);
  if (!/^\d+$/.test(value)) throw new Error("Route Planner omitted " + field + ". Try the printed manifest.");
  return Number(value);
}
export function plannerBoard(doc, page, schedule = plannerSchedule) {
  const output = plannerNodes(doc, "Output").find(el => el.getAttribute("Type") === "listRoutes");
  if (!output || plannerCount(output, "PageNum") !== page) throw new Error("The dashboard did not return the requested page.");
  const pages = plannerCount(output, "TotalPageNum");
  const total = plannerCount(output, "TotalRecordsNum");
  if (pages > 50 || !pages || !total) throw new Error("Check the selected date and filters. No usable route list was returned.");
  const rows = plannerNodes(output, "FWRoute").map(r => {
    const id = r.getAttribute("RouteID");
    if (r.getAttribute("ScheduleKey") !== schedule || !/^\d+$/.test(id)) {
      throw new Error("Route Planner returned the wrong schedule. Refresh the dashboard and preview again.");
    }
    const count = r.getAttribute("NumberOfStops") ? plannerCount(r, "NumberOfStops") : 0;
    if (!count && plannerCount(r, "NumberOfCustomers") > 0) throw new Error("Missing stops for route " + id + ".");
    return { id, count, resource: r.getAttribute("ResourceKey"), driver: r.getAttribute("DriverName") || "",
      meters: r.getAttribute("ProjectedDistance"), seconds: r.getAttribute("ProjectedElapsedTime"), end: r.getAttribute("ProjectedEndDate") };
  });
  return { pages, total, rows };
}

export function plannerRouteGroups(doc, expected, date, schedule) {
  const routes = plannerNodes(doc, "DocRouteDetail");
  const pending = new Map(expected.map(r => [r.id, r]));
  if (!expected.length || routes.length !== expected.length) throw new Error("Missing routes in Route Planner. Refresh and preview again.");
  return routes.map(r => {
    const id = r.getAttribute("RouteID");
    const board = pending.get(id);
    pending.delete(id);
    const start = r.getAttribute("ProjectedStartDate") || "";
    if (!board || !board.resource || r.getAttribute("ResourceKey") !== board.resource ||
        (r.getAttribute("DriverName") || "") !== board.driver || r.getAttribute("ScheduleKey") !== schedule ||
        !start.startsWith(date + "T")) throw new Error("Route, date or driver changed. Check the dashboard and preview again.");
    const summaries = plannerNodes(r, "TripSummary");
    const raw = plannerNodes(r, "FWStop").filter(s => !["0", "1"].includes(s.getAttribute("Type")));
    if (raw.length !== board.count || plannerCount(r, "NumberOfStops") !== raw.length || !summaries.length ||
        summaries.reduce((n, t) => n + plannerCount(t, "NumberOfStops"), 0) !== raw.length) {
      throw new Error("Incomplete stop list on route " + id + ". Preview again.");
    }
    if (new Set(raw.map(s => plannerCount(s, "StopNumber"))).size !== raw.length) {
      throw new Error("Duplicate stop numbers on route " + id + ". Preview again.");
    }
    return { route: r, id, board, start, raw, summaries };
  });
}

export function plannerRoutes(doc, expected, date, schedule = plannerSchedule) {
  return plannerRouteGroups(doc, expected, date, schedule).map(({ route: r, id, board, start, raw, summaries }) => {
    // STH pickup and dropoff carry the same lines. Count only the delivery.
    const drops = raw.filter(s => ["3", "67"].includes(s.getAttribute("Type")));
    const pickups = raw.filter(s => s.getAttribute("Type") === "66");
    if (!drops.length || drops.length + pickups.length !== raw.length ||
        drops.length !== summaries.reduce((n, t) => n + plannerCount(t, "NumberOfDropoffs"), 0) ||
        pickups.some(p => !p.getAttribute("OrderKey") || !drops.some(s => s.getAttribute("Type") === "67" &&
          s.getAttribute("OrderKey") === p.getAttribute("OrderKey")))) {
      throw new Error("Unrecognized or incomplete stops on route " + id + ". Review the printed manifest.");
    }
    const stops = drops.map(s => {
      const field = name => (s.getAttribute(name) || "").trim();
      const customerOrderNumber = field("UDFString2");
      const dwoNumber = field("UDFString1");
      const orderKey = field("OrderKey");
      const msn = field("UDFString9");
      const items = plannerNodes(s, "FWOrderLine").map(line => {
        const sku = (line.getAttribute("UDFString1") || "").trim();
        const description = (line.getAttribute("ProductName") || "").trim();
        const quantity = line.getAttribute("Quantity");
        if (!sku || !description || !/^\d+(?:\.0+)?$/.test(quantity) || Number(quantity) > 9999) {
          throw new Error("Missing SKU, product or quantity on route " + id + ". Try the printed manifest.");
        }
        // Match the report importer, including zero-quantity service rows.
        return { sku, description, qty: Math.max(1, Number(quantity)) };
      });
      if (!orderKey || !customerOrderNumber || !dwoNumber || !items.length) {
        throw new Error("Missing order details on route " + id + ". Use the printed manifest if this persists.");
      }
      return { stopNumber: plannerCount(s, "StopNumber"), stopType: field("Type") === "67" ? "ComplexDropoff" : "Dropoff",
        orderKey, customerOrderNumber, dwoNumber, serviceType: field("UDFString3"),
        msnNumber: /^[A-Z0-9]{10}(;[A-Z0-9]{10})+$/i.test(msn) ? msn.replaceAll(";", "") : msn || null,
        clientName: field("Name"), address: ["Address", "ShipCity", "ShipState", "ShipZipcode"].map(field).filter(Boolean).join(" "),
        eta: field("PlannedArrivedDate") || null, etd: field("PlannedDepartedDate") || null, items };
    });
    return { routeId: id, resourceKey: board.resource, driverName: board.driver || null,
      totalDistance: board.meters && Number.isFinite(+board.meters) ? (+board.meters / 1000).toFixed(2) : null,
      totalElapsedTime: board.seconds && Number.isFinite(+board.seconds) ? (+board.seconds / 3600).toFixed(2) : null,
      leaveTime: r.getAttribute("ProjectedDepartedDate") || start, returnTime: board.end || r.getAttribute("PlannedEndDate"), stops };
  });
}

export async function readPlannerRoutes(date, request, progress, schedule, parseBatch) {
  const board = [];
  let pages, total;
  for (let page = 1; page <= (pages || 1); page++) {
    progress("Reading " + (schedule === dispatchSchedule ? "Dispatch" : "Planning") + " routes · page " + page);
    const result = plannerBoard(await request("board", page), page, schedule);
    if (page > 1 && (pages !== result.pages || total !== result.total)) throw new Error("Route list changed. Preview again.");
    ({ pages, total } = result);
    board.push(...result.rows);
  }
  if (board.length !== total || new Set(board.map(r => r.id)).size !== total) throw new Error("Incomplete or duplicate route list. Refresh the dashboard.");
  const active = board.filter(r => r.count > 0);
  if (!active.length) throw new Error("No active delivery routes for this date. Check the schedule in Route Planner.");
  const routes = [];
  for (let i = 0; i < active.length; i += 30) {
    const batch = active.slice(i, i + 30);
    progress("Reading stops · " + (i + batch.length) + " of " + active.length + " routes");
    routes.push(...parseBatch(await request("details", batch.map(r => r.id)), batch, date, schedule));
  }
  return routes;
}

export async function readPlannerManifest(date, request, progress, schedule = plannerSchedule) {
  const routes = await readPlannerRoutes(date, request, progress, schedule, plannerRoutes);
  return { manifestDate: date, sourceLabel: "Route Planner dashboard", routes };
}
