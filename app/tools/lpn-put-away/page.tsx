import { requireAuth } from "@/lib/auth";
import NavBar from "@/components/NavBar";
import { getLpnPutAwayFromInventory } from "@/lib/wms-inventory";
import LpnPutAwayClient from "./LpnPutAwayClient";

export default async function LpnPutAwayPage() {
  const session = await requireAuth();
  const initialInventory = await getLpnPutAwayFromInventory();

  return (
    <div className="min-h-screen bg-base-200">
      <div className="print:hidden">
        <NavBar session={session} />
      </div>
      <main className="max-w-screen-xl mx-auto px-4 py-8 print:p-0">
        <h1 className="print:hidden text-2xl font-semibold text-base-content mb-1">LPN Put Away</h1>
        <p className="print:hidden text-base-content/70 mb-6">
          Generate barcodes for received items that need to be put away. The next dispatch manifest determines
          which LPNs are planned for staging.
        </p>
        <LpnPutAwayClient initialInventory={initialInventory} />
      </main>
    </div>
  );
}
