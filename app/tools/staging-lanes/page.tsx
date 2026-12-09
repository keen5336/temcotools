import NavBar from "@/components/NavBar";
import StagingLanesClient from "@/components/staging-lanes/StagingLanesClient";
import { requireAuth } from "@/lib/auth";
import { getStagingLanesWorkspace } from "@/lib/staging-lanes";

export default async function StagingLanesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireAuth();
  const query = await searchParams;
  const rawDate = typeof query.date === "string" && query.date.trim() ? query.date.trim() : undefined;
  const workspace = await getStagingLanesWorkspace(rawDate);

  return (
    <div className="min-h-screen bg-base-200">
      <NavBar session={session} />
      <main className="max-w-[1500px] mx-auto px-4 py-8">
        <h1 className="text-2xl font-semibold mb-1">Staging Lanes</h1>
        <p className="text-base-content/70 mb-6">
          Configure blocked lanes, route-to-lane locks, and distance-based employee lane priority, then preview and push directly to WMS.
        </p>
        <StagingLanesClient initialWorkspace={workspace} />
      </main>
    </div>
  );
}
