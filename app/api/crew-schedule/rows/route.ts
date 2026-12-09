import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { createCrewScheduleRow, CrewScheduleValidationError } from "@/lib/crew-schedule";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session.userId) {
    return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  }
  if (!session.isActive) {
    return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });
  }

  try {
    const body: unknown = await req.json();
    const row = await createCrewScheduleRow(body);
    return NextResponse.json({ ok: true, row }, { status: 201 });
  } catch (error) {
    if (error instanceof CrewScheduleValidationError || error instanceof SyntaxError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 400 });
    }
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to create row." },
      { status: 500 },
    );
  }
}
