import { z } from "zod";
import type { PointHistory } from "./employee-points";

export const formsOrigin = "https://forms.temco.ai";
export const formPath = "/form/195/submit-form";
export const levels = [
  "COACHING / DOCUMENT",
  "WRITTEN WARNING",
  "WRITTEN FINAL",
] as const;
export const safetyArea =
  "SAFETY (BACKING, SPEEDING, DVIR, DISTRACTIONS, MED CARDS, PRE/POST TRIP,  ETC)";
export const areas = [
  "ATTENDANCE",
  safetyArea,
  "ALCOHOL / TOBACCO / DRUG POLICY",
] as const;
// Form 195 offers additional choices for independent write-ups. Keep these
// separate from the attendance progression and safety import options.
export const manualLevels = [
  ...levels,
  "SUSPENSION INVESTIGATION ONLY",
  "MANAGER NOTES",
] as const;
export const manualAreas = [
  ...areas,
  "MEAL BREAK POLICY",
  "UNIFORM / DRESS CODE",
  "CLOCK IN/OUT PROCEDURE",
  "BEHAVIOR / INSUBORDINATION",
  "PERFORMANCE (COMMUNICATION, ETC)",
  "MCODE IMPROPER USE / ABUSE",
  "TRAFFIC CITATION / TICKET",
  "DOT COMPLIANCE",
  "FAILURE TO REPORT ACCIDENT/DAMAGE/INJURY",
  "ACCEPTING TIPS / THEFT / FRAUD",
  "NOTE TRACKING FOR MISSED CUSTOMERS",
  "MISSING PARTS / TOOLS",
  "IMPROPER USE OF GAS CARD",
  "CUSTOMER SATISFACTION",
  "COMPANY POLICY (NON-SAFETY)",
] as const;
export const departments = [
  "Technician",
  "Warehouse",
  "Customer Service Representative",
  "Router",
] as const;
export const site = "19600-Shakopee MN 3PL";
export const code = z.string().regex(/^[A-Z0-9_-]{1,24}$/);
export const safety = z.strictObject({
  source: z.literal("Safety"),
  code,
  date: z.iso.date(),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  vehicle: z.string().trim().min(1).max(40),
  behavior: z.string().trim().min(1).max(90),
  status: z.enum(["Needs Review", "In Coaching", "Reviewed", "Manual"]),
});
const attendance = z.strictObject({
  source: z.literal("Attendance"),
  code,
  key: z.string().regex(/^[a-f0-9]{64}$/),
});
export const manual = z.strictObject({
  source: z.literal("Manual"),
  code,
  key: z.uuid(),
  title: z.string().trim().min(1).max(120),
  date: z.iso.date(),
});
export const eventSchema = z.discriminatedUnion("source", [
  attendance,
  safety,
  manual,
]);
export type Incident = z.infer<typeof eventSchema>;
export const draftSchema = z.strictObject({
  level: z.enum(["", ...manualLevels]),
  area: z.enum(["", ...manualAreas]),
  department: z.enum(["", ...departments]),
  details: z.string().trim().max(2000),
  action: z.string().trim().max(2000),
  verified: z.boolean(),
});
export type Draft = z.infer<typeof draftSchema>;
export type Warning = {
  area: string;
  disciplineType: string | null;
  formDate: string | null;
  instanceDate: string | null;
  department: string | null;
};
export type Employee = {
  code: string;
  name: string;
  points: PointHistory | null;
  warnings: Warning[];
  version: string;
  manualVersion?: string;
};
export type Review = {
  id: string;
  incidents: Incident[];
  state: "Draft" | "Ready" | "Handled" | "Dismissed";
  revision: number;
  draft: Draft;
  evidenceVersion: string;
  updatedAt: string;
  updatedBy: string;
};
export type Board = {
  employees: Employee[];
  cases: Review[];
  alerts: Incident[];
};
export function evidenceVersion(e: Employee, source: Incident["source"]) {
  return source === "Manual" ? e.manualVersion : e.version;
}
export function needsReview(e: Employee, c: Review) {
  return evidenceVersion(e, c.incidents[0].source) !== c.evidenceVersion;
}
export function pointsFor(p: PointHistory | null) {
  return (p?.events ?? [])
    .flatMap((e) => {
      const change = e.changes.at(-1);
      return p &&
        change &&
        !change.missing &&
        e.date >= p.startDate &&
        e.date <= p.throughDate
        ? [{ key: e.key, date: e.date, kind: e.kind, ...change }]
        : [];
    })
    .sort((a, b) => b.date.localeCompare(a.date));
}
export function history(e: Employee, source: Incident["source"]) {
  if (source === "Manual") return [];
  return e.warnings.filter((w) =>
    source === "Attendance"
      ? w.area === "ATTENDANCE"
      : /^(SAFETY|ALCOHOL \/ TOBACCO)/.test(w.area),
  );
}
export function attendanceReview(e: Employee) {
  const p = e.points,
    forms = history(e, "Attendance"),
    previous = forms[0],
    all = pointsFor(p);
  const later = all.filter(
    (r) =>
      (r.value ?? 0) > 0 &&
      (!previous || (previous.formDate && r.date > previous.formDate)),
  );
  const since = later.reduce((s, r) => s + (r.value ?? 0), 0) / 100;
  const total = p?.total == null ? null : p.total / 100;
  const band =
    total === null || total <= 0
      ? 0
      : total < 4
        ? 1
        : total < 7
          ? 2
          : total < 10
            ? 3
            : 4;
  const prior = levels.findIndex((l) => l === previous?.disciplineType) + 1;
  let group: string;
  if (total === null) group = "Missing points";
  else if (
    forms.some((w) => !w.formDate) ||
    (previous && (!prior || forms[1]?.formDate === previous.formDate))
  )
    group = "Check history";
  else if (!later.length || !band) group = "No new points";
  else if (!previous) group = levels[0];
  else if (
    prior === 3 ||
    (prior === 2 && !forms.slice(1).some((w) => w.disciplineType === levels[0]))
  )
    group = "Check history";
  else if (band <= prior) group = "Same band";
  else group = levels[prior];
  const flags: string[] = [];
  if (band === 4)
    flags.push("10+ points. Check policy and HR guidance before proceeding.");
  if (
    previous &&
    previous.instanceDate &&
    previous.instanceDate >= (p?.startDate ?? "") &&
    !all.some((r) => r.date === previous.instanceDate && (r.value ?? 0) > 0)
  )
    flags.push(
      "The last form has no matching positive entry on its incident date.",
    );
  if (forms.slice(1).some((w) => w.disciplineType === levels[2]))
    flags.push("Earlier final on record. Verify any reset.");
  if (!previous && later.length)
    flags.push("No saved attendance form. Check for prior conversations.");
  return { group, total, later, since, previous, flags, all };
}
export function incidentKey(i: Incident) {
  return JSON.stringify(
    i.source !== "Safety"
      ? [i.source, i.code, i.key]
      : [
          i.source,
          i.code,
          i.date,
          i.time,
          i.vehicle.toUpperCase(),
          i.behavior.trim().replace(/\s+/g, " ").toUpperCase(),
        ],
  );
}
export function incidentInfo(e: Employee, i: Incident) {
  if (i.source === "Manual")
    return { date: i.date, label: i.title, details: "" };
  if (i.source === "Safety")
    return {
      date: i.date,
      label: i.behavior,
      details: `Samsara flagged “${i.behavior}” on ${i.date} at ${i.time} ET in vehicle ${i.vehicle}.`,
    };
  const r = attendanceReview(e);
  const row = r.later.find((v) => v.key === i.key);
  if (!row) return null;
  return {
    date: row.date,
    label: row.kind,
    details:
      `Paycom recorded “${row.kind}” on ${row.date} (${(row.value ?? 0) / 100} pts). Annual balance through ${e.points?.throughDate} — ${r.total} pts.` +
      (r.previous
        ? ` Points after the ${r.previous.formDate} form — ${r.since}.`
        : ""),
  };
}
const actions: Record<string, string> = {
  "day in late":
    "Be ready at the scheduled start time. Notify your supervisor promptly if a delay is expected.",
  "no call no show":
    "Review the call-in procedure and use the required channel and timing when unable to report.",
  "unexcused absence":
    "Review your schedule and follow the call-in procedure when unable to attend.",
  "severe speeding":
    "Review the posted limit at the event location. Monitor speed when limits change.",
  "rolling stop":
    "Come to a complete stop and check for traffic before proceeding.",
  "no seatbelt":
    "Fasten your seat belt before moving and keep it fastened while driving.",
  "mobile usage":
    "Set up the device before departure. Park safely before using it.",
  eating: "Park safely before eating.",
  smoking:
    "Review the applicable vehicle and tobacco policy and follow permitted location rules.",
  braking:
    "Review the traffic context and following distance. Allow space to slow gradually when conditions permit.",
  "harsh turn":
    "Review the approach to the turn. Adjust your speed before entering.",
  drowsy:
    "Review the fatigue reporting procedure. If unable to drive safely, stop safely and contact dispatch.",
};
export function newDraft(e: Employee, i: Incident): Draft {
  const info = incidentInfo(e, i);
  const dept = e.warnings.find((w) => w.department)?.department;
  return {
    level: "",
    verified: false,
    area:
      i.source === "Manual"
        ? ""
        : i.source === "Attendance"
          ? areas[0]
          : /smoking/i.test(i.behavior)
            ? ""
            : safetyArea,
    department:
      departments.find(
        (d) => d === dept || (d.startsWith("Customer") && dept === "CSR"),
      ) ?? "",
    details: info?.details ?? "",
    action:
      i.source === "Manual"
        ? ""
        : (actions[info?.label.toLowerCase() ?? ""] ?? ""),
  };
}

