import type { NextRequest } from "next/server";
import { relayUser, relayReply, relayBody, relayFailure } from "@/lib/api-relay/http";
import { RelayError } from "@/lib/api-relay/model";
import { requestDmpLookup } from "@/lib/api-relay/service";
import { makePlan, preview } from "@/lib/dmp-plan";
import { start, status, step, readReport } from "@/lib/dmp-sync";

export const runtime = "nodejs";
export const maxDuration = 320;

export async function POST(req: NextRequest) {
  try {
    const { session, user } = await relayUser(req);
    if (process.env.TEMCO_DEV_MODE === "live")
      throw new RelayError("Use the development copy for delivery sync.", 403);
    const { action, id, connectionId, dispatch, mode, budget, digest } = await relayBody(req);
    const admin = user.role === "admin";
    if (action === "status") return relayReply({ runs: await status(user.id), admin });
    if (action === "preview" || action === "start") {
      const plan = await makePlan(dispatch, mode, budget);
      if (action === "preview") return relayReply(preview(plan));
      if (!session.apiRelaySessionId || !connectionId) throw new RelayError("Connect a DMP tab first.", 409);
      return relayReply(await start(user.id, plan, digest));
    }
    if (typeof id !== "string") throw new RelayError("Select a saved sync.");
    if (action === "report") return relayReply(await readReport(id));
    if (action === "all" || action === "step" || action === "extend" || action === "finish" || action === "cancel") {
      const sessionId = session.apiRelaySessionId;
      return relayReply(
        await step(id, user.id, admin, action, async (lookup) => {
          if (!sessionId || typeof connectionId !== "string")
            throw new RelayError("Connect a DMP tab first.", 409);
          return requestDmpLookup({ userId: user.id, sessionId }, connectionId, lookup);
        }),
      );
    }
    throw new RelayError("Unknown sync action.");
  } catch (e) {
    if (e instanceof RelayError) return relayFailure(e);
    return relayReply({ error: "Sync unavailable. Refresh to check saved progress before resuming." }, 503);
  }
}
