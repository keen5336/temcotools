import { isSthUnit } from "./property-sth";
import { createHash } from "node:crypto";
import type { Prisma, PropertyReviewEvent } from "@prisma/client";
import { z } from "zod";
import { prisma } from "./db/warehouse";
import { RelayError } from "./api-relay/model";
import { warehouseCalendarDay } from "./pick-waves-manifest-core";
import { report, reviewManager, type ResultRow, type Issue } from "./property-reviews";
import { followUps, missingTopic, physicalTopic, type FollowUp } from "./property-topics";

type Tx = Prisma.TransactionClient;
type Source = Pick<
  ResultRow,
  "identity" | "lpn" | "sku" | "orderNumber" | "trackingNumber" | "serialNumber" | "detail"
> & {
  auditId: string;
  day: string;
  age?: number | null;
  date?: string;
  route?: string;
  topic: string;
  reason: string;
  evidence: string;
  owner: string;
  priority: string;
  observed: string;
  eligible: boolean;
  until: string;
  resolved: boolean;
  manual: boolean;
  automatic: boolean;
};
type Handoff = Pick<Source, "sku" | "orderNumber" | "trackingNumber" | "serialNumber" | "detail" | "day"> & {
  tasks: FollowUp[];
};
const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const key = (s: Source) => hash([s.identity, s.topic]);

function source(row: ResultRow, issue: Issue, auditId: string, day: string): Source {
  const {
    identity,
    lpn,
    sku,
    orderNumber,
    trackingNumber,
    serialNumber,
    detail,
    observed,
    eligible,
    manual,
    automatic,
  } = row;
  return {
    auditId,
    day,
    age: row.age,
    date: row.date,
    route: row.route,
    identity,
    lpn,
    sku,
    orderNumber,
    trackingNumber,
    serialNumber,
    detail,
    observed,
    eligible,
    manual,
    automatic,
    priority: issue.topic === "critical" || issue.topic === "stage" ? "High" : "Normal",
    owner: issue.owner,
    topic: issue.topic,
    reason: issue.reason,
    evidence: issue.evidence,
    until: issue.until,
    resolved: issue.state === "Resolved",
  };
}

// Carry the last known follow-up when an appliance isn't scanned in a subsequent
// walk. Neither a missed scan nor an empty audit proves the unit left the building.
async function sources(tx: Tx, id: string) {
  const run = await report(tx, id, "work");
  const snapshot = await tx.propertyReviewSnapshot.findUnique({
    where: { auditId: id },
    select: { workCarry: true },
  });
  const rows = new Map(run.rows.map((r) => [r.identity, r]));
  const result = new Map<string, Source>();
  for (const previous of (snapshot?.workCarry ?? []) as Source[]) {
    if (previous.topic === "age" && isSthUnit(previous)) continue;
    const row = rows.get(previous.identity);
    if (
      row &&
      (row.observed ||
        row.moved ||
        row.marsRequest ||
        row.automatic ||
        row.manual ||
        ["Staged", "Verify departure", "MARS departed"].includes(row.category) ||
        (previous.topic === "date" && row.date > run.day))
    )
      continue;
    result.set(key(previous), { ...previous, eligible: false });
  }
  for (const row of run.rows) {
    for (const issue of row.issues) {
      if (physicalTopic(issue.topic)) continue;
      const item = source(row, issue, id, run.day);
      result.set(key(item), item);
    }
    // A physical investigation is independent of checking off the audit.
    const missing = row.issues.find(
      (i) => i.topic !== "manifest" && missingTopic(i.topic) && i.state !== "Resolved",
    );
    if (missing) {
      const item = source(row, missing, id, run.day);
      item.topic = "dock";
      item.reason = missing.reason;
      item.eligible = false;
      result.set(key(item), item);
    }
  }
  return [...result.values()];
}

// Keep the snapshot insert-only. Later task decisions are applied separately by identity.
export async function carryWork(tx: Tx, previousId: string) {
  const previous = await sources(tx, previousId);
  return previous.filter((s) => !s.resolved && s.topic !== "dock");
}

