import type { NextRequest } from "next/server";
import { relayUser, relayBody, relayFailure, relayReply } from "@/lib/api-relay/http";
import { RelayError } from "@/lib/api-relay/model";
import { workInput, recordWork, worklist } from "@/lib/property-work";
export async function POST(request: NextRequest) {
  try {
    const { user, session } = await relayUser(request);
    if (process.env.TEMCO_DEV_MODE === "live")
      throw new RelayError("Open Worklist in production or the dev copy.", 403);
    const body = await relayBody(request);
    if (body.action === "save") {
      const input = workInput.safeParse(body);
      if (!input.success) throw new RelayError("Check the task, date and note.");
      await recordWork(input.data, { id: user.id, name: session.displayName || user.id, role: user.role });
    } else if (body.action !== "refresh") throw new RelayError("Choose a Worklist action.");
    return relayReply(await worklist());
  } catch (error) {
    if (error instanceof RelayError) return relayFailure(error);
    return relayReply(
      { error: "Unable to confirm the change. Refresh Worklist to check saved progress." },
      503,
    );
  }
}
