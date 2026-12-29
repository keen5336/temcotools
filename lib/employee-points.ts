// Integer hundredths keep fractional awards exact across reports.
export type PointState = {
  value: number | null;
  expires: string | null;
  overridden: boolean;
};
export type PointRow = PointState & { key: string; date: string; kind: string };
export type PointReport = {
  start: string;
  end: string;
  observedAt: string;
  rows: { code: string; name: string; total: number | null; events: PointRow[] }[];
};
type Change = PointState & { at: string; missing: boolean };
export type PointEvent = Pick<PointRow, "key" | "date" | "kind"> & { changes: Change[] };
export type PointHistory = {
  employeeCode: string;
  employeeName: string;
  startDate: string;
  throughDate: string;
  observedAt: string;
  total: number | null;
  events: PointEvent[];
};

export function mergePoints(previous: PointEvent[], incoming: PointRow[], start: string, end: string, at: string) {
  const known = new Map(previous.map((event) => [event.key, event]));
  const present = new Set<string>();
  for (const { key, date, kind, ...state } of incoming) {
    present.add(key);
    const old = known.get(key);
    const last = old?.changes.at(-1);
    const unchanged =
      last &&
      !last.missing &&
      last.value === state.value &&
      last.expires === state.expires &&
      last.overridden === state.overridden;
    const changes = old?.changes ?? [];
    known.set(key, {
      key,
      date,
      kind,
      changes: unchanged ? changes : [...changes, { ...state, at, missing: false }],
    });
  }
  // An absent row is not proof of an override. Never treat aging out as a removal.
  for (const event of previous) {
    if (present.has(event.key) || event.date < start || event.date > end || event.changes.at(-1)?.missing)
      continue;
    known.set(event.key, {
      ...event,
      changes: [...event.changes, { value: null, overridden: false, expires: null, at, missing: true }],
    });
  }
  return [...known.values()].sort((a, b) => b.date.localeCompare(a.date));
}
