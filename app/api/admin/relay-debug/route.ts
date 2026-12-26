import type { NextRequest } from "next/server";
import { currentRelayAdmin } from "@/lib/api-relay/definitions";
import { relayFailure, relayReply, relayUser } from "@/lib/api-relay/http";
import { listRecordings } from "@/lib/api-relay/debug";

export async function GET(request: NextRequest) {
  try {
    const { user } = await relayUser(request, false);
    await currentRelayAdmin(user.id);
    return relayReply({ recordings: await listRecordings(user.id) });
  } catch (error) { return relayFailure(error); }
}
