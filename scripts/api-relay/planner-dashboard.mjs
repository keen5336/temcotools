import { plannerBoardColumns, plannerDetailColumns } from "./planner-columns.mjs";
import { plannerSchedule, dispatchSchedule, readPlannerManifest, plannerXml } from "./planner-manifest.mjs";

export const archiveSchedule = "MDO3PLShakopee_Archive";

// Both screens are served from /RP/. Inspect the signed-in document and
// same-origin frames only. Never use the opener (it may be a different date).
export function plannerPage(root = window) {
  const queue = [root];
  let dashboard;
  for (let index = 0; index < queue.length && index < 100; index++) {
    const frame = queue[index];
    try {
      if (frame.location.origin !== root.location.origin) continue;
      const doc = frame.document;
      if (doc.querySelector("table.BIG-TABLES td.LOG-INFOTEXT") &&
          /route\s+manifest/i.test(doc.title + " " + doc.body.textContent)) return { kind: "print", doc };
      const c = frame.cookies;
      if (c?.MenuID === "Home.Dashboard" && c.CurrentScheduleKey && c.GolbalDTFilterRange) {
        const [from, to] = c.GolbalDTFilterRange.split("|").map(d => d.slice(0, 10));
        if (!dashboard || frame.page?.routesTree) dashboard = {
          kind: "dashboard", frame, doc, schedule: c.CurrentScheduleKey,
          date: from === to && /^\d{4}-\d\d-\d\d$/.test(from) ? from : "",
        };
      }
      for (let i = 0; i < frame.frames.length; i++) queue.push(frame.frames[i]);
    } catch { /* Cross-origin or navigating frame. */ }
  }
  return dashboard || { kind: "unknown" };
}

export function plannerForm(c, kind, value) {
  if (!c.STKN || !c.CompanyName || c.MenuID !== "Home.Dashboard") {
    throw new Error("Refresh Route Planner and open Connect Temco on the dashboard again.");
  }
  const fields = kind === "schedule" ? {
    ServerCommandTask: "SwitchSchedule", SelectedScheduleKey: value,
  } : kind === "archiveNext" ? {
    ServerCommandTask: "PageRoutes", routesTree_SortBy: "FWRoute.ProjectedEndDate", routesTree_SortOrder: 1,
    routesTree_PageNumber: value, routesTree_SelCol: plannerBoardColumns, routesTree_PageSize: 30,
  } : kind === "board" ? {
    ServerCommandTask: "GetHomePageData", CommandNames: "PageRoutes",
    routesTree_SortBy: "FWRoute.ProjectedEndDate", routesTree_SortOrder: 1,
    routesTree_PageNumber: value, routesTree_SelCol: plannerBoardColumns, routesTree_PageSize: 30, routesTree_FilterType: 5,
  } : {
    ServerCommandTask: "PageRouteDetail(1)", routeDetail1Tree_SortBy: "FWDriver.DriverName",
    routeDetail1Tree_SortOrder: 1, routeDetail1Tree_SelCol: plannerDetailColumns,
    routeDetail1Tree_PageSize: 30, routeDetail1Tree_RouteID: value.join(", "),
  };
  return new URLSearchParams({
    SessionID: String(c.SessionID), RequestID: "*", MenuID: "Home.Dashboard",
    UIFAspRequest: 1, Trace: 0, RecordTests: 0, ...fields,
    CompanyName: c.CompanyName, LoginName: String(c.LoginName), STKN: c.STKN,
  });
}

export function assertPlannerDate(page, date, schedule = plannerSchedule) {
  if (page.kind !== "dashboard" || page.schedule !== schedule || !date || page.date !== date) {
    throw new Error("The Route Planner schedule or date changed. Refresh and preview again.");
  }
}

const filterPage = "DataFilters.Filtering.Filtering";
const dateSelectionError = "Route Planner did not confirm the requested date. Refresh the dashboard and check Data Filters.";

