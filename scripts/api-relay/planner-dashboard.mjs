import { plannerBoardColumns, plannerDetailColumns } from "./planner-columns.mjs";
import { plannerSchedule, readPlannerManifest, plannerXml } from "./planner-manifest.mjs";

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
  const fields = kind === "board" ? {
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

export function assertPlannerDate(page, date) {
  if (page.kind !== "dashboard" || page.schedule !== plannerSchedule || !date || page.date !== date) {
    throw new Error("In Route Planner, set Data Filters to Shakopee Planning and Specific Date " + date +
      ". Save, then run Connect Temco again.");
  }
}

export async function previewPlanning(page, date, progress, signal) {
  const verify = () => {
    const current = plannerPage();
    assertPlannerDate(current, date);
    if (current.doc !== page.doc) throw new Error("Dashboard changed. Open Connect Temco again.");
  };
  const payload = await readPlannerManifest(date, async (kind, value) => {
    verify();
    const body = plannerForm(page.frame.cookies, kind, value);
    const response = await page.frame.fetch(new URL("/RP/", location.origin), {
      method: "POST", body, headers: { "Content-Type": "application/x-www-form-urlencoded" }, credentials: "same-origin", mode: "same-origin", redirect: "error", cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
    });
    if (!response.ok) throw new Error("Route Planner returned HTTP " + response.status + ". Check your session and retry.");
    return plannerXml(await response.text());
  }, progress);
  verify();
  return payload;
}
