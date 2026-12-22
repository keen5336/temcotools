import type { NextRequest } from "next/server";
import { relayUser, relayBody, relayFailure, relayReply } from "@/lib/api-relay/http";
import { RelayError } from "@/lib/api-relay/model";
import { reviewInput, saveReview, shipBoard } from "@/lib/ship-to-home";

export async function POST(request: NextRequest) {
  try {
    const { user, session } = await relayUser(request);
    if (process.env.TEMCO_DEV_MODE === "live")
      throw new RelayError("Open Ship To Home in production or the dev copy.", 403);
    const body = await relayBody(request);
    if (body.action === "save") {
      const input = reviewInput.safeParse(body);
      if (!input.success) throw new RelayError("Check the note and review date.");
      await saveReview(input.data, { id: user.id, role: user.role, name: session.displayName || user.id });
    } else if (body.action !== "refresh") throw new RelayError("Choose a Ship To Home action.");
    return relayReply(await shipBoard());
  } catch (e) {
    if (e instanceof RelayError) return relayFailure(e);
    return relayReply({ error: "Refresh Ship To Home to verify the latest saved information." }, 503);
  }
}
