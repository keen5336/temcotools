import { prisma } from "./db";
import { RelayError } from "./api-relay/model";
import { readEvidence, type Check, type Evidence, type Lookup, type Summary } from "./dmp-core";

const metadata = { id: true, kind: true, query: true, checkedAt: true, state: true, rowCount: true };
function summary(row: Omit<Summary,"kind"|"checkedAt"> & {kind:string; checkedAt:Date}): Summary {
  return { ...row, kind: row.kind as Summary["kind"], checkedAt: row.checkedAt.toISOString() };
}
export async function recentChecks(userId: string) {
  const checks = await prisma.dmpLookup.findMany({ where: { userId }, select: metadata, orderBy: { checkedAt:"desc" }, take: 40 });
  return checks.map(summary);
}
export async function savedCheck(userId: string, id: string): Promise<Check> {
  const row = await prisma.dmpLookup.findFirst({ where: { userId, id }, select: { ...metadata, evidence:true } });
  if (!row) throw new RelayError("Saved lookup unavailable.", 404);
  return { ...summary(row), evidence: row.evidence as Evidence };
}

export async function recordLookup(userId: string, lookup: Lookup, response: { ok?: boolean; status?: number; body?: string }): Promise<Check> {
  if (!response?.ok || !response.status || response.status < 200 || response.status >= 300 || typeof response.body !== "string") {
    throw new RelayError("DMP did not complete the lookup. Check the signed-in tab and retry.", 502);
  }
  const result = readEvidence(response.body);
  if (!result) throw new RelayError("DMP returned an error or sign-in page. Check your session and try again.", 502);
  const row = await prisma.dmpLookup.create({ data: {
    userId, ...lookup, ...result, rowCount: result.evidence.rows.length,
  }, select: metadata });
  return { ...summary(row), evidence: result.evidence };
}
