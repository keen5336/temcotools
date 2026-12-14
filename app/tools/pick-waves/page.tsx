import NavBar from "@/components/NavBar";
import PickWavesClient from "@/components/pick-waves/PickWavesClient";
import { requireAuth } from "@/lib/auth";
import { listPickWaves } from "@/lib/pick-waves";
import { listPickWaveLocations } from "@/lib/pick-wave-locations";

export default async function PickWavesPage({ searchParams }: { searchParams: Promise<{ choose?: string }> }) {
  const session = await requireAuth();
  const [waves, locations] = await Promise.all([
    listPickWaves(),
    listPickWaveLocations(),
  ]);
  return (
    <div className="min-h-screen bg-base-200">
      <NavBar session={session} />
      <main className="max-w-[1500px] mx-auto px-4 py-8">
        <PickWavesClient
          chooseWave={(await searchParams).choose === "1"}
          initialLocations={locations}
          initialWaves={waves.map((wave) => ({
            id: wave.id,
            name: wave.name,
            sourceFilename: wave.sourceFilename,
            createdAt: wave.createdAt.toISOString(),
            updatedAt: wave.updatedAt.toISOString(),
            archivedAt: wave.archivedAt?.toISOString() ?? null,
            createdBy: wave.createdByUser?.displayName ?? null,
            itemCount: wave._count.items,
            scannedCount: wave.items.length,
            routeCount: wave._count.routeMappings,
            scanCount: wave._count.scans,
          }))}
        />
      </main>
    </div>
  );
}
