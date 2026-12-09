import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { RelayError } from "@/lib/api-relay/model";
import { StagingLaneValidationError, syncLocksFromWms } from "@/lib/staging-lanes";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session.userId) return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  if (!session.isActive) return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });
  if (!session.apiRelaySessionId) {
    return NextResponse.json({ ok: false, error: "Sign in with your updated account before using WMS relay." }, { status: 401 });
  }

  try {
    let body: Record<string, unknown> = {};
    try {
      const parsed: unknown = await req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch {
      body = {};
    }
    const minRouteNumber =
      typeof body.minRouteNumber === "number" && Number.isInteger(body.minRouteNumber) && body.minRouteNumber >= 0
        ? body.minRouteNumber
        : 21;
    const result = await syncLocksFromWms({
      owner: { userId: session.userId, sessionId: session.apiRelaySessionId },
      connectionId: typeof body.connectionId === "string" ? body.connectionId : undefined,
      minRouteNumber,
      userId: session.userId,
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    const status =
      error instanceof RelayError
        ? error.status
        : error instanceof StagingLaneValidationError
          ? 400
          : 500;
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to sync route locks from WMS." },
      { status },
    );
  }
}