// These are the same form posts made by Specific Date. Reuse the signed-in
// session's form state on /RP/ only. Never render or execute the returned HTML.
function plannerFormState(html, menu, schedule) {
  const match = html.match(/\bvar cookies\s*=\s*(\{[^\r\n]*?\})\s*;\s*<\/script>/i);
  let state;
  try { state = match && JSON.parse(match[1]); } catch { /* invalid or expired session */ }
  if (!state?.STKN || state.MenuID !== menu || state.Page !== menu || state.CurrentScheduleKey !== schedule ||
      (menu === filterPage && state.TargetScheduleKey !== schedule)) throw new Error(dateSelectionError);
  return state;
}

export function plannerSpecificDate(date) {
  const [year, month, day] = date.split("-");
  // At 00:00 Central use the offset before any 02:00 DST transition.
  const centralHour = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago", hour: "2-digit", hourCycle: "h23",
  }).format(new Date(date + "T06:00:00Z"));
  return {
    DateFilterSelect: "7", SpecificDate: [month, day, year].join("/"),
    "SpecificDate en-us": date + "T00:00:00",
    "SpecificDate UTC": date + (centralHour === "01" ? "T05:00:00" : "T06:00:00"),
  };
}

function plannerStateForm(state, fields) {
  const form = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...state, ...fields })) {
    if (typeof value === "string") form.set(key, value);
  }
  return form;
}

export function plannerDateRange(fromDay, toDay) {
  const result = { DateFilterSelect: "5" };
  for (const [field, day] of [["FromDate", fromDay], ["ToDate", toDay]]) {
    const specific = plannerSpecificDate(day);
    const [year, month, d] = day.split("-");
    result[field] = [+month, +d, year].join("/");
    for (const suffix of [" en-us", " UTC"]) result[field + suffix] = specific["SpecificDate" + suffix];
  }
  return result;
}

async function setPlannerDate(state, schedule, date, post, end) {
  const form = plannerFormState(await post(plannerStateForm(state, {
    Page: filterPage, MenuID: "Home.Dashboard", Command: "", CommandLabel: "",
    RequestingPageID: "Home.Dashboard", WindowName: "windowPopup",
    RequestingWindowName: "windowMain", TargetWindow: "windowPopup",
    UIF_RefContextFields: "PageID=Home.Dashboard;ContextFields=1;",
  })), filterPage, schedule);
  const specific = end ? plannerDateRange(date, end) : plannerSpecificDate(date);
  const saved = plannerFormState(await post(plannerStateForm(form, {
    Command: "Save", CommandLabel: "Save", RequestingWindowName: "windowPopup",
    TargetWindow: "windowPopup", UIF_ignore: "", ...specific,
  })), filterPage, schedule);
  if (!saved.FilterID || saved.LastCommand !== "Save") throw new Error(dateSelectionError);
  // Finish the normal filter round trip without navigating away from the relay.
  return plannerFormState(await post(plannerStateForm(saved, {
    Page: "Home.Dashboard", WindowName: "windowMain", TargetWindow: "windowMain",
    ...(end ? { FromDate: specific.FromDate, ToDate: specific.ToDate } : { SpecificDate: specific.SpecificDate }),
    DateFilterSelect: specific.DateFilterSelect,
  })), "Home.Dashboard", schedule);
}

