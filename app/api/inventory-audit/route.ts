import { checkDeliveries, checkingDeliveries } from "@/lib/property-checks";
import { after, type NextRequest } from "next/server";
import { previewRecovery, recoverWave, recoveryChoices } from "@/lib/property-recovery";
import { recordReview, reviewReport, reviewManager } from "@/lib/property-reviews";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { relayBody, relayFailure, relayReply, relayUser } from "@/lib/api-relay/http";
import { RelayError } from "@/lib/api-relay/model";
import {
  auditDetail,
  auditNote,
  beginAudit,
  cancelEmpty,
  finishAudit,
  observe,
  previewAudit,
} from "@/lib/property-audit";

export const maxDuration = 320;

const id = z.string().uuid();
const value = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine((s) => !s.includes("\0"));
const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("waves") }),
  z.object({ action: z.literal("previewRecovery"), waveId: z.string().min(1).max(100) }),
  z.object({ action: z.literal("recover"), waveId: z.string().min(1).max(100), digest: z.string().length(64) }),
  z.object({ action: z.literal("investigate"), id }),
  z.object({ action: z.literal("results"), id, view: z.literal("reconciliation").optional() }),
  z.object({
    action: z.literal("review"),
    view: z.literal("reconciliation").optional(),
    findingAt: z.string().datetime().optional(),
    tasks: z.array(z.enum(["dock","freight","replacement","short"])).max(4).optional(),
    id,
    identity: z.string().min(1).max(2000),
    version: z.string().length(64),
    topic: z.string().min(1).max(30),
    choice: z.enum(["refer", "short_ship", "resolve", "note", "snooze", "reopen", "mars", "undo", "moved", "no_action", "undo_no_action"]),
    note: z
      .string()
      .trim()
      .max(1000)
      .refine((s) => !s.includes("\0")),
    hours: z.number().int().optional(),
  }),
  z.object({ action: z.literal("preview"), dispatch: z.string() }),
  z.object({ action: z.literal("begin"), dispatch: z.string(), digest: z.string().length(64) }),
  z.object({ action: z.literal("detail"), id }),
  z.object({
    action: z.literal("scan"),
    id,
    operationId: id,
    value,
    source: z.enum(["manual", "scanner", "camera"]),
  }),
  z.object({ action: z.literal("note"), id, lpn: value, note: z.string().trim().max(500) }),
  z.object({
    action: z.literal("finish"),
    id,
    count: z.number().int().nonnegative(),
    notes: z.string().trim().max(2000),
  }),
  z.object({ action: z.literal("cancel"), id }),
]);

export async function POST(request: NextRequest) {
  try {
    const { user, session } = await relayUser(request);
    if (process.env.TEMCO_DEV_MODE === "live")
      throw new RelayError("Open Inventory Audit in production or the dev copy.", 403);
    const parsed = input.safeParse(await relayBody(request));
    if (!parsed.success) throw new RelayError("Check the audit, date and scan value.");
    const data = parsed.data;
    const owner = session.apiRelaySessionId && { userId: user.id, sessionId: session.apiRelaySessionId };
    switch (data.action) {
      case "waves":
      case "previewRecovery":
      case "recover":
        if (!reviewManager(user.role)) throw new RelayError("A manager can recover a Pick Wave count.", 403);
        if (data.action === "waves") return relayReply(await recoveryChoices());
        if (data.action === "previewRecovery") return relayReply(await previewRecovery(data.waveId));
        return relayReply({ id: await recoverWave(data.waveId, data.digest, user.id) });
      case "review":
        await recordReview(data, { id: user.id, role: user.role, name: session.displayName || user.id });
        return relayReply(await reviewReport(data.id, data.view));
      case "investigate":
        if (!reviewManager(user.role)) throw new RelayError("Manager access required.", 403);
        if (!owner) throw new RelayError("Connect DMP and Ship to Home, then retry.", 409);
        await checkDeliveries(data.id, owner);
        return relayReply(await reviewReport(data.id, "reconciliation"));
      case "results":
        return relayReply({ ...await reviewReport(data.id, data.view), checking: checkingDeliveries(data.id) });
      case "preview":
        return relayReply(await previewAudit(data.dispatch));
      case "begin":
        return relayReply({ id: await beginAudit(data.dispatch, data.digest, user.id) });
      case "scan":
        return relayReply(await observe(data, user.id));
      case "note":
        await auditNote(data.id, data.lpn, data.note);
        break;
      case "finish":
        await finishAudit(data.id, user.id, data.count, data.notes);
        if (owner && data.count) after(async () => {
          try {
            await checkDeliveries(data.id, owner);
          } catch {
            // Closing the walk is independent of the relay. Managers can retry.
            console.warn("Audit delivery checks unavailable", data.id);
          }
        });
        break;
      case "cancel":
        await cancelEmpty(data.id, user.id);
        break;
    }
    return relayReply(await auditDetail(data.id));
  } catch (error) {
    if (error instanceof RelayError) return relayFailure(error);
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code))
      return relayReply({ error: "Another operator updated the audit. Refresh to see their work." }, 409);
    return relayReply(
      { error: "Unable to confirm the change. Refresh the audit to check saved progress." },
      503,
    );
  }
}
