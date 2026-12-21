import NavBar from "@/components/NavBar";
import Parts from "@/components/parts/Parts";
import { requireAuth } from "@/lib/auth";
import { prisma } from "@/lib/db/warehouse";
import { getParts, PartsError } from "@/lib/parts";

export default async function PartsPage({ searchParams }: { searchParams: Promise<{ id?: string }> }) {
  const session = await requireAuth();
  const { id } = await searchParams;
  const reports = await prisma.finalsReport.findMany({
    where: { archivedAt: null }, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, title: true, dispatchDate: true, manifestRevision: true },
  });
  const selected = id || reports[0]?.id;
  const board = selected ? await getParts(selected).catch(e => {
    if (e instanceof PartsError) return null;
    throw e;
  }) : null;
  return <>
    <div className="print:hidden"><NavBar session={session} /></div>
    <Parts key={selected} initial={board} reports={reports} />
  </>;
}
