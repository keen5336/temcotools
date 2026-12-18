import type { NextRequest } from "next/server";
import { getSession } from "@/lib/auth";
import { relayAppOrigin } from "@/lib/api-relay/http";
import { grayFrame, jpegBody, OcrError, recognizeFrame, withOcrSlot } from "@/lib/server-ocr";

export const runtime = "nodejs";
export const maxDuration = 15;

function reply(body: { text: string } | { error: string }, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(req: NextRequest) {
  if (req.headers.get("origin") !== relayAppOrigin(req)) return reply({ error: "Same-origin request required." }, 403);
  const session = await getSession();
  const userId = session.userId;
  if (!userId || !session.isActive || session.upgradeRequired)
    return reply({ error: "Sign in again to use Remote OCR." }, 401);
  try {
    const bytes = await jpegBody(req);
    const focus = new URL(req.url).searchParams.get("focus");
    const text = await withOcrSlot(userId, async () => {
      req.signal.throwIfAborted();
      return recognizeFrame(await grayFrame(bytes, focus === "line" || focus === "serial"), req.signal);
    });
    return reply({ text });
  } catch (error) {
    if (error instanceof OcrError) return reply({ error: error.message }, error.status);
    return reply({ error: "Remote OCR failed. Retry or switch to Local." }, 503);
  }
}
