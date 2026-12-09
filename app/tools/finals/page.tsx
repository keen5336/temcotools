import NavBar from "@/components/NavBar";
import FinalsListClient from "@/components/finals/FinalsListClient";
import { requireAuth } from "@/lib/auth";
import { listFinalsWorkspace } from "@/lib/finals";

export default async function FinalsPage() {
  const session = await requireAuth();
  const workspace = await listFinalsWorkspace({ includeArchived: false });

  return (
    <div className="min-h-screen bg-base-200">
      <NavBar session={session} />
      <main className="max-w-7xl mx-auto px-4 py-8">
        <h1 className="text-2xl font-semibold mb-1">Finals</h1>
        <p className="text-base-content/70 mb-6">
          Create daily Finals from the latest Route Manifest merged with WMS Inventory LPNs, scan items lane by lane, and track completion reports.
        </p>
        <FinalsListClient initialWorkspace={workspace} />
      </main>
    </div>
  );
}