export function incidentDate(e: Employee, i: Incident) {
  return i.source !== "Attendance"
    ? i.date
    : (e.points?.events.find((r) => r.key === i.key)?.date ?? "");
}
export function byNewest(e: Employee, items: Incident[]) {
  const stamp = (i: Incident) =>
    incidentDate(e, i) + (i.source === "Safety" ? i.time : "");
  return items
    .slice()
    .sort(
      (a, b) =>
        stamp(b).localeCompare(stamp(a)) ||
        incidentKey(a).localeCompare(incidentKey(b)),
    );
}
export function bundleDraft(e: Employee, items: Incident[]): Draft {
  const incidents = byNewest(e, items);
  const first = newDraft(e, incidents[0]);
  if (incidents.length === 1) return first;
  const attendance = incidents[0].source === "Attendance";
  const rows = attendanceReview(e).later;
  const groups = new Map<string, string[]>();
  const actions = new Set<string>();
  for (const i of incidents) {
    const row =
      i.source === "Attendance" ? rows.find((p) => p.key === i.key) : null;
    const label = i.source === "Safety" ? i.behavior : row?.kind;
    if (!label) continue;
    const date =
      i.source === "Safety"
        ? i.date + " " + i.time + " ET · " + i.vehicle
        : row!.date + " (+" + row!.value! / 100 + ")";
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label)!.push(date);
    const action = newDraft(e, i).action;
    if (action) actions.add(action);
  }
  return {
    ...first,
    area: attendance
      ? "ATTENDANCE"
      : incidents.some(
            (i) => i.source === "Safety" && /smoking/i.test(i.behavior),
          )
        ? ""
        : safetyArea,
    details: [
      attendance ? "Paycom attendance entries" : "Samsara alerts",
      ...Array.from(
        groups,
        ([heading, dates]) => heading + " — " + dates.join(", "),
      ),
    ].join("\n"),
    action: [...actions].join(" "),
  };
}
