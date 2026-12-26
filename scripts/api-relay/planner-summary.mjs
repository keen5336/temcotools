import { dispatchSchedule, plannerRouteGroups, readPlannerRoutes } from "./planner-manifest.mjs";

// Route Planner sends both "YYYY-MM-DD HH:mm:ss" and ISO local times.
// Compare warehouse wall clocks without depending on the device's timezone.
function dispatchClock(value) {
  const match = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)(?:\.\d+)?$/.exec(value);
  if (!match) return null;
  const stamp = match[1] + "T" + match[2];
  const time = Date.parse(stamp + "Z");
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(stamp) ? time : null;
}

function dispatchStop(stop) {
  const field = key => (stop.getAttribute(key) || "").trim();
  const status = field("FinalServiceStatus") || field("Status");
  const arrived = dispatchClock(field("ArrivedDate"));
  const close = dispatchClock(field("WindowClose")) ?? dispatchClock(field("GenWindowClose"));
  const actual = field("ActualServiceDuration");
  const duration = /^\d+$/.test(actual) ? Number(actual) : null;
  const finished = dispatchClock(field("CompletedDate")) !== null ||
    ["3", "6", "9", "10", "11", "12", "13", "19"].includes(status);
  const windowed = arrived !== null && close !== null;
  const timed = finished && duration !== null;
  return {
    total: true, open: !finished, timed, windowed,
    missed: status === "9", exception: status === "6",
    late: windowed && arrived > close, short: timed && duration < 300,
  };
}

// Retain only counts per driver. No order, address or stop detail is needed.
function dispatchCounts(rows) {
  const counts = { total: 0, missed: 0, late: 0, short: 0, exception: 0, open: 0, timed: 0, windowed: 0 };
  for (const row of rows) {
    for (const key of Object.keys(counts)) counts[key] += Number(row[key]);
  }
  return counts;
}

function dispatchRoutes(doc, expected, date, schedule) {
  return plannerRouteGroups(doc, expected, date, schedule).map(({ id, board, route, raw }) => {
    const depots = new Set(["5288", route.getAttribute("InitialLocationKey"), route.getAttribute("FinalLocationKey")].filter(Boolean));
    const stops = [];
    for (const stop of raw) {
      const type = stop.getAttribute("Type");
      const location = stop.getAttribute("LocationKey")?.trim();
      if (depots.has(location)) continue;
      // 66 is the STH origin leg. 67 is the corresponding customer visit.
      // Allow a simple pickup only at an identified non-depot location.
      if (type === "3" || type === "67" || (type === "2" && location)) stops.push(dispatchStop(stop));
    }
    const truck = board.resource.match(/3PLShakopee_(\d+)/i)?.[1];
    return { id, truck: truck ? "Truck " + truck : board.resource, driver: board.driver || "Driver unassigned",
      counts: dispatchCounts(stops) };
  });
}

export async function readDispatchSummary(date, request, progress, schedule = dispatchSchedule) {
  if (schedule !== dispatchSchedule) throw new Error("Day Summary requires the Dispatch schedule.");
  const routes = await readPlannerRoutes(date, request, progress, schedule, dispatchRoutes);
  const counts = dispatchCounts(routes.map(route => route.counts));
  if (!counts.total) throw new Error("No customer stops found. Check the Dispatch date.");
  return { date, routes, counts };
}

const dispatchMetrics = [
  ["missed", "Missed"], ["late", "Late arrivals"], ["short", "Under 5 minutes"], ["exception", "Exceptions"],
];

