import { getSession } from "@/lib/auth";
import { ArchiveError, saveArchive } from "@/lib/route-archive";
import { ZodError } from "zod";

export async function POST(req: Request) {
  const session = await getSession();
  if (!session.userId || !session.isActive || !["manager", "admin"].includes(session.role ?? "")) {
    return Response.json({ error: "Sign in as a manager or administrator." }, { status: 403 });
  }
  if (!req.headers.get("content-type")?.startsWith("application/json")) return new Response(null, { status: 415 });
  try {
    return Response.json({ ok: true, ...await saveArchive(await req.json(), session.userId) });
  } catch (e) {
    const error = e instanceof ArchiveError ? e.message : e instanceof ZodError ?
      "Invalid Archive data at " + e.issues[0].path.join(".") + "." : "Could not save this batch. Check Route History and retry.";
    return Response.json({ error }, { status: e instanceof ArchiveError || e instanceof ZodError ? 400 : 500 });
  }
}
