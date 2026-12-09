import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import {
  diffSavedSnapshots,
  getManifestSnapshot,
  listManifestDates,
  listSnapshotsForDate,
  ManifestValidationError,
  normalizeManifestDate,
  saveManifestSnapshot,
} from "@/lib/manifests";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session.userId) return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  if (!session.isActive) return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });

  try {
    const rawDate = req.nextUrl.searchParams.get("date");
    if (rawDate) {
      const manifestDate = normalizeManifestDate(rawDate);
      const snapshots = await listSnapshotsForDate(manifestDate);
      const latest = snapshots.length > 0 ? await getManifestSnapshot(snapshots[0].id) : null;
      const latestDiff = snapshots.length >= 2 ? await diffSavedSnapshots(snapshots[1].id, snapshots[0].id) : null;
      return NextResponse.json({ ok: true, manifestDate, snapshots, latest, latestDiff });
    }
    const dates = await listManifestDates();
    return NextResponse.json({ ok: true, dates });
  } catch (error) {
    if (error instanceof ManifestValidationError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 400 });
    }
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "Failed to load manifests." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session.userId) return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  if (!session.isActive) return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });

  try {
    const body: unknown = await req.json();
    const result = await saveManifestSnapshot(body, session.userId);
    return NextResponse.json({ ok: true, ...result }, { status: result.unchanged ? 200 : 201 });
  } catch (error) {
    if (error instanceof ManifestValidationError || error instanceof SyntaxError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 400 });
    }
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "Failed to save manifest." }, { status: 500 });
  }
}
