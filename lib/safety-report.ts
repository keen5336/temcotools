import { incidentKey, safety, type Board, type Incident } from "./disciplinary";

export type SafetyRow = Omit<
  Extract<Incident, { source: "Safety" }>,
  "source"
> & { driver: string };

// Report headings span pages. Reconcile each section and the summary before showing any rows.
export function safetyRows(text: string) {
  const range = text.match(
    /Last 30 days:\s*([A-Za-z]+ \d+, \d{4}) to ([A-Za-z]+ \d+, \d{4}) \(Eastern Time\)/i,
  );
  const total = text.match(/(\d+) safety events? across (\d+) drivers?/i);
  if (!range || !total || !text.includes("Safety Events by Driver"))
    throw Error(
      "Select a Samsara Safety Events by Driver report with Eastern times.",
    );
  const start = Date.parse(range[1] + " UTC"),
    end = Date.parse(range[2] + " UTC");
  if (!(start <= end && end - start <= 32 * 86400000))
    throw Error("Check the report dates.");
  const rows: SafetyRow[] = [];
  let remaining = 0,
    drivers = 0,
    driver = "",
    code = "";
  for (const line of text.split("\n").map((l) => l.trim())) {
    const title = line.match(
      /^(?:\(([A-Z0-9_-]+)\)\s*)?(.+?)\s+\((\d+) events?\)$/i,
    );
    if (title) {
      if (remaining) throw Error("Incomplete driver section. Check the PDF.");
      drivers++;
      code = (title[1] || "").toUpperCase();
      driver = title[2];
      remaining = Number(title[3]);
      continue;
    }
    const event = line.match(
      /^([A-Za-z]{3} \d{1,2}), (\d{1,2}):(\d{2}) (AM|PM) (\S+) (.+?) (In Coaching|Reviewed|Needs Review)$/i,
    );
    if (!event) continue;
    if (remaining <= 0) throw Error("Unexpected safety row.");
    const [, day, h, m, ampm, vehicle, behavior, status] = event;
    const year = new Date(end).getUTCFullYear();
    const stamp = [year, year - 1]
      .map((y) => Date.parse(day + ", " + y + " UTC"))
      .find((d) => d >= start && d <= end);
    if (stamp === undefined || +h < 1 || +h > 12 || +m > 59)
      throw Error("Check the safety event time.");
    const time =
      String((+h % 12) + (ampm.toUpperCase() === "PM" ? 12 : 0)).padStart(
        2,
        "0",
      ) +
      ":" +
      m;
    rows.push({
      driver,
      code,
      date: new Date(stamp).toISOString().slice(0, 10),
      time,
      vehicle,
      behavior,
      status: /^in coaching$/i.test(status)
        ? "In Coaching"
        : /^reviewed$/i.test(status)
          ? "Reviewed"
          : "Needs Review",
    });
    remaining--;
  }
  if (
    remaining ||
    rows.length !== +total[1] ||
    drivers !== +total[2] ||
    rows.length > 1000
  )
    throw Error(
      "Event or driver totals do not match. Review the PDF or enter events manually.",
    );
  return rows;
}

// Match the API's validation and duplicate identity before offering a row for import.
export function safetyPreview(
  rows: SafetyRow[],
  board: Board,
  saved: string[],
) {
  const known = new Set([
    ...saved,
    ...board.alerts.map(incidentKey),
    ...board.cases.flatMap((c) => c.incidents.map(incidentKey)),
  ]);
  const employees = new Set(board.employees.map((e) => e.code));
  const batch = new Set<string>();
  return rows.map((r) => {
    const incident = {
      source: "Safety" as const,
      code: r.code,
      date: r.date,
      time: r.time,
      vehicle: r.vehicle.trim(),
      behavior: r.behavior.trim(),
      status: r.status,
    };
    const key = incidentKey(incident);
    const valid = employees.has(r.code) && safety.safeParse(incident).success;
    const duplicate = valid && (known.has(key) || batch.has(key));
    const issue = !employees.has(r.code)
      ? "Match this employee"
      : !valid
        ? "Check the date, time, vehicle and behavior"
        : known.has(key)
          ? "Already saved"
          : duplicate
            ? "Repeated in this preview"
            : "";
    if (valid) batch.add(key);
    return { r, key, incident, issue, duplicate };
  });
}
