import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { CrewScheduleValidationError, importCrewScheduleFromWorkbook } from "@/lib/crew-schedule";

export const runtime = "nodejs";

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session.userId) {
    return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  }
  if (!session.isActive) {
    return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });
  }

  try {
    const formData = await req.formData();
    const file = formData.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json({ ok: false, error: "Please attach an Excel (.xlsx) workbook." }, { status: 400 });
    }
    if (file.size === 0) {
      return NextResponse.json({ ok: false, error: "Uploaded file is empty." }, { status: 400 });
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      return NextResponse.json({ ok: false, error: "Uploaded file exceeds 15 MB limit." }, { status: 400 });
    }

    const dryRun =
      req.nextUrl.searchParams.get("dryRun") === "true" || formData.get("dryRun") === "true";
    const archiveInactiveRaw = formData.get("archiveInactive");
    const archiveInactiveFromLatestMonth = archiveInactiveRaw === null ? true : archiveInactiveRaw !== "false";

    const buffer = await file.arrayBuffer();
    const result = await importCrewScheduleFromWorkbook(buffer, {
      dryRun,
      archiveInactiveFromLatestMonth,
      userId: session.userId,
    });

    return NextResponse.json({ ok: true, ...result }, { status: dryRun ? 200 : 201 });
  } catch (error) {
    if (error instanceof CrewScheduleValidationError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 400 });
    }
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to import workbook." },
      { status: 500 },
    );
  }
}
