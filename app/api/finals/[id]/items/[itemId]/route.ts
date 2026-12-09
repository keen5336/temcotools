import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { finalsItemToggleSchema } from "@/lib/finals-core";
import { FinalsError, toggleFinalsItemManual } from "@/lib/finals";

export const runtime = "nodejs";

export async function PATCH(req: NextRequest, context: { params: Promise<{ id: string; itemId: string }> }) {
  const session = await getSession();
  if (!session.userId) return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  if (!session.isActive) return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });

  try {
    const { id, itemId } = await context.params;
    const raw: unknown = await req.json();
    const parsed = finalsItemToggleSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: parsed.error.issues[0]?.message || "Invalid item update." },
        { status: 400 },
      );
    }

    const result = await toggleFinalsItemManual({
      id,
      itemId,
      finalized: parsed.data.finalized,
      manualNote: parsed.data.manualNote,
      userId: session.userId,
    });
    return NextResponse.json({ ok: true, result });
  } catch (error) {
    if (error instanceof FinalsError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: error.status });
    }
    if (error instanceof SyntaxError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 400 });
    }
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to update Finals item." },
      { status: 500 },
    );
  }
}
