import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { CrewScheduleValidationError, getCrewScheduleBoard } from "@/lib/crew-schedule";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session.userId) {
    return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  }
  if (!session.isActive) {
    return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });
  }

  try {
    const start = req.nextUrl.searchParams.get("start");
    const end = req.nextUrl.searchParams.get("end");
    const board = await getCrewScheduleBoard({ start, end });
    return NextResponse.json({ ok: true, ...board });
  } catch (error) {
    if (error instanceof CrewScheduleValidationError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 400 });
    }
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to load crew schedule." },
      { status: 500 },
    );
  }
}
