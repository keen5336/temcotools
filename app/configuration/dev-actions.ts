"use server";

import { connect } from "node:net";
import { requireAdmin } from "@/lib/auth";
import { z } from "zod";

const status = z.object({
  mode: z.enum(["copy", "live"]),
  revision: z.string(),
  synced: z.string().nullable(),
  build: z.string(),
  busy: z.boolean(),
  message: z.string(),
});

export async function devControl(request?: { action: string; revision: string; confirmation: string }) {
  if (!["copy", "live"].includes(process.env.TEMCO_DEV_MODE ?? "")) throw new Error("Unavailable");
  const session = await requireAdmin();
  const command = request ? z.object({
    action: z.enum(["sync", "live", "copy", "restart"]),
    revision: z.string().uuid(),
    confirmation: z.string().max(40),
  }).strict().parse(request) : { action: "status" };
  const payload = JSON.stringify({ ...command, session: session.sessionId, actor: session.userId });
  const reply = await new Promise<string>((resolve, reject) => {
    const socket = connect("/run/temco-dev/manager.sock");
    let data = "";
    socket.setTimeout(8000, () => socket.destroy(new Error("Manager timed out")));
    socket.on("error", reject);
    socket.on("connect", () => socket.write(payload + "\n"));
    socket.on("data", chunk => { data += chunk; });
    socket.on("end", () => resolve(data));
  });
  const response = JSON.parse(reply);
  if (typeof response.error === "string") return { error: response.error };
  return { status: status.parse(response) };
}
