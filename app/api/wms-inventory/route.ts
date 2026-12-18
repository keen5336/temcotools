import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { queryWmsInventory } from "@/lib/wms-inventory";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session.userId) return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  if (!session.isActive) return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });

  try {
    const sp = req.nextUrl.searchParams;
    const hideDeliveredRaw = sp.get("hideDelivered");
    const hideDelivered = hideDeliveredRaw === null ? true : hideDeliveredRaw !== "false" && hideDeliveredRaw !== "0";
    const page = Number(sp.get("page") || "1");
    const pageSize = Number(sp.get("pageSize") || "100");
    const board = await queryWmsInventory({
      search: sp.get("search") || sp.get("q") || "",
      status: sp.get("status") || "",
      vendor: sp.get("vendor") || "",
      hideDelivered,
      asnFilter: sp.get("asn") || "",
      pendingOnly: sp.get("pendingOnly") === "true",
      page: Number.isFinite(page) ? page : 1,
      pageSize: Number.isFinite(pageSize) ? pageSize : 100,
    });
    return NextResponse.json({ ok: true, board });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to load WMS inventory." },
      { status: 500 },
    );
  }
}
