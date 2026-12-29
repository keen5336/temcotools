import AuditResults from "@/components/inventory/AuditResults";
import { reviewReport, reviewManager } from "@/lib/property-reviews";
import NavBar from "@/components/NavBar";
import { requireAuth } from "@/lib/auth";
import { auditHome, auditDetail } from "@/lib/property-audit";
import { warehouseCalendarDay } from "@/lib/pick-waves-manifest-core";
import { nextDispatchDate } from "@/lib/staging-review";
import { notFound } from "next/navigation";
import { RelayError } from "@/lib/api-relay/model";
import { AuditHome, AuditWalk } from "@/components/inventory/PropertyAudit";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ id?: string; results?: string; finish?: string; overview?: string }>;
}) {
  const session = await requireAuth();
  const { id, results, finish, overview } = await searchParams;
  const disabled = process.env.TEMCO_DEV_MODE === "live";
  if (!disabled && id && results === "1") {
    const report = await reviewReport(id).catch((e) => {
      if (e instanceof RelayError && e.status === 404) notFound();
      throw e;
    });
    return (
      <div className="min-h-screen bg-base-200">
        <div className="print:hidden">
          <NavBar session={session} />
        </div>
        <main className="max-w-7xl mx-auto px-4 py-6">
          <AuditResults initial={report} manager={reviewManager(session.role)} />
        </main>
      </div>
    );
  }
  const data = disabled
    ? null
    : id
      ? await auditDetail(id).catch((e) => {
          if (e instanceof RelayError && e.status === 404) notFound();
          throw e;
        })
      : await auditHome();
  return (
    <div className="min-h-screen bg-base-200">
      <NavBar session={session} />
      <main className="max-w-7xl mx-auto px-4 py-6">
        {!data ? (
          <p>Use production or the dev copy for Inventory Audit.</p>
        ) : "runs" in data ? (
          <AuditHome
            overview={overview === "1"}
            manager={reviewManager(session.role)}
            initial={JSON.parse(JSON.stringify(data))}
            tomorrow={nextDispatchDate()}
          />
        ) : (
          <AuditWalk
            today={warehouseCalendarDay()}
            previewOnly={process.env.TEMCO_DEV_MODE === "copy"}
            finish={finish === "1"}
            initial={JSON.parse(JSON.stringify(data))}
            operator={session.displayName ?? "You"}
          />
        )}
      </main>
    </div>
  );
}
