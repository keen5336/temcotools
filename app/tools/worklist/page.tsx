import NavBar from "@/components/NavBar";
import { requireAuth } from "@/lib/auth";
import Worklist from "@/components/inventory/Worklist";
import { worklist } from "@/lib/property-work";
import { reviewManager } from "@/lib/property-reviews";
export default async function Page() {
  const session = await requireAuth();
  return (
    <div className="min-h-screen bg-base-200">
      <NavBar session={session} />
      <main className="max-w-6xl mx-auto px-4 py-6">
        {process.env.TEMCO_DEV_MODE === "live" ? (
          <p>Use production or the dev copy for Worklist.</p>
        ) : (
          <Worklist initial={await worklist()} manager={reviewManager(session.role)} />
        )}
      </main>
    </div>
  );
}
