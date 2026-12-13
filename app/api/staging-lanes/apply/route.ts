import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { RelayError } from "@/lib/api-relay/model";
import { ManifestValidationError } from "@/lib/manifests-core";
import { applyStagingPlanToWms, StagingLaneValidationError } from "@/lib/staging-lanes";

export const runtime = "nodejs";
export const maxDuration = 120;

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session.userId) return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  if (!session.isActive) return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });
  if (!session.apiRelaySessionId) {
    return NextResponse.json({ ok: false, error: "Sign in with your updated account before using WMS relay." }, { status: 401 });
  }

  try {
    const body = (await req.json()) as Record<string, unknown>;
    if (!body || typeof body.dispatchDate !== "string") {
      return NextResponse.json({ ok: false, error: "dispatchDate (YYYY-MM-DD) is required." }, { status: 400 });
    }
    if (typeof body.reviewId !== "string" || !body.reviewId) {
      return NextResponse.json({ ok: false, error: "Preview the staging plan before approving." }, { status: 400 });
    }
    const result = await applyStagingPlanToWms({
      owner: { userId: session.userId, sessionId: session.apiRelaySessionId },
      dispatchDate: body.dispatchDate,
      reviewId: body.reviewId,
      connectionId: typeof body.connectionId === "string" ? body.connectionId : undefined,
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    const status =
      error instanceof RelayError
        ? error.status
        : error instanceof ManifestValidationError || error instanceof StagingLaneValidationError || error instanceof SyntaxError
          ? 400
          : 500;
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to apply staging lanes to WMS." },
      { status },
    );
  }
}
