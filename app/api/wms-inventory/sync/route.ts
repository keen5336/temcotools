import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { RelayError } from "@/lib/api-relay/model";
import { syncWmsInventoryViaRelay, WmsInventoryValidationError } from "@/lib/wms-inventory";

export const runtime = "nodejs";
export const maxDuration = 260;

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session.userId) return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  if (!session.isActive) return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });
  if (!session.apiRelaySessionId) {
    return NextResponse.json({ ok: false, error: "Sign in with your updated account before using WMS relay sync." }, { status: 401 });
  }

  try {
    let body: Record<string, unknown> = {};
    try {
      const parsed: unknown = await req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch {
      body = {};
    }

    const sync = await syncWmsInventoryViaRelay({
      owner: { userId: session.userId, sessionId: session.apiRelaySessionId },
      connectionId: typeof body.connectionId === "string" ? body.connectionId : undefined,
      reportUid: typeof body.reportUid === "string" ? body.reportUid : undefined,
      filterSysId: typeof body.filterSysId === "string" ? body.filterSysId : undefined,
    });
    return NextResponse.json({ ok: true, sync });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to sync WMS inventory.";
    const status =
      error instanceof RelayError
        ? error.status
        : error instanceof WmsInventoryValidationError
          ? 400
          : 500;
    return NextResponse.json({ ok: false, error: message }, { status });
  }
}
