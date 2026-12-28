import { access } from "@/lib/ai/service";
import { checkingDeliveries } from "@/lib/property-checks";
import AuditResults from "@/components/inventory/AuditResults";
import NavBar from "@/components/NavBar";
import { requireAuth } from "@/lib/auth";
import { prisma } from "@/lib/db/warehouse";
import { reconciliationProgress, reviewReport, reviewManager } from "@/lib/property-reviews";
import { RelayError } from "@/lib/api-relay/model";
import { notFound } from "next/navigation";

async function Counts({ page }: { page: number }) {
  const size = 6;
  const { rows, older } = await prisma.$transaction(
    async (tx) => {
      const runs = await tx.propertyAudit.findMany({
        where: { mode: "walk", finishedAt: { not: null } },
        select: { id: true, finishedAt: true, _count: { select: { observations: true } } },
        orderBy: [{ finishedAt: "desc" }, { id: "desc" }],
        take: size + 1,
        skip: page * size,
      });
      const rows = [];
      for (const a of runs.slice(0, size)) rows.push({ ...a, ...(await reconciliationProgress(tx, a.id)) });
      return { rows, older: runs.length > size };
    },
    { isolationLevel: "RepeatableRead", timeout: 30000 },
  );
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <h1 className="text-3xl font-bold">Reconciliation</h1>
      <p>
        Choose a finished count. Verify missing items and mismatches. Each answer counts toward daily
        progress, including “No action today”.
      </p>
      <div className="flex gap-4">
        <a className="link" href="/tools/inventory-audit">
          Inventory Audit
        </a>
        <a className="link" href="/tools/worklist">
          Worklist
        </a>
      </div>
      {!rows.length && <p>No completed counts here yet.</p>}
      {rows.map((a) => (
        <a
          key={a.id}
          href={"/tools/reconciliation?id=" + a.id}
          className="block bg-base-100 border border-base-300 hover:border-primary rounded-xl p-4 space-y-2"
        >
          <div className="flex flex-wrap justify-between gap-2">
            <b>
              {a.finishedAt!.toLocaleString("en-US", {
                timeZone: "America/Chicago",
                dateStyle: "medium",
                timeStyle: "short",
              })}
            </b>
            <span className={"badge " + (a.complete ? "badge-success" : "badge-warning")}>
              {a.complete ? "Complete" : a.remaining ? a.remaining + " to review" : "Snapshot unavailable"}
            </span>
          </div>
          <div>
            {a._count.observations} scans · {a.answered} of {a.total} discrepancies answered
          </div>
          <progress
            className="progress progress-success"
            value={a.complete ? 1 : a.answered}
            max={a.complete ? 1 : a.total || 1}
          />
        </a>
      ))}
      <div className="flex gap-4">
        {page > 0 && (
          <a className="btn" href={"?page=" + (page - 1)}>
            Newer
          </a>
        )}
        {older && (
          <a className="btn" href={"?page=" + (page + 1)}>
            Older
          </a>
        )}
      </div>
    </div>
  );
}
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ id?: string; page?: string }>;
}) {
  const session = await requireAuth();
  const { id, page } = await searchParams;
  const disabled = process.env.TEMCO_DEV_MODE === "live";
  const data =
    !disabled && id
      ? await reviewReport(id, "reconciliation").catch((e) => {
          if (e instanceof RelayError && e.status === 404) notFound();
          throw e;
        })
      : null;
  const ai = data?.current && reviewManager(session.role) ? await access(session.role) : null;
  return (
    <div className="min-h-screen bg-base-200">
      <div className="print:hidden">
        <NavBar session={session} />
      </div>
      <main className="max-w-7xl mx-auto px-4 py-6">
        {disabled ? (
          <p>Use production or the dev copy for Reconciliation.</p>
        ) : data ? (
          data.open ? (
            <a className="link" href={"/tools/inventory-audit?id=" + id}>
              Finish the count before reconciliation
            </a>
          ) : (
            <AuditResults aiRevision={ai?.enabled ? ai.revision : undefined} checking={checkingDeliveries(data.id)} initial={data} manager={reviewManager(session.role)} reconcile />
          )
        ) : (
          <Counts page={page && /^\d{1,5}$/.test(page) ? Number(page) : 0} />
        )}
      </main>
    </div>
  );
}
