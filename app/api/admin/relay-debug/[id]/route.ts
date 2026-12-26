import type { NextRequest } from "next/server";
import { currentRelayAdmin } from "@/lib/api-relay/definitions";
import { relayFailure, relayReply, relayUser } from "@/lib/api-relay/http";
import { getRecording } from "@/lib/api-relay/debug";
import { prisma } from "@/lib/db";

type Context = { params: Promise<{ id: string }> };
export async function GET(request: NextRequest, context: Context) {
  try {
    const { user } = await relayUser(request, false);
    await currentRelayAdmin(user.id);
    return relayReply(await getRecording(user.id, (await context.params).id));
  } catch (error) { return relayFailure(error); }
}

export async function DELETE(request: NextRequest, context: Context) {
  try {
    const { user } = await relayUser(request);
    await currentRelayAdmin(user.id);
    await prisma.relayRecording.deleteMany({ where: { id: (await context.params).id, ownerId: user.id } });
    return relayReply({ ok: true });
  } catch (error) { return relayFailure(error); }
}
