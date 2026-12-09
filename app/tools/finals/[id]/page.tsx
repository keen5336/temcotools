import { notFound } from "next/navigation";
import NavBar from "@/components/NavBar";
import FinalsReportClient from "@/components/finals/FinalsReportClient";
import { requireAuth } from "@/lib/auth";
import { getFinalsReportDetail } from "@/lib/finals";

export default async function FinalsReportPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const session = await requireAuth();
  const { id } = await params;
  const report = await getFinalsReportDetail(id);
  if (!report) notFound();

  const canDelete = session.role === "admin" || session.role === "manager";

  return (
    <div className="min-h-screen bg-base-200">
      <NavBar session={session} />
      <main className="max-w-7xl mx-auto px-4 py-6">
        <FinalsReportClient initialReport={report} canDelete={canDelete} />
      </main>
    </div>
  );
}
