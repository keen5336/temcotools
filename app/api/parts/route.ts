import { getSession } from "@/lib/auth";
import { getParts, partsInput, PartsError, recordPart } from "@/lib/parts";

const reply = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { "Cache-Control": "no-store" } });

async function handle(req: Request) {
  const session = await getSession();
  if (!session.userId || !session.isActive) return reply({ error: "Sign in to use Parts." }, session.userId ? 403 : 401);
  try {
    if (req.method === "GET") {
      const id = new URL(req.url).searchParams.get("id");
      if (!id) return reply({ error: "Choose a Final." }, 400);
      return reply(await getParts(id));
    }
    const parsed = partsInput.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return reply({ error: "Check the quantity and explanation." }, 400);
    return reply(await recordPart(parsed.data, session.userId));
  } catch (error) {
    if (error instanceof PartsError) return reply({ error: error.message }, error.status);
    return reply({ error: "Could not verify bin contents. Refresh before continuing." }, 500);
  }
}
export { handle as GET, handle as POST };
