import { archiveSchedule } from "./planner-dashboard.mjs";
import { customerVisits, dispatchCounts, dispatchStop } from "./planner-summary.mjs";

function archiveNumber(el, key, required = false) {
  const raw = el.getAttribute(key);
  if (!raw && !required) return null;
  if (!/^\d+(\.\d+)?$/.test(raw)) throw new Error("Invalid Archive field " + key + ".");
  return Number(raw);
}

export function archiveBoard(doc, page, fromDay, toDay) {
  const output = Array.from(doc.getElementsByTagName("Output")).find(n => n.getAttribute("Type") === "listRoutes");
  if (!output || archiveNumber(output, "PageNum", true) !== page) throw new Error("Archive returned a different page.");
  const pages = archiveNumber(output, "TotalPageNum", true);
  const total = archiveNumber(output, "TotalRecordsNum", true);
  if (!total) throw new Error("No archived routes in this date range.");
  if (pages !== Math.ceil(total / 30) || pages > 1000) throw new Error("Unexpected page count. Try a shorter date range.");
  const rows = Array.from(output.getElementsByTagName("FWRoute")).map(r => {
    const get = key => r.getAttribute(key)?.trim() || null;
    const resource = get("ResourceKey");
    const [, truck, mm, dd, yyyy] = resource?.match(/3PLShakopee_(\d+)_(\d\d)(\d\d)(\d{4})_/i) || [];
    const start = get("ActualStartDate");
    const end = get("ProjectedEndDate");
    const day = yyyy ? [yyyy, mm, dd].join("-") : (start || end || "").slice(0, 10);
    if (get("ScheduleKey") !== archiveSchedule || !/^\d+$/.test(get("RouteID")) || day < fromDay || day > toDay) {
      throw new Error("Unexpected schedule, route or date. Verify the Archive filters and try again.");
    }
    return {
      routeId: get("RouteID"), day, resource, truck: truck || get("TruckKey"),
      driverId: get("DriverID"), driverKey: get("DriverKey"), driver: get("DriverName"),
      start, end, status: get("LastReportedStatus"), customers: archiveNumber(r, "NumberOfCustomers"),
      stops: archiveNumber(r, "NumberOfStops", true), meters: archiveNumber(r, "ProjectedDistance"),
      elapsed: archiveNumber(r, "ProjectedElapsedTime"), work: archiveNumber(r, "ProjectedWorkTime"),
    };
  });
  if (rows.length !== Math.min(30, total - (page - 1) * 30)) throw new Error("Incomplete Archive page. Retry this range.");
  return { rows, pages, total };
}

export function archiveDetails(doc, expected) {
  const pending = new Map(expected.map(row => [row.routeId, row]));
  const details = Array.from(doc.getElementsByTagName("DocRouteDetail")).map(route => {
    const routeId = route.getAttribute("RouteID");
    const board = pending.get(routeId);
    pending.delete(routeId);
    if (!board || route.getAttribute("ScheduleKey") !== archiveSchedule ||
        (route.getAttribute("DriverID") || null) !== board.driverId ||
        (route.getAttribute("ResourceKey") || null) !== board.resource) {
      throw new Error("Archive assignment changed. Sync this range again.");
    }
    const raw = Array.from(route.getElementsByTagName("FWStop")).filter(s => !["0", "1"].includes(s.getAttribute("Type")));
    if (raw.length !== board.stops || new Set(raw.map(s => s.getAttribute("StopNumber"))).size !== raw.length) {
      throw new Error("Incomplete stop details for route " + routeId + ".");
    }
    const visits = customerVisits(route, raw);
    const service = key => visits.map(s => archiveNumber(s, key)).filter(n => n !== null);
    const planned = service("ServiceDuration");
    const actual = service("ActualServiceDuration");
    const sum = values => values.reduce((total, n) => total + n, 0);
    return { routeId, metrics: { ...dispatchCounts(visits.map(dispatchStop)), planned: planned.length,
      plannedSeconds: sum(planned), actualSeconds: sum(actual) } };
  });
  if (pending.size) throw new Error("Missing route details. Restart this range to resume.");
  return details;
}

// Re-read the lightweight index on resume. Page boundaries can move when a route is archived.
export async function syncArchive({ fromDay, toDay, mode }, request, send, progress, signal) {
  const seen = new Set();
  const pending = [];
  let total, runId, receipt;
  async function read(kind, value) {
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      try { return await request(kind, value); }
      catch (e) {
        if (attempt >= 2 || !(e instanceof TypeError || e.name === "TimeoutError" || /HTTP (429|5\d\d)/.test(e.message))) throw e;
        progress("Route Planner is busy. Retrying…");
        await new Promise(resolve => setTimeout(resolve, 1500 * (attempt + 1)));
      }
    }
  }
  for (let page = 1; ; page++) {
    progress("Reading Archive page " + page + (total ? " of " + Math.ceil(total / 30) : "") + "…");
    const board = archiveBoard(await read(page === 1 ? "board" : "archiveNext", page), page, fromDay, toDay);
    if (page === 1) {
      total = board.total;
      ({ runId } = await send({ action: "start", fromDay, toDay, mode, total }));
    }
    for (const row of board.rows) {
      if (board.total !== total || seen.has(row.routeId)) throw new Error("Archive changed during sync. Restart the range.");
      seen.add(row.routeId);
    }
    receipt = await send({ action: "page", runId, page, rows: board.rows });
    pending.push(...board.rows.filter(row => receipt.needed.includes(row.routeId)));
    if (page === board.pages) break;
  }
  if (seen.size !== total) throw new Error("Incomplete Archive index. Restart the range.");
  for (let i = 0; i < pending.length; i += 30) {
    const batch = pending.slice(i, i + 30);
    progress("Saved " + total + " routes · Reading customer stops for routes " + (i + 1) + "–" + (i + batch.length) + " of " + pending.length);
    const details = archiveDetails(await read("details", batch.map(row => row.routeId)), batch);
    receipt = await send({ action: "details", runId, details });
  }
  if (!receipt.complete) throw new Error("Some pages are still pending. Retry this range.");
  return receipt;
}
