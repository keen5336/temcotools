import type { PointHistory } from "./employee-points";
import type { Saved } from "./warning-scan";

export type PaycomPerson = {
  code: string;
  name: string;
  history?: PointHistory;
  warnings: Saved[];
};
export function paycomRoster(rows: Saved[], histories: PointHistory[]) {
  const people = new Map<string, PaycomPerson>();
  for (const history of histories) {
    people.set(history.employeeCode, {
      code: history.employeeCode,
      name: history.employeeName,
      history,
      warnings: [],
    });
  }
  for (const row of rows) {
    const code = row.employeeCode;
    const person: PaycomPerson = people.get(code) ?? {
      code,
      name: row.employeeName,
      warnings: [],
    };
    person.warnings.push(row);
    people.set(code, person);
  }
  for (const p of people.values())
    p.warnings.sort((a, b) =>
      (b.formDate ?? "").localeCompare(a.formDate ?? ""),
    );
  return [...people.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.code.localeCompare(b.code),
  );
}

// Match the employee, then show their complete history and counts.
export function matchesPaycom(p: PaycomPerson, term: string) {
  const query = term.trim().toLowerCase();
  const hit = (...fields: (string | null)[]) =>
    fields.join(" ").toLowerCase().includes(query);
  return (
    !query ||
    hit(p.name, p.code) ||
    p.warnings.some((w) =>
      hit(
        w.employeeName,
        w.disciplineType,
        w.area,
        w.department,
        w.formDate,
        w.instanceDate,
      ),
    ) ||
    p.history?.events.some((e) => hit(e.kind, e.date))
  );
}
