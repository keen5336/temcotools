import type { NextRequest } from "next/server";
import { z } from "zod";
import { relayBody, relayFailure, relayUser, relayReply } from "@/lib/api-relay/http";
import { RelayError } from "@/lib/api-relay/model";
import { finishPropertyLabel, previewPropertyLabel, reservePropertyLabel } from "@/lib/property-label-jobs";
const id = z.string().uuid();
const unit = { lpn: z.string().trim().min(1).max(80), auditId: id.optional() };
const printerId = z.string().min(1).max(120);
const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("preview"), ...unit }),
  z.object({ action: z.literal("auto"), ...unit, auditId: id, observationId: id, printerId }),
  z.object({
    action: z.literal("print"),
    ...unit,
    printerId,
    revision: z.string().length(64),
    selection: z.object({
      kind: z.enum(["standard", "pick", "mars"]),
      test: z.boolean(),
      date: z.string().max(10),
      lane: z.string().max(12),
    }),
  }),
  z.object({ action: z.literal("finish"), id, status: z.enum(["sent", "submitted", "uncertain"]) }),
]);
export async function POST(request: NextRequest) {
  try {
    const { user } = await relayUser(request);
    if (process.env.TEMCO_DEV_MODE === "live") throw new RelayError("Use production for warehouse labels.", 403);
    const parsed = input.safeParse(await relayBody(request));
    if (!parsed.success) throw new RelayError("Check the unit and print selection.");
    const data = parsed.data;
    switch (data.action) {
      case "preview":
        return relayReply(await previewPropertyLabel(data, user.id));
      case "auto":
      case "print":
        return relayReply(await reservePropertyLabel(data, user.id, data));
      case "finish":
        await finishPropertyLabel(data.id, user.id, data.status);
        return relayReply({ ok: true });
    }
  } catch (e) {
    return e instanceof RelayError
      ? relayFailure(e)
      : relayReply({ error: "Unable to confirm print status. Check the printer before retrying." }, 503);
  }
}
