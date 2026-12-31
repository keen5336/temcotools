import { NextRequest, NextResponse } from "next/server";
import { PutAwayDateError } from "@/lib/lpn-put-away";
import { getSession } from "@/lib/auth";
import { getLpnPutAwayFromInventory } from "@/lib/wms-inventory";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session.userId) return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  if (!session.isActive) return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });

  try {
    const rawDate = req.nextUrl.searchParams.get("date")?.trim() || undefined;
    const override = req.nextUrl.searchParams.get("dispatchDate")?.trim() || undefined;
    const data = await getLpnPutAwayFromInventory(rawDate, override);
    return NextResponse.json({ ok: true, data });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof PutAwayDateError ? error.message : "Failed to load received LPNs from Inventory." },
      { status: error instanceof PutAwayDateError ? 400 : 500 },
    );
  }
}
