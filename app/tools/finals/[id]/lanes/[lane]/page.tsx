import { withScanAliases } from "@/lib/scan-targets";
import { notFound } from "next/navigation";
import NavBar from "@/components/NavBar";
import FinalsLaneClient from "@/components/finals/FinalsLaneClient";
import { requireAuth } from "@/lib/auth";
import { getFinalsReportDetail } from "@/lib/finals";

export default async function FinalsLanePage({
  params,
}: {
  params: Promise<{ id: string; lane: string }>;
}) {
  const session = await requireAuth();
  const { id, lane: rawLane } = await params;
  const lane = decodeURIComponent(rawLane);
  const report = await getFinalsReportDetail(id);
  if (!report) notFound();

  const targets = await withScanAliases(report.items.filter(i => !i.manifestCheck && i.removedInAmendment === null).map(item => ({
    id: item.id, kind: "LPN", value: item.lpn, order: item.customerOrderNumber, tracking: item.trackingNumber,
    sku: item.sku, location: item.lane, detail: item.description,
  })), report.manifestSnapshotId);

  const matchedLane =
    report.summary.lanes.find((l) => l.lane.toUpperCase() === lane.toUpperCase())?.lane ?? lane;

  return (
    <div className="min-h-screen bg-base-200">
      <NavBar session={session} />
      <main className="max-w-6xl mx-auto px-4 py-6">
        <FinalsLaneClient targets={targets} initialReport={report} lane={matchedLane} />
      </main>
    </div>
  );
}
