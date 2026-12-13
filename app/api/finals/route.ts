import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { ManifestValidationError } from "@/lib/manifests-core";
import { finalsCreateSchema } from "@/lib/finals-core";
import { createFinalsReport, FinalsError, listFinalsWorkspace, previewFinalsReport } from "@/lib/finals";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session.userId) return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  if (!session.isActive) return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });

  try {
    const date = req.nextUrl.searchParams.get("previewDate");
    if (date !== null) return NextResponse.json({ ok: true, preview: await previewFinalsReport(date) });
    const includeArchived = req.nextUrl.searchParams.get("includeArchived") === "true";
    const workspace = await listFinalsWorkspace({ includeArchived });
    return NextResponse.json({ ok: true, ...workspace });
  } catch (error) {
    if (error instanceof ManifestValidationError) return NextResponse.json({ ok: false, error: error.message }, { status: 400 });
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to load Finals reports." },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session.userId) return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  if (!session.isActive) return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });

  try {
    const raw: unknown = await req.json();
    const parsed = finalsCreateSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: parsed.error.issues[0]?.message || "Invalid Finals request." },
        { status: 400 },
      );
    }

    const result = await createFinalsReport({
      dispatchDate: parsed.data.dispatchDate,
      title: parsed.data.title,
      reviewId: parsed.data.reviewId,
      userId: session.userId,
      owner: session.apiRelaySessionId
        ? { userId: session.userId, sessionId: session.apiRelaySessionId }
        : undefined,
      connectionId: parsed.data.connectionId,
    });
    return NextResponse.json({ ok: true, ...result }, { status: 201 });
  } catch (error) {
    if (error instanceof FinalsError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: error.status });
    }
    if (error instanceof ManifestValidationError || error instanceof SyntaxError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 400 });
    }
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to create Finals report." },
      { status: 500 },
    );
  }
}
