import { request } from "node:https";
import { z } from "zod";
import { AiError, type Model, type Route } from "./policy";

export function hasKey() {
  return !!process.env.OPENROUTER_API_KEY?.trim();
}
const endpoint = z.object({
  model_id: z.string(),
  tag: z.string(),
  safety_retention: z.boolean().optional(),
  supported_parameters: z.array(z.string()),
  pricing: z.record(z.string(), z.unknown()),
});
const catalogModel = z.object({
  id: z.string(),
  reasoning: z
    .object({
      supported_efforts: z.array(z.string()).nullish(),
    })
    .nullish(),
});
export function routes(models: unknown[], endpoints: unknown[]): Model[] {
  const efforts = new Map<string, string[]>();
  for (const entry of models) {
    const m = catalogModel.safeParse(entry);
    if (!m.success) continue;
    const levels = m.data.reasoning?.supported_efforts;
    efforts.set(
      m.data.id,
      levels === null ? ["none", "minimal", "low", "medium", "high", "xhigh", "max"] : (levels ?? []),
    );
  }
  const options = new Map<string, Model>();
  const rows = endpoints.flatMap((e) => {
    const r = endpoint.safeParse(e);
    return r.success ? [r.data] : [];
  });
  // A bare provider slug may route to any of its sub-endpoints.
  const blocked = new Set(
    rows.filter((r) => r.safety_retention !== false).map((r) => r.model_id + "|" + r.tag.split("/")[0]),
  );
  for (const e of rows) {
    if (
      blocked.has(e.model_id + "|" + e.tag.split("/")[0]) ||
      !efforts.has(e.model_id) ||
      !e.supported_parameters.includes("structured_outputs") ||
      !e.tag ||
      Number(e.pricing.request ?? 0) !== 0 ||
      Number(e.pricing.internal_reasoning ?? 0) !== 0
    )
      continue;
    const input = Number(e.pricing.prompt),
      output = Number(e.pricing.completion);
    if (![input, output].every((n) => Number.isFinite(n) && n > 0)) continue;
    const prior = options.get(e.model_id);
    if (!prior || prior.input + prior.output > input + output)
      options.set(e.model_id, {
        id: e.model_id,
        provider: e.tag,
        input,
        output,
        efforts: e.supported_parameters.includes("reasoning") ? efforts.get(e.model_id)! : [],
      });
  }
  return [...options.values()].sort((a, b) => a.id.localeCompare(b.id));
}

async function api(path: "models" | "endpoints/zdr" | "chat/completions", body?: string) {
  if (body && !hasKey()) throw new AiError("OpenRouter key is missing.");
  return new Promise<unknown>((resolve, reject) => {
    const fail = () =>
      reject(new AiError("OpenRouter is unavailable. Check the connection and usage history before retrying."));
    const req = request(
      "https://openrouter.ai/api/v1/" + path,
      {
        method: body ? "POST" : "GET",
        rejectUnauthorized: true,
        agent: false,
        signal: AbortSignal.timeout(body ? 65000 : 15000),
        headers: body
          ? {
              "Content-Type": "application/json",
              Authorization: "Bearer " + process.env.OPENROUTER_API_KEY,
              "X-Title": "TemcoTools",
            }
          : {},
      },
      (res) => {
        const code = res.statusCode ?? 0;
        if (code !== 200) {
          res.resume();
          reject(new AiError("OpenRouter HTTP " + code + ". Check the key, credits and model availability."));
          return;
        }
        const parts: Buffer[] = [];
        let size = 0;
        res
          .on("error", fail)
          .on("data", (data: Buffer) => {
            size += data.length;
            if (size > (body ? 1000000 : 16000000)) {
              res.destroy();
              fail();
            } else parts.push(data);
          })
          .on("end", () => {
            try {
              resolve(JSON.parse(Buffer.concat(parts).toString("utf8")));
            } catch {
              fail();
            }
          });
      },
    );
    req.on("error", fail);
    req.end(body);
  });
}
const catalog = z.object({ data: z.array(z.unknown()) });
export async function models() {
  const [a, b] = await Promise.all([api("models"), api("endpoints/zdr")]);
  const list = routes(catalog.parse(a).data, catalog.parse(b).data);
  if (!list.length) throw new AiError("No eligible zero-retention models found.");
  return list;
}
export function prepare(route: Route, messages: { role: "system" | "user"; content: string }[], count: number) {
  const max = Math.min(8192, 1500 + 250 * count);
  const body = JSON.stringify({
    model: route.id,
    max_tokens: max,
    stream: false,
    ...(route.effort !== "default" && { reasoning: { effort: route.effort, exclude: true } }),
    provider: {
      only: [route.provider],
      allow_fallbacks: false,
      require_parameters: true,
      data_collection: "deny",
      zdr: true,
      max_price: { prompt: route.input * 1e6, completion: route.output * 1e6 },
    },
    messages,
    response_format: {
      type: "json_schema",
      json_schema: {
        name: "reconciliation",
        strict: true,
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["items"],
          properties: {
            items: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["index", "choice", "explanation"],
                properties: {
                  index: { type: "integer" },
                  choice: { type: "string", enum: ["review", "dock", "resolve"] },
                  explanation: { type: "string" },
                },
              },
            },
          },
        },
      },
    },
  });
  // Reserve conservatively before dispatch, then settle using billed usage.
  return { body, reserve: (Buffer.byteLength(body) + 1024) * route.input + max * route.output };
}
const usage = z.object({
  usage: z.object({ total_tokens: z.number().int().nonnegative(), cost: z.number().nonnegative() }),
});
export async function complete(body: string) {
  const raw = await api("chat/completions", body);
  const bill = usage.safeParse(raw);
  if (!bill.success) throw new AiError("OpenRouter did not confirm usage. Check the usage history.");
  const response = z
    .object({
      choices: z
        .array(z.object({ finish_reason: z.literal("stop"), message: z.object({ content: z.string() }) }))
        .length(1),
    })
    .safeParse(raw);
  return {
    cost: bill.data.usage.cost,
    tokens: bill.data.usage.total_tokens,
    content: response.data?.choices[0].message.content,
  };
}
