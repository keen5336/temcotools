import { z } from "zod";
import { getSession } from "@/lib/auth";
import { lookupInventoryLabel } from "@/lib/inventory-scan";

const request = z.object({ values: z.array(z.string().trim().min(1).max(500)).min(1).max(40) });

export async function POST(req: Request) {
  const session = await getSession();
  if (!session.userId || !session.isActive || session.upgradeRequired)
    return Response.json({ error: "Sign in again to search inventory." }, { status: 401 });
  const parsed = request.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid label values." }, { status: 400 });
  try {
    const result = await lookupInventoryLabel(parsed.data.values);
    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return Response.json({ error: "Couldn't check inventory. Try again." }, { status: 503 });
  }
}
