import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { RelayError } from "@/lib/api-relay/model";
import { importPickWaveFromWms } from "@/lib/pick-waves-wms";
import { PickWaveValidationError } from "@/lib/pick-wave-validation";

export const runtime = "nodejs";
export const maxDuration = 150;

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session.userId) return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  if (!session.isActive) return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });
  if (!session.apiRelaySessionId) {
    return NextResponse.json({ ok: false, error: "Sign in with your updated account before using WMS relay import." }, { status: 401 });
  }

  try {
    const body: unknown = await req.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ ok: false, error: "Invalid request payload." }, { status: 400 });
    }
    const input = body as Record<string, unknown>;
    if (typeof input.name !== "string" || typeof input.dispatchDate !== "string") {
      return NextResponse.json({ ok: false, error: "Pick-wave name and dispatch date are required." }, { status: 400 });
    }
    const result = await importPickWaveFromWms({
      owner: { userId: session.userId, sessionId: session.apiRelaySessionId },
      name: input.name,
      dispatchDate: input.dispatchDate,
      connectionId: typeof input.connectionId === "string" ? input.connectionId : undefined,
      columnName: typeof input.columnName === "string" ? input.columnName : undefined,
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to import pick wave from WMS.";
    const status =
      error instanceof RelayError
        ? error.status
        : error instanceof PickWaveValidationError || error instanceof SyntaxError
          ? 400
          : 500;
    return NextResponse.json({ ok: false, error: message }, { status });
  }
}
