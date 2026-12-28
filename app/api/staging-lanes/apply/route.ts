import { NextRequest, NextResponse } from "next/server";
import { parseLayout } from "@/lib/staging-editor";
import { parseStagingEdits } from "@/lib/staging-lanes-core";
import { getSession } from "@/lib/auth";
import { RelayError } from "@/lib/api-relay/model";
import { ManifestValidationError } from "@/lib/manifests-core";
import { applyStagingPlanToWms, StagingLaneValidationError } from "@/lib/staging-lanes";

export const runtime = "nodejs";
export const maxDuration = 600;

// The workflow opts in to progress. Other callers (including MCP) keep the JSON receipt.
function progressResponse(options: Parameters<typeof applyStagingPlanToWms>[0], requestSignal: AbortSignal) {
  const cancelled = new AbortController();
  const signal = AbortSignal.any([requestSignal, cancelled.signal]);
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: object) => {
        if (!signal.aborted) controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
      };
      try {
        const result = await applyStagingPlanToWms({ ...options, signal, onProgress: progress => send({ progress }) });
        send({ ok: true, ...result });
      } catch (error) {
        send({ ok: false, error: error instanceof Error ? error.message : "Unable to apply the staging plan." });
      } finally {
        if (!cancelled.signal.aborted) controller.close();
      }
    },
    cancel() { cancelled.abort(); },
  });
  return new Response(stream, { headers: {
    "Content-Type": "application/x-ndjson", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no",
  } });
}

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session.userId) return NextResponse.json({ ok: false, error: "Authentication is required." }, { status: 401 });
  if (!session.isActive) return NextResponse.json({ ok: false, error: "User account is inactive." }, { status: 403 });
  if (!session.apiRelaySessionId) {
    return NextResponse.json({ ok: false, error: "Sign in with your updated account before using WMS relay." }, { status: 401 });
  }

  try {
    const body = (await req.json()) as Record<string, unknown>;
    if (!body || typeof body.dispatchDate !== "string") {
      return NextResponse.json({ ok: false, error: "dispatchDate (YYYY-MM-DD) is required." }, { status: 400 });
    }
    if (typeof body.reviewId !== "string" || !body.reviewId) {
      return NextResponse.json({ ok: false, error: "Preview the staging plan before approving." }, { status: 400 });
    }
    const options = {
      owner: { userId: session.userId, sessionId: session.apiRelaySessionId },
      dispatchDate: body.dispatchDate,
      layout: parseLayout(body.layout),
      edits: parseStagingEdits(body.edits),
      reviewId: body.reviewId,
      connectionId: typeof body.connectionId === "string" ? body.connectionId : undefined,
    };
    if (req.headers.get("accept") === "application/x-ndjson") return progressResponse(options, req.signal);
    const result = await applyStagingPlanToWms(options);
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    const status =
      error instanceof RelayError
        ? error.status
        : error instanceof ManifestValidationError || error instanceof StagingLaneValidationError || error instanceof SyntaxError
          ? 400
          : 500;
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to apply staging lanes to WMS." },
      { status },
    );
  }
}
