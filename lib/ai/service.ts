import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { AiError, defaults, canRun, policy, selectModel, type Advice, type Settings, type Model } from "./policy";
import { complete, hasKey, models, prepare } from "./router";
import { instructions, recommendations, type facts } from "./investigator";

type Reader = Pick<Prisma.TransactionClient, "aiRevision" | "aiRun">;
type Actor = { userId: string; displayName: string; role: string };
const site = process.env.TEMCO_DEV_MODE || "production";
const where = { site };
const lock = (tx: Prisma.TransactionClient) => tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(8101355)`;
export async function current(db: Reader = prisma) {
  const last = await db.aiRevision.findFirst({ where, orderBy: { createdAt: "desc" } });
  return { revision: last?.id ?? "base", settings: last ? policy.parse(last.settings) : defaults };
}
export async function save(actor: Actor, revision: string, settings: Settings) {
  if (actor.role !== "admin") throw new AiError("Administrator required.");
  if (settings.enabled) {
    const list = await models();
    selectModel(
      { ...settings, reconciliation: { ...settings.reconciliation, model: "", effort: "inherit" } },
      list,
    );
    if (settings.reconciliation.enabled) selectModel(settings, list);
  }
  await prisma.$transaction(async (tx) => {
    await lock(tx);
    if ((await current(tx)).revision !== revision)
      throw new AiError("Configuration changed. Reload before saving.");
    await tx.aiRevision.create({ data: { site, actor: actor.displayName, settings, createdAt: new Date() } });
  });
}
function month() {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}
async function spent(db: Reader) {
  const totals = await db.aiRun.aggregate({
    where: { site, createdAt: { gte: month() } },
    _sum: { cost: true, reserved: true },
  });
  return { cost: totals._sum.cost ?? 0, reserved: totals._sum.reserved ?? 0 };
}
export async function dashboard() {
  const list = await models().catch(() => [] as Model[]);
  const [config, usage, revisions, runs, byUser] = await Promise.all([
    current(),
    spent(prisma),
    prisma.aiRevision.findMany({ where, take: 20, orderBy: { createdAt: "desc" } }),
    prisma.aiRun.findMany({ where, take: 50, orderBy: { createdAt: "desc" }, omit: { result: true } }),
    prisma.aiRun.groupBy({
      by: ["actor", "feature"],
      where: { site, createdAt: { gte: month() } },
      _count: true,
      _sum: { cost: true, tokens: true },
    }),
  ]);
  return {
    ...config,
    site,
    usage,
    byUser,
    configured: hasKey(),
    models: list,
    revisions: revisions.map((r) => ({
      id: r.id,
      actor: r.actor,
      at: r.createdAt.toISOString(),
      settings: policy.parse(r.settings),
    })),
    runs: runs.map((r) => ({
      ...r,
      createdAt: r.createdAt.toISOString(),
      finishedAt: r.finishedAt?.toISOString(),
    })),
  };
}
export type Dashboard = Awaited<ReturnType<typeof dashboard>>;

export async function access(role: string) {
  const config = await current();
  return { enabled: hasKey() && canRun(config.settings, role), revision: config.revision };
}
export async function lastRecommendations(auditId: string, revision: string, db: Reader = prisma) {
  const rows = await db.aiRun.findMany({
    where: { site, auditId, revision, status: "Complete", feature: "Order recommendation" },
    orderBy: { createdAt: "desc" },
    select: { id: true, model: true, result: true, createdAt: true },
  });
  const seen = new Set<string>();
  return rows.flatMap((r) =>
    (r.result as Advice[]).flatMap((a) => {
      if (seen.has(a.version + "|" + a.findingAt)) return [];
      seen.add(a.version + "|" + a.findingAt);
      return [{ ...a, run: r.id, model: r.model, at: r.createdAt.toISOString() }];
    }),
  );
}
type Input = ReturnType<typeof facts>;
export async function execute(
  actor: Actor,
  auditId: string | null,
  inputs: Input[],
  revision: string,
  gateway = { models, complete, hasKey },
  replaceRun?: string,
) {
  if (inputs.length !== 1) throw new AiError("Choose a single item to investigate.");
  if (!gateway.hasKey()) throw new AiError("OpenRouter is not configured.");
  const config = await current();
  if (config.revision !== revision) throw new AiError("AI settings changed. Refresh first.");
  const { settings } = config;
  if (!canRun(settings, actor.role) || (!auditId && actor.role !== "admin"))
    throw new AiError("This feature is disabled or unavailable.");
  const route = selectModel(settings, await gateway.models());
  const { body, reserve } = prepare(
    route,
    [
      { role: "system", content: instructions + "\nSite guidance\n" + settings.reconciliation.instructions },
      { role: "user", content: JSON.stringify(inputs.map((i) => i.evidence)) },
    ],
    inputs.length,
  );
  const run = await prisma.$transaction(async (tx) => {
    await lock(tx);
    if ((await current(tx)).revision !== revision) throw new AiError("AI settings changed. Refresh first.");
    const usage = await spent(tx);
    if (reserve > settings.reconciliation.limit || usage.cost + usage.reserved + reserve > settings.monthly)
      throw new AiError("This request exceeds the run or monthly budget. Review AI Management.");
    if (
      await tx.aiRun.findFirst({
        where: { site, auditId, status: "Running", createdAt: { gt: new Date(Date.now() - 90000) } },
      })
    )
      throw new AiError("An investigation is already running. Refresh in a minute.");
    if (auditId) {
      const cached = await lastRecommendations(auditId, revision, tx);
      if (
        cached.find((a) => a.version === inputs[0].version && a.findingAt === inputs[0].findingAt)?.run !==
        replaceRun
      )
        throw new AiError("Another reviewer finished these items. Load saved recommendations.");
    }
    return tx.aiRun.create({
      data: {
        site,
        feature: auditId ? "Order recommendation" : "Connection test",
        actor: actor.displayName,
        actorId: actor.userId,
        revision,
        model: route.id,
        effort: route.effort,
        provider: route.provider,
        auditId,
        items: inputs.length,
        reserved: reserve,
        status: "Running",
      },
    });
  });
  let bill: Awaited<ReturnType<typeof complete>> | undefined;
  try {
    bill = await gateway.complete(body);
    const items = recommendations(bill.content, inputs);
    await prisma.aiRun.update({
      where: { id: run.id },
      data: {
        status: "Complete",
        finishedAt: new Date(),
        tokens: bill.tokens,
        cost: bill.cost,
        reserved: 0,
        result: items,
      },
    });
    return { items, run: run.id, model: route.id, cost: bill.cost, at: run.createdAt.toISOString() };
  } catch (e) {
    await prisma.aiRun.updateMany({
      where: { id: run.id, status: "Running" },
      data: {
        status: bill ? "Invalid response" : "Unconfirmed",
        finishedAt: new Date(),
        ...(bill && { tokens: bill.tokens, cost: bill.cost, reserved: 0 }),
      },
    });
    throw e;
  }
}
