import type { SessionData } from "@/lib/session";
import { needsReview, type Employee, type Review } from "@/lib/disciplinary";
import type { PointEvent } from "@/lib/employee-points";
import { roster, savedReviews } from "@/lib/disciplinary-store";
import { OAuthError } from "./config";

type Filter = {
  employeeCode?: string;
  caseId?: string;
  search?: string;
  source?: string;
  state?: string;
  offset?: number;
  limit?: number;
};
const points = (n: number | null) => (n === null ? null : n / 100);
function exception(event: PointEvent) {
  return {
    key: event.key,
    date: event.date,
    kind: event.kind,
    changes: event.changes.map(
      ({ value, expires, overridden, missing, at }) => ({
        points: points(value),
        expires,
        overridden,
        missing,
        observedAt: at,
      }),
    ),
  };
}

function summary(e: Employee) {
  return {
    employeeCode: e.code,
    employeeName: e.name,
    warningCount: e.warnings.length,
    annualPoints: e.points ? points(e.points.total) : null,
    throughDate: e.points?.throughDate ?? null,
  };
}
function caseSummary(c: Review, e?: Employee) {
  return {
    caseId: c.id,
    employeeCode: c.incidents[0].code,
    employeeName: e?.name ?? null,
    source: c.incidents[0].source,
    state: c.state,
    incidentCount: c.incidents.length,
    area: c.draft.area,
    level: c.draft.level,
    updatedAt: c.updatedAt,
    revision: c.revision,
    evidenceChanged: !e || needsReview(e, c),
    ...(c.incidents[0].source === "Manual"
      ? { title: c.incidents[0].title, incidentDate: c.incidents[0].date }
      : {}),
  };
}
function page<T>(items: T[], { offset = 0, limit = 25 }: Filter) {
  return {
    total: items.length,
    offset,
    nextOffset: offset + limit < items.length ? offset + limit : null,
    items: items.slice(offset, offset + limit),
  };
}
function missing(): never {
  throw new OAuthError("invalid_request", "No matching saved record.", 404);
}

// Only called after strict action schema validation and live MCP authentication.
// Driver Managers have interactive access. MCP separately requires an active admin.
export async function readEmployeeData(
  action: string,
  input: Filter,
  actor: SessionData,
  scopes: readonly string[],
) {
  if (
    process.env.TEMCO_DEV_MODE ||
    actor.role !== "admin" ||
    !actor.isActive ||
    !scopes.includes("temco.read")
  )
    throw new OAuthError(
      "insufficient_scope",
      "Employee history requires production administrator read access.",
      403,
    );
  const { employeeCode, caseId, source, state } = input;
  switch (action) {
    case "paycom.employees": {
      const search = input.search?.toLowerCase() ?? "";
      const matches = [...(await roster()).values()].filter(
        (e) =>
          e.code.toLowerCase().includes(search) ||
          e.name.toLowerCase().includes(search),
      );
      matches.sort(
        (a, b) => a.name.localeCompare(b.name) || a.code.localeCompare(b.code),
      );
      return page(matches.map(summary), input);
    }
    case "paycom.records": {
      if (!employeeCode) return missing();
      const e = (await roster(employeeCode)).get(employeeCode);
      if (!e) return missing();
      const p = e.points;
      return {
        ...summary(e),
        warnings: e.warnings,
        report: p
          ? {
              startDate: p.startDate,
              throughDate: p.throughDate,
              observedAt: p.observedAt,
              exceptions: p.events.map(exception),
            }
          : null,
      };
    }
    case "disciplinary.cases": {
      const { cases } = await savedReviews({
        caseId: { not: null },
        employeeCode,
        source,
        state,
      });
      const employees = await roster(employeeCode);
      return page(
        cases.map((c) => caseSummary(c, employees.get(c.incidents[0].code))),
        input,
      );
    }
    case "disciplinary.case": {
      if (!caseId) return missing();
      const [c] = (await savedReviews({ caseId })).cases;
      if (!c) return missing();
      const code = c.incidents[0].code;
      const e = (await roster(code)).get(code);
      const events = new Map(
        e?.points?.events.map((event) => [event.key, event]),
      );
      return {
        ...caseSummary(c, e),
        draft: c.draft,
        incidents: c.incidents.map((i) => {
          if (i.source !== "Attendance") return i;
          const event = events.get(i.key);
          return { ...i, exception: event ? exception(event) : null };
        }),
      };
    }
    case "disciplinary.alerts": {
      const { alerts } = await savedReviews({
        caseId: null,
        source: "Safety",
        employeeCode,
      });
      return page(alerts, input);
    }
    default:
      return missing();
  }
}
