import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { deleteManifestSnapshot, getManifestSnapshot } from "@/lib/manifests";

export const runtime = "nodejs";

export async function GET(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session.userId) return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  if (!session.isActive) return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });

  const { id } = await context.params;
  const snapshot = await getManifestSnapshot(id);
  if (!snapshot) return NextResponse.json({ ok: false, error: "Manifest snapshot not found." }, { status: 404 });
  return NextResponse.json({ ok: true, snapshot });
}

export async function DELETE(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session.userId) return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  if (!session.isActive) return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });
  if (session.role !== "admin" && session.role !== "manager") {
    return NextResponse.json({ ok: false, error: "Manager or admin role is required to delete manifest snapshots." }, { status: 403 });
  }

  const { id } = await context.params;
  const deleted = await deleteManifestSnapshot(id);
  if (!deleted) return NextResponse.json({ ok: false, error: "Manifest snapshot not found." }, { status: 404 });
  return NextResponse.json({ ok: true, id });
}
