import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db/warehouse";
import { normalizeManifestDate, ManifestValidationError } from "@/lib/manifests-core";
import { stagingReadiness } from "@/lib/staging-review";

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session.userId || !session.isActive) {
    return NextResponse.json({ ok: false, error: "Sign into Temco and reload." }, { status: 401 });
  }
  try {
    const manifestDate = normalizeManifestDate(req.nextUrl.searchParams.get("date") || "");
    const latest = await prisma.routeManifestSnapshot.findFirst({
      where: { manifestDate }, orderBy: { revision: "desc" },
      select: { manifestDate: true, revision: true, createdAt: true, lastLoadedAt: true, routeCount: true },
    });
    return NextResponse.json({ ok: true, manifest: stagingReadiness(latest) }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (err instanceof ManifestValidationError) return NextResponse.json({ ok: false, error: err.message }, { status: 400 });
    throw err;
  }
}
