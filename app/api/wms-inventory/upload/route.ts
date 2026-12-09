import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { syncWmsInventoryFromWorkbook, WmsInventoryValidationError } from "@/lib/wms-inventory";

export const runtime = "nodejs";
export const maxDuration = 120;

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session.userId) return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  if (!session.isActive) return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });

  try {
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json({ ok: false, error: "Upload an .xlsx LPN report file." }, { status: 400 });
    }
    if (file.size > 40 * 1024 * 1024) {
      return NextResponse.json({ ok: false, error: "File exceeds 40 MB limit." }, { status: 400 });
    }
    const buffer = Buffer.from(await file.arrayBuffer());
    const sync = await syncWmsInventoryFromWorkbook({
      buffer,
      source: "xlsx_upload",
      filename: file.name || "lpn-report.xlsx",
      syncedByUserId: session.userId,
    });
    return NextResponse.json({ ok: true, sync });
  } catch (error) {
    if (error instanceof WmsInventoryValidationError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 400 });
    }
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to upload WMS inventory." },
      { status: 500 },
    );
  }
}
