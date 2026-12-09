import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { diffSavedSnapshots } from "@/lib/manifests";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session.userId) return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  if (!session.isActive) return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });

  const fromId = req.nextUrl.searchParams.get("from")?.trim() || "";
  const toId = req.nextUrl.searchParams.get("to")?.trim() || "";
  if (!fromId || !toId) {
    return NextResponse.json({ ok: false, error: "Both from and to snapshot IDs are required." }, { status: 400 });
  }

  const result = await diffSavedSnapshots(fromId, toId);
  if (!result) return NextResponse.json({ ok: false, error: "One or both manifest snapshots were not found." }, { status: 404 });
  return NextResponse.json({ ok: true, ...result });
}