function fromHandoff(e: PropertyReviewEvent, topic: FollowUp): Source {
  const h = e.handoff as Handoff;
  return {
    identity: e.identity,
    lpn: e.lpn,
    auditId: e.auditId,
    day: h.day,
    orderNumber: h.orderNumber,
    sku: h.sku,
    trackingNumber: h.trackingNumber,
    serialNumber: h.serialNumber,
    detail: h.detail,
    observed: "",
    eligible: false,
    topic,
    reason: followUps[topic],
    evidence: e.id,
    owner: topic === "dock" ? "Warehouse" : "Router",
    priority: "High",
    until: "",
    resolved: false,
    manual: false,
    automatic: false,
  };
}

export async function readWork(tx: Tx) {
  const latest = await tx.propertyAudit.findFirst({
    where: { mode: "walk", finishedAt: { not: null } },
    orderBy: { startedAt: "desc" },
    select: { id: true, finishedAt: true },
  });
  const current = latest ? await sources(tx, latest.id) : [];
  const items = new Map(current.map((s) => [key(s), s]));
  // Referrals are explicit jobs. Keep them until staff close them, even if the
  // item later vanishes from a manifest or another audit finds it.
  const refs = await tx.propertyReviewEvent.findMany({
    where: { action: "refer" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  for (const e of refs) {
    const handoff = e.handoff as Handoff;
    for (const topic of handoff.tasks) {
      const task = fromHandoff(e, topic);
      // A fresh missed scan must be checked even if an earlier dock check was closed.
      const existing = items.get(key(task));
      if (topic === "dock" && existing && existing.auditId === latest?.id && e.auditId !== latest?.id)
        continue;
      items.set(key(task), task);
    }
  }
  const history = await tx.propertyReviewEvent.findMany({
    where: {
      identity: { in: [...new Set([...items.values()].map((s) => s.identity))] },
      OR: [
        { topic: { startsWith: "work:" } },
        { action: { in: ["note", "refer", "mars", "moved", "undo"] } },
      ],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  const byIdentity = new Map<string, PropertyReviewEvent[]>();
  for (const e of history) {
    const list = byIdentity.get(e.identity) ?? [];
    list.push(e);
    byIdentity.set(e.identity, list);
  }
  const now = new Date();
  const day = warehouseCalendarDay(now);
  const tasks = [...items].map(([id, s]) => {
    const events = (byIdentity.get(s.identity) ?? []).filter(
      (e) =>
        (e.action === "refer" && (e.handoff as Handoff).tasks.some((t) => t === s.topic)) ||
        e.topic === "work:" + s.topic ||
        (e.topic === "unit" && e.action === "note") ||
        (s.topic === "mars" && e.topic === "mars"),
    );
    const decision = events.find((e) =>
      ["snooze", "resolve", "reopen", "refer", "short_ship"].includes(e.action),
    );
    const applies = decision?.evidence === s.evidence;
    const plan = events.find((e) => e.action === "plan");
    const owner = plan?.owner || s.owner;
    const priority = plan?.priority || s.priority;
    const due = plan?.dueDay || "";
    const resolved =
      s.resolved || (applies && decision && ["resolve", "refer", "short_ship"].includes(decision.action));
    const until = applies
      ? decision?.action === "snooze"
        ? (decision.until?.toISOString() ?? "")
        : ""
      : s.until;
    const state = resolved ? "Resolved" : until && until > now.toISOString() ? "Snoozed" : "Open";
    const overdue = state === "Open" && !!((due && due < day) || (until && until <= now.toISOString()));
    const version = hash([s, state, events[0]?.id, latest?.id]);
    return {
      ...s,
      id,
      version,
      owner,
      priority,
      due,
      until,
      state,
      overdue,
      history: events.map((e) => ({
        id: e.id,
        action: e.action,
        tasks: (e.handoff as Handoff | null)?.tasks.map((k) => followUps[k]) ?? [],
        by: e.actorName,
        at: e.createdAt.toISOString(),
        note: e.note,
        until: e.until?.toISOString(),
        owner: e.owner,
        priority: e.priority,
        due: e.dueDay,
      })),
    };
  });
  tasks.sort(
    (a, b) =>
      Number(b.overdue) - Number(a.overdue) ||
      Number(b.priority === "High") - Number(a.priority === "High") ||
      (a.due || "z").localeCompare(b.due || "z") ||
      a.day.localeCompare(b.day) ||
      a.lpn.localeCompare(b.lpn),
  );
  return { day, asOf: latest?.finishedAt?.toISOString() ?? "", tasks };
}
export type Worklist = Awaited<ReturnType<typeof readWork>>;
export type Task = Worklist["tasks"][number];
export const worklist = () =>
  prisma.$transaction(readWork, { isolationLevel: "RepeatableRead", timeout: 20000 });

export const workInput = z.object({
  id: z.string().length(64),
  version: z.string().length(64),
  tasks: z
    .array(z.enum(["replacement", "freight", "short"]))
    .min(1)
    .max(3)
    .optional(),
  choice: z.enum([
    "refer",
    "short_ship",
    "note",
    "plan",
    "resolve",
    "reopen",
    "snooze",
    "mars",
    "moved",
    "undo",
  ]),
  note: z.string().trim().max(1000),
  hours: z.union([z.literal(24), z.literal(48), z.literal(168), z.literal(336), z.literal(720)]).optional(),
  owner: z.string().trim().min(1).max(80).optional(),
  priority: z.enum(["Normal", "High"]).optional(),
  due: z.union([z.literal(""), z.iso.date()]).optional(),
});
export type WorkInput = z.infer<typeof workInput>;

export async function recordWork(input: WorkInput, actor: { id: string; role: string; name: string }) {
  const { id, version, choice, note, hours, due, priority, owner, tasks } = workInput.parse(input);
  if (!reviewManager(actor.role) && !["note", "moved"].includes(choice))
    throw new RelayError("Manager access required.", 403);
  if (!note && choice !== "moved" && choice !== "plan") throw new RelayError("Explain the decision.");
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(79019412)`;
      const task = (await readWork(tx)).tasks.find((t) => t.id === id);
      if (!task || task.version !== version)
        throw new RelayError("Task changed. Refresh before saving.", 409);
      if (choice === "refer" || choice === "short_ship") {
        if (task.topic !== "dock" || task.state !== "Open")
          throw new RelayError("Choose an open dock check.", 409);
        if (choice === "refer" && (!tasks || new Set(tasks).size !== tasks.length))
          throw new RelayError("Choose follow-up tasks.");
      }
      const directive = ["mars", "moved", "undo"].includes(choice);
      if (directive) {
        if (
          !task.eligible ||
          !task.lpn ||
          (choice === "mars" && (task.manual || task.automatic || task.topic === "mars")) ||
          (choice === "moved" &&
            (!task.observed || task.topic !== "mars" || task.resolved || !(task.manual || task.automatic))) ||
          (choice === "undo" && (task.topic !== "mars" || !(task.manual || task.resolved)))
        )
          throw new RelayError("Check the physical unit and its MARS instructions.", 409);
        await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${task.lpn},7124))`;
      }
      if (choice === "plan" && (!owner || !priority || due === undefined))
        throw new RelayError("Choose an owner and priority.");
      if (choice === "snooze" && (!hours || (hours > 48 && task.topic !== "age") || task.topic === "dock"))
        throw new RelayError("Choose a valid follow-up time.");
      if (
        (choice === "resolve" && (["age", "mars"].includes(task.topic) || task.state === "Resolved")) ||
        (choice === "reopen" && (task.state === "Open" || task.resolved)) ||
        (choice === "snooze" && task.state === "Resolved")
      )
        throw new RelayError("Check the current task status.", 409);
      await tx.propertyReviewEvent.create({
        data: {
          identity: task.identity,
          lpn: task.lpn,
          auditId: task.auditId,
          actorId: actor.id,
          actorName: actor.name,
          ...(choice === "refer" && {
            handoff: {
              tasks: tasks!,
              day: warehouseCalendarDay(new Date()),
              orderNumber: task.orderNumber,
              sku: task.sku,
              trackingNumber: task.trackingNumber,
              serialNumber: task.serialNumber,
              detail: task.detail,
            },
          }),
          topic: directive ? "mars" : "work:" + task.topic,
          action: choice,
          note,
          evidence: task.evidence,
          owner: choice === "plan" ? owner! : task.owner,
          priority: choice === "plan" ? priority : null,
          dueDay: choice === "plan" ? due : null,
          until: choice === "snooze" ? new Date(Date.now() + hours! * 3600000) : null,
        },
      });
    },
    { timeout: 20000 },
  );
}
