import { getFinalsBoard } from "@/lib/finals-board-data";
import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { finalsPatchSchema } from "@/lib/finals-core";
import { deleteFinalsReport, FinalsError, getFinalsReportDetail, updateFinalsReport } from "@/lib/finals";

export const runtime = "nodejs";

export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session.userId) return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  if (!session.isActive) return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });

  try {
    const { id } = await context.params;
    if (req.nextUrl.searchParams.get("view") === "board") {
      const board = await getFinalsBoard(id);
      if (!board) return NextResponse.json({ ok: false, error: "Finals report not found." }, { status: 404 });
      return NextResponse.json({ ok: true, board }, { headers: { "Cache-Control": "no-store" } });
    }
    const report = await getFinalsReportDetail(id);
    if (!report) return NextResponse.json({ ok: false, error: "Finals report not found." }, { status: 404 });
    return NextResponse.json({ ok: true, report });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to load Finals report." },
      { status: 500 },
    );
  }
}

export async function PATCH(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session.userId) return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  if (!session.isActive) return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });

  try {
    const { id } = await context.params;
    const raw: unknown = await req.json();
    const parsed = finalsPatchSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: parsed.error.issues[0]?.message || "Invalid update payload." },
        { status: 400 },
      );
    }
    const report = await updateFinalsReport({ id, ...parsed.data });
    return NextResponse.json({ ok: true, report });
  } catch (error) {
    if (error instanceof FinalsError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: error.status });
    }
    if (error instanceof SyntaxError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 400 });
    }
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to update Finals report." },
      { status: 500 },
    );
  }
}

export async function DELETE(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session.userId) return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  if (!session.isActive) return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });
  if (session.role !== "admin" && session.role !== "manager") {
    return NextResponse.json({ ok: false, error: "Manager or administrator access is required." }, { status: 403 });
  }

  try {
    const { id } = await context.params;
    const result = await deleteFinalsReport(id);
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    if (error instanceof FinalsError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: error.status });
    }
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to delete Finals report." },
      { status: 500 },
    );
  }
}
