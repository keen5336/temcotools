import NavBar from "@/components/NavBar";
import PickWavesClient from "@/components/pick-waves/PickWavesClient";
import { requireAuth } from "@/lib/auth";
import { listPickWaves } from "@/lib/pick-waves";
import { listPickWaveLocations } from "@/lib/pick-wave-locations";
import { getPickWaveManifestReadiness } from "@/lib/pick-waves-manifest";
import { warehouseCalendarDay } from "@/lib/pick-waves-manifest-core";

export default async function PickWavesPage() {
  const session = await requireAuth();
  const initialDispatchDate = warehouseCalendarDay(new Date());
  const [waves, locations, initialReadiness] = await Promise.all([
    listPickWaves(),
    listPickWaveLocations(),
    getPickWaveManifestReadiness(initialDispatchDate),
  ]);
  return (
    <div className="min-h-screen bg-base-200">
      <NavBar session={session} />
      <main className="max-w-[1500px] mx-auto px-4 py-8">
        <h1 className="text-2xl font-semibold mb-1">Pick Waves</h1>
        <p className="text-base-content/70 mb-6">
          Build a pick wave from today&apos;s latest Route Manifest and WMS Inventory sync, or upload a backup spreadsheet.
        </p>
        <PickWavesClient
          initialDispatchDate={initialDispatchDate}
          initialReadiness={initialReadiness}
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
