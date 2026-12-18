import { getSession } from "@/lib/auth";
import { debugCapture, debugEnabled, DebugError } from "@/lib/ocr-debug";

export const runtime = "nodejs";

function reply(body: object, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(req: Request) {
  if (!debugEnabled()) return reply({}, 404);
  if (req.headers.get("origin") !== process.env.API_RELAY_PUBLIC_ORIGIN) return reply({}, 403);
  const session = await getSession();
  if (!session.userId || !session.isActive || session.upgradeRequired) return reply({}, 401);
  try {
    return reply(await debugCapture(req, session.userId));
  } catch (e) {
    return e instanceof DebugError ? reply({ error: e.message }, e.status) :
      reply({ error: "Could not save debug capture." }, 503);
  }
}

export const DELETE = POST;
