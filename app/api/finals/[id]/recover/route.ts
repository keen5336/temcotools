import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { getSession } from "@/lib/auth";
import { RelayError } from "@/lib/api-relay/model";
import { getRelayStatus, requestViaRelay } from "@/lib/api-relay/service";
import { FinalsError } from "@/lib/finals";
import { approveMissingLabels, recoveryRequest, reviewMissingLabels } from "@/lib/finals-recovery";
import { lookupOrderLabels } from "@/lib/wms-order-inquiry";

export const runtime = "nodejs";

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  const fail = (error: string, status: number) => NextResponse.json({ ok: false, error }, { status });
  if (!session.userId) return fail("Authentication is required.", 401);
  if (!session.isActive) return fail("User account is inactive.", 403);
  const { id } = await context.params;
  const parsed = recoveryRequest.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail("Choose a missing line and valid labels.", 400);
  const input = parsed.data;
  try {
    if (input.action === "approve") {
      const result = await approveMissingLabels(id, session.userId, input);
      return NextResponse.json({ ok: true, result });
    }
    if (!session.apiRelaySessionId) return fail("Connect WMS to look up this order.", 409);
    const owner = { userId: session.userId, sessionId: session.apiRelaySessionId };
    const status = await getRelayStatus(owner);
    const connection = status.connections.find(c => c.id === input.connectionId && c.ready && c.relayId === "wms");
    if (!connection) return fail("Reconnect the WMS tab and try again.", 409);
    const review = await reviewMissingLabels(id, input.manifestItemId, session.userId, (order, sku) =>
      lookupOrderLabels((op, params) => requestViaRelay(owner, connection.id, op, params), order, sku));
    return NextResponse.json({ ok: true, review });
  } catch (error) {
    if (error instanceof FinalsError || error instanceof RelayError) return fail(error.message, error.status);
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2025", "P2034"].includes(error.code)) {
      return fail("Inventory or the Final changed. Refresh the board and check the line again.", 409);
    }
    return fail(input.action === "lookup" ? "Order Inquiry failed. Check WMS and try again." :
      "Could not confirm the amendment. Refresh the board before trying again.", 500);
  }
}
