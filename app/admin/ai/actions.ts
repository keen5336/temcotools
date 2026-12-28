"use server";

import { z } from "zod";
import { requireAdmin, requireManager } from "@/lib/auth";
import { orderContext } from "@/lib/ai/order";
import { reviewReport, recordReview } from "@/lib/property-reviews";

import { access, dashboard, execute, lastRecommendations, save } from "@/lib/ai/service";
import { sample } from "@/lib/ai/investigator";
import { AiError, policy } from "@/lib/ai/policy";

async function safe<T>(work: () => Promise<T>) {
  try {
    if (process.env.TEMCO_DEV_MODE === "live") throw new AiError("Use production or the development copy.");
    return { ok: true as const, value: await work() };
  } catch (e) {
    return {
      ok: false as const,
      error: e instanceof AiError ? e.message : "Could not complete this action. Refresh to check for changes.",
    };
  }
}
const key = z.string().min(1).max(128);
export async function configure(revision: string, config: unknown) {
  const actor = await requireAdmin();
  return safe(async () => {
    const check = policy.safeParse(config);
    if (!check.success) throw new AiError("Check the model, reasoning, budgets and instructions.");
    await save(actor, key.parse(revision), check.data);
    return dashboard();
  });
}
export async function testConnection(revision: string) {
  const actor = await requireAdmin();
  return safe(async () => {
    await execute(actor, null, [sample()], key.parse(revision));
    return dashboard();
  });
}
async function allowed(role: string, revision: string) {
  const config = await access(role);
  if (!config.enabled || config.revision !== revision)
    throw new AiError("Investigator unavailable or settings changed. Refresh the page.");
}

const request = z.strictObject({
  identity: z.string().min(1).max(2000),
  version: z.string().length(64),
  findingAt: z.string().max(50),
  mode: z.enum(["saved", "run"]),
  replaceRun: z.string().uuid().optional(),
});
export async function investigate(id: string, revision: string, input: unknown) {
  const actor = await requireManager();
  return safe(async () => {
    await allowed(actor.role, revision);
    const target = request.parse(input);
    const report = await reviewReport(key.parse(id), "reconciliation");
    const row = report.rows.find((r) => r.identity === target.identity && r.version === target.version);
    if (!report.current || !report.available || !row?.needsAnswer || target.findingAt !== (row.finding?.at ?? ""))
      throw new AiError("This discrepancy changed. Refresh reconciliation before continuing.");
    const saved = (await lastRecommendations(id, revision)).find(
      (a) => a.version === row.version && a.findingAt === target.findingAt,
    );
    if (target.mode === "saved") return saved ?? null;
    if (saved?.run !== target.replaceRun)
      throw new AiError("A newer recommendation is available. Reopen this item.");
    const owner = actor.apiRelaySessionId
      ? { userId: actor.userId, sessionId: actor.apiRelaySessionId }
      : undefined;
    const context = await orderContext(report, row, owner);
    const result = await execute(actor, id, [context], revision, undefined, target.replaceRun);
    return { ...result.items[0], run: result.run, model: result.model, at: result.at };
  });
}
const approval = z.strictObject({
  run: z.string().uuid(),
  identity: z.string().min(1).max(2000),
  version: z.string().length(64),
  choice: z.enum(["dock", "resolve"]),
  note: z
    .string()
    .trim()
    .min(1)
    .max(800)
    .refine((v) => !v.includes("\0")),
});
export async function approve(id: string, revision: string, input: unknown) {
  const actor = await requireManager();
  return safe(async () => {
    await allowed(actor.role, revision);
    const action = approval.parse(input);
    const suggestion = (await lastRecommendations(key.parse(id), revision)).find(
      (a) => a.version === action.version && a.run === action.run,
    );
    if (
      !suggestion ||
      suggestion.choice !== action.choice ||
      (action.choice === "resolve" && !suggestion.mayResolve)
    )
      throw new AiError("This recommendation is unavailable. Refresh before continuing.");
    if (action.choice === "resolve" && Date.now() - Date.parse(suggestion.at) > 300000)
      throw new AiError(
        "Refresh the recommendation before resolving. Delivery evidence is over five minutes old.",
      );
    await recordReview(
      {
        view: "reconciliation",
        id,
        requireCurrent: true,
        identity: action.identity,
        version: action.version,
        topic: suggestion.topic,
        findingAt: suggestion.findingAt,
        choice: action.choice === "dock" ? "refer" : "resolve",
        ...(action.choice === "dock" && { tasks: ["dock"] }),
        note: action.note + " · AI review " + action.run,
      },
      { id: actor.userId, role: actor.role, name: actor.displayName },
    );
    return true;
  });
}
