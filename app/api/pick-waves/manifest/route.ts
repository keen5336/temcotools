import { NextRequest, NextResponse } from "next/server";
import { StagingLaneValidationError } from "@/lib/staging-lanes-core";
import { getSession } from "@/lib/auth";
import { ManifestValidationError } from "@/lib/manifests-core";
import { PickWaveValidationError } from "@/lib/pick-wave-validation";
import { createPickWaveFromManifest, getPickWaveManifestReadiness } from "@/lib/pick-waves-manifest";

export const runtime = "nodejs";
export const maxDuration = 120;

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session.userId) return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  if (!session.isActive) return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });

  const dispatchDate = req.nextUrl.searchParams.get("date")?.trim() || "";
  if (!dispatchDate) {
    return NextResponse.json({ ok: false, error: "Query param date (YYYY-MM-DD) is required." }, { status: 400 });
  }

  try {
    const readiness = await getPickWaveManifestReadiness(dispatchDate);
    return NextResponse.json({ ok: true, readiness });
  } catch (error) {
    if (error instanceof ManifestValidationError || error instanceof PickWaveValidationError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 400 });
    }
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to check pick-wave readiness." },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session.userId) return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  if (!session.isActive) return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });

  try {
    const body: unknown = await req.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ ok: false, error: "Invalid request payload." }, { status: 400 });
    }
    const input = body as Record<string, unknown>;
    if (typeof input.name !== "string" || typeof input.dispatchDate !== "string") {
      return NextResponse.json({ ok: false, error: "Pick-wave name and dispatch date are required." }, { status: 400 });
    }
    const result = await createPickWaveFromManifest({
      name: input.name,
      stagingReview: typeof input.stagingReview === "string" ? input.stagingReview : undefined,
      dispatchDate: input.dispatchDate,
      userId: session.userId,
      owner: session.apiRelaySessionId
        ? { userId: session.userId, sessionId: session.apiRelaySessionId }
        : undefined,
      manifestSnapshotId: typeof input.manifestSnapshotId === "string" ? input.manifestSnapshotId : undefined,
      inventorySyncId: typeof input.inventorySyncId === "string" ? input.inventorySyncId : undefined,
      connectionId: typeof input.connectionId === "string" ? input.connectionId : undefined,
    });
    return NextResponse.json({ ok: true, ...result }, { status: 201 });
  } catch (error) {
    if (error instanceof ManifestValidationError || error instanceof PickWaveValidationError || error instanceof StagingLaneValidationError || error instanceof SyntaxError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 400 });
    }
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to create pick wave from manifest." },
      { status: 500 },
    );
  }
}
