import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db/warehouse";
import { saveTruckPlan } from "@/lib/dispatch-staging";
import { normalizeManifestDate } from "@/lib/manifests-core";
import { parseLayout } from "@/lib/staging-editor";
import { parseStagingEdits } from "@/lib/staging-lanes-core";
import { getSession } from "@/lib/auth";
import { RelayError } from "@/lib/api-relay/model";
import { ManifestValidationError } from "@/lib/manifests-core";
import { buildLiveStagingPlan, StagingLaneValidationError } from "@/lib/staging-lanes";

export const runtime = "nodejs";
export const maxDuration = 600;

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session.userId) return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  if (!session.isActive) return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });

  try {
    const body = (await req.json()) as Record<string, unknown>;
    if (!body || typeof body.dispatchDate !== "string") {
      return NextResponse.json({ ok: false, error: "dispatchDate (YYYY-MM-DD) is required." }, { status: 400 });
    }
    const result = await buildLiveStagingPlan({
      owner: { userId: session.userId, sessionId: session.apiRelaySessionId ?? "" },
      dispatchDate: body.dispatchDate,
      layout: parseLayout(body.layout),
      arrange: body.arrange === true,
      edits: parseStagingEdits(body.edits),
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
      { ok: false, error: error instanceof Error ? error.message : "Failed to build staging plan." },
      { status },
    );
  }
}

// Local approval never invokes the relay or writes to WMS.
export async function PUT(req: NextRequest) {
  const session = await getSession();
  if (!session.userId || !session.isActive) return NextResponse.json({ ok: false, error: "Sign in again." }, { status: 401 });
  const userId = session.userId;
  try {
    const body = await req.json();
    if (typeof body?.dispatchDate !== "string" || typeof body.reviewId !== "string")
      throw new StagingLaneValidationError("Review the staging plan first.");
    const date = normalizeManifestDate(body.dispatchDate);
    const revision = await prisma.$transaction(tx => saveTruckPlan(tx, date, body.reviewId, userId, parseStagingEdits(body.edits)), { isolationLevel: "Serializable" });
    return NextResponse.json({ ok: true, revision });
  } catch (err) {
    const error = err instanceof StagingLaneValidationError || err instanceof ManifestValidationError
      ? err.message : "Could not save the plan. Refresh the manifest and review staging.";
    return NextResponse.json({ ok: false, error }, { status: 409 });
  }
}
