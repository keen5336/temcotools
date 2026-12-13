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
        <FinalsListClient initialWorkspace={{ reports: workspace.reports }} />
      </main>
    </div>
  );
}
