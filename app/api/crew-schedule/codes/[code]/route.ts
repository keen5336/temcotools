import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { CrewScheduleValidationError, updateCrewScheduleCode } from "@/lib/crew-schedule";

export const runtime = "nodejs";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ code: string }> },
) {
  const session = await getSession();
  if (!session.userId) {
    return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  }
  if (!session.isActive) {
    return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });
  }

  try {
    const { code } = await context.params;
    const body: unknown = await req.json();
    const updated = await updateCrewScheduleCode(decodeURIComponent(code), body);
    return NextResponse.json({ ok: true, code: updated });
  } catch (error) {
    if (error instanceof CrewScheduleValidationError || error instanceof SyntaxError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 400 });
    }
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to update code." },
      { status: 500 },
    );
  }
}
