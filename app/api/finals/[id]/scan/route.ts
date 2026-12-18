import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { finalsScanSchema } from "@/lib/finals-core";
import { FinalsError, scanFinalsReport } from "@/lib/finals";

export const runtime = "nodejs";

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session.userId) return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  if (!session.isActive) return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });

  try {
    const { id } = await context.params;
    const raw: unknown = await req.json();
    const parsed = finalsScanSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: parsed.error.issues[0]?.message || "Invalid scan payload." },
        { status: 400 },
      );
    }

    const result = await scanFinalsReport({
      id,
      scannedValue: parsed.data.scannedValue,
      lane: parsed.data.lane,
      source: parsed.data.source,
      itemId: parsed.data.itemId,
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
      { ok: false, error: error instanceof Error ? error.message : "Failed to process scan." },
      { status: 500 },
    );
  }
}
