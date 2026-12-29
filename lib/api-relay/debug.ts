import { prisma } from "@/lib/db";
import type { Prisma } from "@prisma/client";
import { debugEvent } from "@/scripts/api-relay/debug-policy.mjs";
import { RelayError, type RelayDefinition } from "./model";

const cutoff = () => new Date(Date.now() - 30 * 86400000);
const summary = { id: true, relayId: true, revision: true, origin: true, title: true, count: true, createdAt: true };
export async function listRecordings(ownerId: string) {
  const since = cutoff();
  await prisma.relayRecording.deleteMany({ where: { createdAt: { lt: since } } });
  return prisma.relayRecording.findMany({ where: { ownerId, createdAt: { gte: since } },
    select: summary, orderBy: { createdAt: "desc" }, take: 100 });
}

export async function getRecording(ownerId: string, id: string) {
  const row = await prisma.relayRecording.findFirst({ where: { ownerId, id, createdAt: { gte: cutoff() } },
    select: { ...summary, events: true } });
  if (!row) throw new RelayError("Recording not found or expired.", 404);
  return row;
}

export async function saveRecording(ownerId: string, origin: string, definition: RelayDefinition, input: unknown) {
  const data = input as { id?: string; title?: string; events?: unknown[] };
  if (typeof data?.id !== "string" || !/^[0-9a-f-]{36}$/.test(data.id) ||
      typeof data.title !== "string" || !data.title.trim() || data.title.length > 72 ||
      /[\x00-\x1f@]|\d{7}|https?:|bearer |token=|password=/i.test(data.title) ||
      !Array.isArray(data.events) || !data.events.length || data.events.length > 100)
    throw new RelayError("Check the recording title and size.");
  const configured = Object.values(definition.operations).map(op => op.path.split("?")[0]);
  const events = data.events.map(e => debugEvent(e, definition.id, configured));
  if (events.some(e => !e || e.path === definition.identityPath.split("?")[0]) ||
      Buffer.byteLength(JSON.stringify(events)) > 180000) throw new RelayError("Invalid debug events.");
  // The broker assigns the ID at Start. A second save cannot overwrite an earlier review.
  await prisma.relayRecording.create({ data: { id: data.id, title: definition.id === "paycom" ? "Attendance and absences" : data.title.trim(), ownerId,
    origin, relayId: definition.id, revision: definition.revision,
    count: events.length, events: events as Prisma.InputJsonArray } });
}
