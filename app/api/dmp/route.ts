import type { NextRequest } from "next/server";
import { relayUser, relayReply, relayBody, relayFailure } from "@/lib/api-relay/http";
import { RelayError } from "@/lib/api-relay/model";
import { requestDmpLookup } from "@/lib/api-relay/service";
import { parseLookup } from "@/lib/dmp-core";
import { recordLookup, savedCheck } from "@/lib/dmp";

export const runtime = "nodejs";
export const maxDuration = 320;

export async function POST(req: NextRequest) {
  try {
    const { session, user } = await relayUser(req);
    const body = await relayBody(req);
    if (typeof body.savedId === "string") return relayReply(await savedCheck(user.id, body.savedId));
    const lookup = parseLookup(body.kind, body.query);
    if (!lookup) throw new RelayError("Enter a valid delivery date, order number, MSN or delivery ID.");
    if (!session.apiRelaySessionId || typeof body.connectionId !== "string") throw new RelayError("Connect a DMP tab first.", 409);
    const owner = { userId: user.id, sessionId: session.apiRelaySessionId };
    const response = await requestDmpLookup(owner, body.connectionId, lookup);
    return relayReply(await recordLookup(user.id, lookup, response));
  } catch (e) {
    if (e instanceof RelayError) return relayFailure(e);
    return relayReply({ error: "Lookup unavailable. Check the DMP connection and saved history before retrying." }, 503);
  }
}
