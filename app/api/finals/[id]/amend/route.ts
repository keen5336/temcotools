import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { finalsAmendSchema } from "@/lib/finals-core";
import { amendFinalsReport, FinalsError } from "@/lib/finals";

export const runtime = "nodejs";

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session.userId) return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  if (!session.isActive) return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });

  try {
    const { id } = await context.params;
    let body: unknown = {};
    try {
      const text = await req.text();
      if (text.trim()) body = JSON.parse(text);
    } catch {
      return NextResponse.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
    }
    const parsed = finalsAmendSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: parsed.error.issues[0]?.message || "Invalid amend payload." },
        { status: 400 },
      );
    }

    const result = await amendFinalsReport({
      id,
      userId: session.userId,
      owner: session.apiRelaySessionId
        ? { userId: session.userId, sessionId: session.apiRelaySessionId }
        : undefined,
      connectionId: parsed.data.connectionId,
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    if (error instanceof FinalsError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: error.status });
    }
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to amend Finals report." },
      { status: 500 },
    );
  }
}
