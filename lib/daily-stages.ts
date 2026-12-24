import type { DailyCycle } from "./daily-cycle";

type Phase = DailyCycle["phases"][number];

export function dailyStages(data: DailyCycle) {
  return data.phases.map((phase) => {
    const name = phase.name === "Morning audit" ? "Audit" : phase.name;
    const id = name.toLowerCase();
    let done = phase.steps.filter((s) => s.done).length;
    let total = phase.steps.length;
    const complete = done === total;
    let unit = "steps";
    if (id === "reconciliation" && data.reconciliation?.total) {
      done = data.reconciliation.answered;
      total = data.reconciliation.total;
      unit = "items answered";
    } else if (phase.receiving?.current && phase.receiving.expected) {
      done = phase.receiving.received;
      total = phase.receiving.expected;
      unit = "units received";
    } else if (id === "finals" && data.finals?.total) {
      done = data.finals.finalized;
      total = data.finals.total;
      unit = "checks complete";
    } else if (id === "parts" && data.parts?.total) {
      done = data.parts.complete;
      total = data.parts.total;
      unit = "bins ready";
    }
    // Only a completed milestone earns 100%, even if a large count rounds up.
    const percent = complete ? 100 : Math.min(99, Math.round((100 * done) / total));
    return {
      id,
      name,
      phase,
      percent,
      detail: done + " of " + total + " " + unit,
      href: "/tools/daily-progress?day=today&stage=" + id,
    };
  });
}

export function stageAction(data: DailyCycle, phase: Phase) {
  const pending = phase.steps.find((s) => !s.done);
  const audit = data.phases[0];
  const finish = audit.steps.at(-1)!;
  const auditAction = () => {
    if (data.earlier) return data.next;
    if (data.live)
      return { label: data.live.closed ? "View audit results" : "Continue scanning", href: finish.href };
    const first = audit.steps.find((s) => !s.done)!;
    return { label: first.name === "Begin audit" ? "Begin audit" : "Open " + first.name, href: first.href };
  };
  if (phase.name === "Morning audit") return auditAction();
  if (phase.name === "Reconciliation") {
    if (!data.reconciliation) return auditAction();
    return { label: pending ? "Reconcile items" : "View reconciliation", href: data.reconciliation.href };
  }
  if (phase.receiving) return { label: "Open Inventory Manager", href: phase.steps[0].href };
  if (phase.name === "Parts" && data.parts)
    return { label: pending ? "Prepare bins" : "View bins", href: data.parts.href };
  if (data.finals) return { label: "Open Finals Board", href: data.finals.href };
  if (data.earlier || (data.live && !data.live.closed)) return auditAction();
  const finals = data.phases.find((p) => p.name === "Finals")!;
  const check = finals.checks?.find((s) => !s.done);
  return check
    ? { label: "Open " + check.name, href: check.href }
    : { label: "Prepare Finals", href: finals.steps[0].href };
}

// Receiving is passive. It can be the last remaining task, but must never
// hold up Finals or Parts while a shipment is still unloading.
export function nextStage(data: DailyCycle, stages = dailyStages(data)) {
  if (data.closure) return null;
  for (const id of ["audit", "reconciliation", "finals", "parts", "receiving"]) {
    const stage = stages.find((s) => s.id === id && s.percent < 100);
    if (stage) return stage;
  }
  return null;
}

// Keep the administrative snapshot, operator names and closure notes off the floor view.
export function warehouseProgress(data: DailyCycle) {
  const stages = dailyStages(data);
  const next = nextStage(data, stages);
  const { day, done, total, percent, revision } = data;
  return {
    day, done, total, percent, revision,
    closed: !!data.closure,
    stages: stages.map(({ id, name, percent, phase }) => ({
      id, name, percent,
      href: id === "audit" ? phase.steps.at(-1)!.href
        : id === "finals" && !data.finals ? "/tools/finals"
        : phase.steps[0].href,
    })),
    next: next ? stageAction(data, next.phase) : null,
  };
}
export type WarehouseProgress = ReturnType<typeof warehouseProgress>;
