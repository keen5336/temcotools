import { NextRequest } from "next/server";
import { z } from "zod";
import { relayBody, relayReply, relayUser } from "@/lib/api-relay/http";
import { RelayError } from "@/lib/api-relay/model";
import { reverseRelay } from "@/lib/api-relay/service";
import { advanceReverseLabel, reviewReverseLabels, savedReverseLabel } from "@/lib/reverse-label";
import { labelSchema } from "@/lib/wms-order-inquiry";

export const runtime = "nodejs";
export const maxDuration = 180;
const id = z.string().min(1).max(150);
const command = z.discriminatedUnion("action", [
  z.object({ action: z.literal("review"), connectionId: id, lpns: z.array(labelSchema).min(1).max(100) }).strict(),
  z.object({ action: z.literal("approve"), connectionId: id, id, approved: z.literal(true) }).strict(),
  z.object({ action: z.literal("generate"), connectionId: id, id }).strict(),
  z.object({ action: z.literal("label"), id }).strict(),
]);

export async function POST(request: NextRequest) {
  try {
    const { user, session } = await relayUser(request);
    if (process.env.TEMCO_DEV_MODE === "copy") throw new RelayError("Reverse labeling is unavailable in Copy mode.", 403);
    const parsed = command.safeParse(await relayBody(request));
    if (!parsed.success) throw new RelayError("Select up to 100 valid inventory LPNs or reopen the review.");
    const input = parsed.data;
    if (input.action === "label") return relayReply(await savedReverseLabel(input.id));
    if (!session.apiRelaySessionId) throw new RelayError("Sign in again to use WMS.", 401);
    const operator = { userId: user.id, connectionId: input.connectionId };
    const call = await reverseRelay({ userId: user.id, sessionId: session.apiRelaySessionId }, input.connectionId);
    if (input.action === "review") {
      const items = await reviewReverseLabels(operator, [...new Set(input.lpns)], call);
      return relayReply({ items });
    }
    return relayReply({ item: await advanceReverseLabel(operator, input.id, input.action, call) });
  } catch (error) {
    return error instanceof RelayError ? relayReply({ error: error.message }, error.status)
      : relayReply({ error: "Could not confirm the operation. Refresh inventory and check WMS before repeating it." }, 502);
  }
}
