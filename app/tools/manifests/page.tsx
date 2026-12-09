import NavBar from "@/components/NavBar";
import ManifestManagerClient from "@/components/manifests/ManifestManagerClient";
import { requireAuth } from "@/lib/auth";
import {
  diffSavedSnapshots,
  getManifestSnapshot,
  listManifestDates,
  listSnapshotsForDate,
  normalizeManifestDate,
} from "@/lib/manifests";

export default async function ManifestsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireAuth();
  const query = await searchParams;
  const dates = await listManifestDates();

  let selectedDate = dates[0]?.manifestDate ?? "";
  if (typeof query.date === "string" && query.date.trim()) {
    try {
      selectedDate = normalizeManifestDate(query.date);
    } catch {
      // Ignore malformed query param and fall back to latest saved date.
    }
  }

  const snapshots = selectedDate ? await listSnapshotsForDate(selectedDate) : [];
  const latest = snapshots.length > 0 ? await getManifestSnapshot(snapshots[0].id) : null;
  const latestDiff = snapshots.length >= 2 ? await diffSavedSnapshots(snapshots[1].id, snapshots[0].id) : null;

  return (
    <div className="min-h-screen bg-base-200">
      <NavBar session={session} />
      <main className="max-w-[1500px] mx-auto px-4 py-8">
        <h1 className="text-2xl font-semibold mb-1">Manifest Manager</h1>
        <p className="text-base-content/70 mb-6">
          Track Route Planner manifests by day, inspect revision history, and diff added, removed, or moved items.
        </p>
        <ManifestManagerClient
          canDelete={session.role === "admin" || session.role === "manager"}
          initialDates={dates}
          initialSelectedDate={selectedDate}
          initialSnapshots={snapshots}
          initialSnapshot={latest}
          initialDiff={latestDiff}
        />
      </main>
    </div>
  );
}
