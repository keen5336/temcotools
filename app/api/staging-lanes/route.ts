import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { ManifestValidationError } from "@/lib/manifests-core";
import { getStagingLanesWorkspace, saveStagingLaneState, StagingLaneValidationError } from "@/lib/staging-lanes";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session.userId) return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  if (!session.isActive) return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });

  try {
    const rawDate = req.nextUrl.searchParams.get("date")?.trim() || undefined;
    const workspace = await getStagingLanesWorkspace(rawDate);
    return NextResponse.json({ ok: true, ...workspace });
  } catch (error) {
    if (error instanceof ManifestValidationError || error instanceof StagingLaneValidationError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 400 });
    }
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to load staging lanes." },
      { status: 500 },
    );
  }
}

export async function PUT(req: NextRequest) {
  const session = await getSession();
  if (!session.userId) return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  if (!session.isActive) return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });

  try {
    const body: unknown = await req.json();
    const saved = await saveStagingLaneState(body, session.userId);
    return NextResponse.json({ ok: true, ...saved });
  } catch (error) {
    if (error instanceof StagingLaneValidationError || error instanceof SyntaxError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 400 });
    }
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to save staging lane rules." },
      { status: 500 },
    );
  }
}
