import { getSession } from "@/lib/auth";
import { authReply } from "@/lib/auth/context";
import { dailyCycle } from "@/lib/daily-cycle";

export async function GET() {
  const session = await getSession();
  const denied = (status: number) =>
    Response.json(
      { error: "Administrator access required." },
      { status, headers: { "Cache-Control": "no-store" } },
    );
  if (!session.userId || !session.isActive) return denied(401);
  if (session.role !== "admin" || process.env.TEMCO_DEV_MODE === "live") return denied(403);
  return authReply(await dailyCycle());
}
