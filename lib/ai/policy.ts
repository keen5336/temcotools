import { z } from "zod";

export class AiError extends Error {}
const model = z
  .string()
  .max(160)
  .regex(/^[a-z0-9._-]+\/[a-z0-9._:-]+$/i);
const effort = z.enum(["default", "none", "minimal", "low", "medium", "high", "xhigh", "max"]);
export const policy = z.strictObject({
  enabled: z.boolean(),
  model,
  effort,
  monthly: z.number().positive().max(10000),
  reconciliation: z.strictObject({
    enabled: z.boolean(),
    managers: z.boolean(),
    model: model.or(z.literal("")),
    effort: effort.or(z.literal("inherit")),
    limit: z.number().positive().max(100),
    instructions: z
      .string()
      .trim()
      .min(1)
      .max(3000)
      .refine((v) => !v.includes("\0") && !/sk-or-|@|\d{6}|\b(?:\d{3}[-. ]?){2}\d{4}\b/i.test(v)),
  }),
});
export type Settings = z.infer<typeof policy>;
export const defaults: Settings = {
  enabled: true,
  model: "openai/gpt-5-mini",
  effort: "low",
  monthly: 20,
  reconciliation: {
    enabled: true,
    managers: true,
    model: "",
    effort: "inherit",
    limit: 0.5,
    instructions:
      "Prioritize missing units with an imminent delivery. Recommend a dock check when physical whereabouts are unclear. Flag prior returns, replacements and conflicting cancellation evidence for manual verification. Explain exactly what the reviewer should verify. Never infer delivery from a WMS status or an absent scan.",
  },
};
export function canRun(config: Settings, role: string) {
  return (
    config.enabled &&
    config.reconciliation.enabled &&
    (role === "admin" || (role === "manager" && config.reconciliation.managers))
  );
}
export type Model = { id: string; provider: string; input: number; output: number; efforts: string[] };
export function selectModel(config: Settings, models: Model[]) {
  const feature = config.reconciliation;
  const choice = feature.model || config.model;
  const level = feature.effort === "inherit" ? config.effort : feature.effort;
  const route = models.find((m) => m.id === choice);
  if (!route)
    throw new AiError("This model has no eligible zero-retention endpoint. Change the model in AI Management.");
  if (level !== "default" && !route.efforts.includes(level))
    throw new AiError("Select a supported reasoning level or use the model default.");
  return { ...route, effort: level };
}
export type Route = ReturnType<typeof selectModel>;
export type Choice = "review" | "dock" | "resolve";
export type Advice = {
  index: number;
  version: string;
  findingAt: string;
  topic: string;
  choice: Choice;
  explanation: string;
  evidence: string[];
  mayResolve: boolean;
};
