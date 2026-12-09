import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import {
  CrewScheduleValidationError,
  deleteCrewScheduleRow,
  updateCrewScheduleRow,
} from "@/lib/crew-schedule";

export const runtime = "nodejs";

export async function PATCH(
  req: NextRequest,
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
    const body: unknown = await req.json();
    const row = await updateCrewScheduleRow(id, body);
    return NextResponse.json({ ok: true, row });
  } catch (error) {
    if (error instanceof CrewScheduleValidationError || error instanceof SyntaxError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 400 });
    }
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to update row." },
      { status: 500 },
    );
  }
}

export async function DELETE(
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
    const result = await deleteCrewScheduleRow(id);
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    if (error instanceof CrewScheduleValidationError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 400 });
    }
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to delete row." },
      { status: 500 },
    );
  }
}