function renderDispatchSummary(output, report, make) {
  const { counts, routes } = report;
  const header = make("div", "tf-row");
  header.append(make("h2", "", routes.length + " routes · " + counts.total + " customer stops"),
    make("span", "tf-muted", counts.open + " still open"));
  const cards = make("div", "tf-day-metrics");
  const table = make("table", "tf-day-list");
  table.setAttribute("aria-label", "Dispatch by driver");
  const head = table.createTHead().insertRow();
  head.append(make("th", "", "Driver / truck"), make("th", "", "Stops"));
  for (const [key, label] of dispatchMetrics) {
    const metric = make("div");
    metric.append(make("span", "", label), make("strong", "", String(counts[key])));
    cards.append(metric);
    head.append(make("th", "", label));
  }
  const body = table.createTBody();
  for (const route of routes) {
    const row = body.insertRow();
    const driver = make("th", "", route.driver);
    driver.scope = "row";
    driver.append(make("div", "tf-muted", route.truck));
    row.append(driver, make("td", "", String(route.counts.total)));
    for (const [key] of dispatchMetrics) {
      const cell = row.insertCell();
      cell.append(make("span", route.counts[key] ? "tf-day-flag" : "", String(route.counts[key])));
    }
  }
  const wrap = make("div", "tf-day-table");
  wrap.append(table);
  output.replaceChildren(header, cards, make("p", "tf-muted",
    "Compared " + counts.windowed + " arrivals with window close and checked " + counts.timed +
    " service durations. Missing times are excluded. A stop can count in more than one category."), wrap);
}

// Separate controls keep Dispatch results out of the manifest save path.
export function mountDispatchSummary({ page, nav, item, heading, make, button, signal, resetManifest }) {
  const manifest = heading.parentElement;
  const section = make("section", "tf-inner tf-day");
  section.hidden = true;
  manifest.after(section);
  const launch = button("Day Summary", () => switchTab(true));
  nav.insertBefore(launch, item.nextSibling);
  item.onclick = () => switchTab(false);
  const card = make("section", "tf-card");
  const row = make("div", "tf-row");
  const date = make("input");
  date.type = "date";
  date.required = true;
  date.setAttribute("aria-label", "Dispatch date for Day Summary");
  function centralDate() {
    return new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Chicago" }).format(new Date());
  }
  const today = button("Today", () => { date.value = centralDate(); reset(); });
  const run = button("Run summary", runSummary, "tf-primary");
  const status = make("p", "tf-muted");
  status.setAttribute("role", "status");
  const output = make("section", "tf-card tf-day-results");
  output.hidden = true;
  row.append(date, today, run);
  card.append(make("h2", "", "Dispatch date"), row,
    make("p", "tf-muted", "Uses Specific Date on Shakopee Dispatch and leaves the dashboard on that date. Customer stops only. Warehouse pickups are excluded."), status);
  section.append(make("h1", "", "Day Summary"), card, output);
  function switchTab(day) {
    if (day === !section.hidden || run.disabled || item.disabled || launch.disabled) return;
    if (day) {
      resetManifest();
      date.max = centralDate();
      if (!date.value) date.value = date.max;
    }
    manifest.hidden = day;
    section.hidden = !day;
    (day ? launch : item).setAttribute("aria-current", "page");
    (day ? item : launch).removeAttribute("aria-current");
    section.parentElement.scrollTop = 0;
  }
  function reset() {
    output.hidden = true;
    output.replaceChildren();
    status.textContent = "";
    run.textContent = "Run summary";
  }
  date.oninput = reset;
  async function runSummary() {
    date.max = centralDate();
    if (run.disabled || !date.reportValidity()) return;
    reset();
    const selected = date.value;
    run.disabled = item.disabled = date.disabled = today.disabled = true;
    run.textContent = "Reading Dispatch…";
    try {
      const report = await runPlannerRead(page, selected, dispatchSchedule,
        message => { status.textContent = message; }, signal, readDispatchSummary, true);
      renderDispatchSummary(output, report, make);
      output.hidden = false;
      status.textContent = "Dispatch · " + selected + " · Updated " + new Date().toLocaleTimeString("en-US",
        { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" }) + " CT";
    } catch (error) {
      status.textContent = error.message || "Unable to read Dispatch. Refresh Route Planner and try again.";
    } finally {
      run.disabled = item.disabled = date.disabled = today.disabled = false;
      run.textContent = output.hidden ? "Run summary" : "Refresh summary";
    }
  }
  return launch;
}
