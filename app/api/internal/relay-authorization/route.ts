import { timingSafeEqual, createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { RelayError } from "@/lib/api-relay/model";
import { saveRecording } from "@/lib/api-relay/debug";
import { currentRelayAdmin, validateRelayBinding } from "@/lib/api-relay/definitions";
import { relayBody, relayFailure, relayReply } from "@/lib/api-relay/http";

export async function POST(request: NextRequest) {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) return relayReply({ error: "Unavailable." }, 503);
  const expected = Buffer.from(createHash("sha256").update(`temco-api-relay-control-v1:${secret}`).digest("hex"));
  const supplied = Buffer.from(request.headers.get("x-api-relay-key") || "");
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return relayReply({ error: "Not found." }, 404);
  try {
    const body = await relayBody(request);
    const definition = await validateRelayBinding(body);
    if (body.debug) {
      const { owner, origin } = body as { owner: { userId: string }; origin: string };
      await currentRelayAdmin(owner.userId);
      if (body.debug !== "start") await saveRecording(owner.userId, origin, definition, body.debug);
      return relayReply({ ok: true, debugApproved: true });
    }
    return relayReply({ ok: true });
  } catch (error) { return error instanceof RelayError ? relayFailure(error) : relayReply({ error: "Authorization unavailable." }, 503); }
}
