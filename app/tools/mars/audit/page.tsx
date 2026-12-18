import { marsScanTargets } from "@/lib/scan-targets";
import { DesktopOnly } from "@/components/ExperienceProvider";
import NavBar from "@/components/NavBar";
import MarsAuditClient from "@/components/mars/MarsAuditClient";
import MarsNav from "@/components/mars/MarsNav";
import { requireAuth } from "@/lib/auth";
import { listSubmittedMarsAuditSessions } from "@/lib/mars/audit";

export default async function MarsAuditPage() {
  const session = await requireAuth();
  const auditHistory = await listSubmittedMarsAuditSessions(20);

  return (
    <div className="min-h-screen bg-base-200">
      <NavBar session={session} />
      <main className="max-w-6xl mx-auto px-4 py-8">
        <h1 className="text-2xl font-semibold text-base-content mb-1">MARS Audit</h1>
        <DesktopOnly><p className="text-base-content/70 mb-6">
          Review submitted audits and generate discrepancy reports.
        </p>
        <MarsNav /></DesktopOnly>
        <MarsAuditClient targets={await marsScanTargets()} initialHistory={auditHistory} />
      </main>
    </div>
  );
}
