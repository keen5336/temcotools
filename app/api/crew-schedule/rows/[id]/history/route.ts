import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import {
  CrewScheduleValidationError,
  getCrewScheduleEmployeeHistory,
} from "@/lib/crew-schedule";

export const runtime = "nodejs";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const session = await getSession();
  if (!session.userId) {
    return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  }
  if (!session.isActive) {
    return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });
  }

  try {
    const { id } = await context.params;
    const history = await getCrewScheduleEmployeeHistory(id);
    return NextResponse.json({ ok: true, ...history });
  } catch (error) {
    if (error instanceof CrewScheduleValidationError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 404 });
    }
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to load employee history." },
      { status: 500 },
    );
  }
}
