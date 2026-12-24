import { getSession } from "@/lib/auth";
import { authFailure, authReply } from "@/lib/auth/context";
import { AuthError } from "@/lib/auth/policy";
import { dailyCycle } from "@/lib/daily-cycle";
import { warehouseProgress } from "@/lib/daily-stages";
import { homeProgress } from "@/lib/job-role";
import { warehouseCalendarDay } from "@/lib/pick-waves-manifest-core";

// The shared snapshot contains only today's totals and tool links. Check the
// current account before using it, even when several handhelds refresh together.
let snapshot: { day: string; expires: number; result: Promise<ReturnType<typeof warehouseProgress>> } | undefined;
export async function GET() {
  try {
    const session = await getSession();
    if (!session.userId || !session.isActive) throw new AuthError("Sign in required.", 401);
    if (!homeProgress(session)) throw new AuthError("Warehouse access required.", 403);
    const day = warehouseCalendarDay();
    if (!snapshot || snapshot.day !== day || snapshot.expires <= Date.now()) {
      const result = dailyCycle().then(warehouseProgress);
      snapshot = { day, expires: Date.now() + 10000, result };
      result.catch(() => { if (snapshot?.result === result) snapshot = undefined; });
    }
    return authReply(await snapshot.result);
  } catch (error) {
    return authFailure(error);
  }
}
