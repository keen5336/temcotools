import type { NextRequest } from "next/server";
import { relayUser, relayReply, relayBody, relayFailure } from "@/lib/api-relay/http";
import { RelayError } from "@/lib/api-relay/model";
import { requestSthLookup, requireSthConnection } from "@/lib/api-relay/service";
import { warehouseCalendarDay } from "@/lib/pick-waves-manifest-core";
import { sthPlan } from "@/lib/sth";
import { planTargets, recentSth, sthReport, startSth, stepSth } from "@/lib/sth-sync";
export const runtime = "nodejs";
export const maxDuration = 320;
export async function POST(req: NextRequest) {
  try {
    const { user, session } = await relayUser(req);
    if (process.env.TEMCO_DEV_MODE === "live") throw new RelayError("Use production or the dev copy for Ship to Home.", 403);
    const { action, id, mode, dispatch, dates, order, digest, connectionId } = await relayBody(req);
    const admin = user.role === "admin";
    if (action === "status") return relayReply({ runs: await recentSth(user.id), admin });
    if (action === "preview" || action === "start") {
      const { plan, targets } = await planTargets(sthPlan(dispatch, mode, warehouseCalendarDay(), order));
      if (action === "preview") return relayReply(plan);
      if (plan.digest !== digest || JSON.stringify(plan.dates) !== JSON.stringify(dates))
        throw new RelayError("Dates or STH orders changed. Preview again.", 409);
      if (!session.apiRelaySessionId || typeof connectionId !== "string" || !connectionId)
        throw new RelayError("Connect a Ship to Home tab first.", 409);
      await requireSthConnection({ userId: user.id, sessionId: session.apiRelaySessionId }, connectionId);
      return relayReply(await startSth(plan, user.id, targets));
    }
    if (typeof id !== "string") throw new RelayError("Select a saved STH sync.");
    if (action === "report") return relayReply(await sthReport(id, user.id));
    if (action !== "step" && action !== "cancel") throw new RelayError("Unknown STH action.");
    const sessionId = session.apiRelaySessionId;
    if (action === "step" && (!sessionId || typeof connectionId !== "string" || !connectionId))
      throw new RelayError("Reconnect Ship to Home.", 409);
    return relayReply(
      await stepSth(id, user.id, action === "cancel", admin, (lookup) =>
        requestSthLookup({ userId: user.id, sessionId: sessionId! }, connectionId as string, lookup),
      ),
    );
  } catch (e) {
    if (e instanceof RelayError) return relayFailure(e);
    return relayReply({ error: "STH sync unavailable. Refresh to check saved progress." }, 503);
  }
}
