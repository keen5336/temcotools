import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { finalsItemsToCsv } from "@/lib/finals-core";
import { getFinalsReportDetail } from "@/lib/finals";

export const runtime = "nodejs";

export async function GET(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session.userId) return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  if (!session.isActive) return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });

  const { id } = await context.params;
  const report = await getFinalsReportDetail(id);
  if (!report) return NextResponse.json({ ok: false, error: "Finals report not found." }, { status: 404 });

  const csv = finalsItemsToCsv(report.items);
  const safeName = `${report.dispatchDate}-${report.title}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);

  return new NextResponse(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${safeName || "finals-report"}.csv"`,
    },
  });
}
