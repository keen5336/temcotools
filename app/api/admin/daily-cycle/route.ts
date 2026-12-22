import { getSession } from "@/lib/auth";
import { authFailure, authReply, readAuthBody, sameOrigin } from "@/lib/auth/context";
import { AuthError } from "@/lib/auth/policy";
import { dailyCycle } from "@/lib/daily-cycle";
import { closeRequest, finishDay, reopenDay, reopenRequest } from "@/lib/daily-close";

async function admin() {
  const session = await getSession();
  if (!session.userId || !session.isActive) throw new AuthError("Administrator access required.", 401);
  if (session.role !== "admin" || process.env.TEMCO_DEV_MODE === "live")
    throw new AuthError("Administrator access required.", 403);
  return session.userId;
}

export async function GET() {
  try {
    await admin();
    return authReply(await dailyCycle());
  } catch (error) {
    return authFailure(error);
  }
}

export async function POST(request: Request) {
  try {
    const actor = await admin();
    sameOrigin(request);
    const input = await readAuthBody(request);
    if (input.reopen === true) {
      const reopen = reopenRequest.safeParse(input);
      if (!reopen.success) throw new AuthError("Check the day to reopen.");
      return authReply(await reopenDay(reopen.data, actor));
    }
    const body = closeRequest.safeParse(input);
    if (!body.success) throw new AuthError("Check the day and the closing note.");
    return authReply(await finishDay(body.data, actor));
  } catch (error) {
    return authFailure(error);
  }
}