export async function selectPlannerView(c, date, schedule, post, progress, Parser = DOMParser, forceSpecificDate = false, end = "") {
  if (end ? schedule !== archiveSchedule : ![plannerSchedule, dispatchSchedule].includes(schedule)) throw new Error(dateSelectionError);
  const state = { ...c };
  const view = {};
  if (state.CurrentScheduleKey !== schedule) {
    progress("Switching Route Planner to " + (schedule === archiveSchedule ? "Archive" : schedule === dispatchSchedule ? "Dispatch" : "Planning") + "…");
    const xml = plannerXml(await post(plannerForm(c, "schedule", schedule)), Parser);
    const cookie = xml.getElementsByTagName("Cookie")[0];
    if (cookie?.getAttribute("CurrentScheduleKey") !== schedule || !cookie.getAttribute("GolbalDTFilterRange")) {
      throw new Error(dateSelectionError);
    }
    // Mirror the small set of dashboard fields returned by SwitchSchedule.
    for (const key of ["CurrentScheduleKey", "ScheduleType", "GolbalDTFilterRange", "UseTerritoryAssignment",
      "UseLinkOrders", "DisableOptAll", "MinTemperature", "MaxTemperature", "UseDefLocForSimpleOrder",
      "UseLoadOptimizationCheck", "EnablePublishToWGLN", "EnablePublishToLocal", "EnablePublishMessage",
      "EnablePublishDirections"]) {
      if (cookie.hasAttribute(key)) view[key] = cookie.getAttribute(key);
    }
    if (view.ScheduleType) view.CurrentScheduleType = view.ScheduleType;
    Object.assign(state, view);
  }
  const range = date + "T00:00:00|" + (end || date) + "T23:59:59";
  // The rolling "Today" filter can have a different cutoff even when its
  // displayed range matches. Day Summary always requests Specific Date.
  if (forceSpecificDate || state.GolbalDTFilterRange !== range) {
    progress("Selecting " + date + " in Route Planner…");
    const selected = await setPlannerDate(state, schedule, date, post, end);
    if (selected.GolbalDTFilterRange !== range) throw new Error(dateSelectionError);
    view.GolbalDTFilterRange = range;
  }
  return view;
}

function showPlannerView(frame, view) {
  if (!Object.keys(view).length) return;
  const page = frame.page;
  for (const [key, value] of Object.entries(view)) {
    if (page?.setCookie) page.setCookie(key, value);
    else frame.cookies[key] = value;
  }
  // Refresh the dashboard behind Actions using its native switch handlers.
  if (view.CurrentScheduleKey) page?.switchScheduleWidget?.jSelectField?.val(view.CurrentScheduleKey);
  page.FILTER_CHANGED = true;
  page.reset();
  if (view.CurrentScheduleKey) page.switchScheduleHandle?.();
  if (page.getWholePageTitle) page.setupMainWidnowPageTitle?.(page.getWholePageTitle(), true);
  page.switchScheduleWidget?.setSubHeadingText?.();
  page.quickFindWidget?.hide?.();
  page.closeBottomWindowAndRestoreQC?.();
}

export async function runPlannerRead(page, date, schedule, progress, signal, read = readPlannerManifest, forceSpecificDate = false, end = "") {
  const expectedDay = end && date !== end ? "" : date;
  const checkRange = () => {
    if (end && page.frame.cookies.GolbalDTFilterRange !== date + "T00:00:00|" + end + "T23:59:59") throw new Error("Archive range changed. Restart the sync.");
  };
  const verify = (expected, day) => {
    const current = plannerPage();
    if (current.doc !== page.doc || current.schedule !== expected || current.date !== day) {
      throw new Error("Dashboard changed. Open Connect Temco again.");
    }
  };
  const post = async body => {
    const response = await page.frame.fetch(new URL("/RP/", location.origin), {
      method: "POST", body, headers: { "Content-Type": "application/x-www-form-urlencoded" },
      credentials: "same-origin", mode: "same-origin", redirect: "error", cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
    });
    if (!response.ok) throw new Error("Route Planner returned HTTP " + response.status + ". Check your session and retry.");
    return response.text();
  };
  const current = plannerPage();
  if (current.kind !== "dashboard" || current.doc !== page.doc) throw new Error("Open Connect Temco on the dashboard again.");
  if (forceSpecificDate || current.schedule !== schedule || current.date !== date) {
    if (typeof page.frame.page?.reset !== "function") throw new Error("Wait for the dashboard to load and preview again.");
    try {
      const view = await selectPlannerView(page.frame.cookies, date, schedule, body => {
        verify(current.schedule, current.date);
        return post(body);
      }, progress, DOMParser, forceSpecificDate, end);
      verify(current.schedule, current.date);
      showPlannerView(page.frame, view);
    } catch (error) {
      throw new Error(error.message + " Refresh Route Planner before using the board. The session view may have changed.");
    }
  }
  const payload = await read(date, async (kind, value) => {
    verify(schedule, expectedDay);
    checkRange();
    return plannerXml(await post(plannerForm(page.frame.cookies, kind, value)));
  }, progress, schedule);
  verify(schedule, expectedDay);
  checkRange();
  return payload;
}
