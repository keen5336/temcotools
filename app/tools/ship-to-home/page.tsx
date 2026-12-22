import NavBar from "@/components/NavBar";
import { requireAuth } from "@/lib/auth";
import { shipBoard } from "@/lib/ship-to-home";
import { reviewManager } from "@/lib/property-reviews";
import ShipToHome from "@/components/inventory/ShipToHome";

export default async function Page() {
  const session = await requireAuth();
  return (
    <div className="min-h-screen bg-base-200">
      <NavBar session={session} />
      <main className="mx-auto max-w-7xl px-3 sm:px-6 py-6">
        {process.env.TEMCO_DEV_MODE === "live" ? (
          <p>Use production or the dev copy for Ship To Home.</p>
        ) : (
          <ShipToHome initial={await shipBoard()} manager={reviewManager(session.role)} />
        )}
      </main>
    </div>
  );
}
