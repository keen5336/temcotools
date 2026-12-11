import { requireAuth } from "@/lib/auth";
import NavBar from "@/components/NavBar";
import { getLpnPutAwayFromInventory } from "@/lib/wms-inventory";
import LpnPutAwayClient from "./LpnPutAwayClient";

export default async function LpnPutAwayPage() {
  const session = await requireAuth();
  const initialInventory = await getLpnPutAwayFromInventory();

  return (
    <div className="min-h-screen bg-base-200">
      <NavBar session={session} />
      <main className="max-w-screen-xl mx-auto px-4 py-8">
        <h1 className="text-2xl font-semibold text-base-content mb-1">
          LPN Put Away
        </h1>
        <p className="text-base-content/70 mb-6">
          Pull Placing LPNs by received date directly from Inventory Manager (with live WMS sync) or upload an LPN report spreadsheet.
        </p>
        <LpnPutAwayClient initialInventory={initialInventory} />
      </main>
    </div>
  );
}
