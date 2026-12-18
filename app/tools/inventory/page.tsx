import { DesktopOnly } from "@/components/ExperienceProvider";
import NavBar from "@/components/NavBar";
import WmsInventoryClient from "@/components/inventory/WmsInventoryClient";
import { requireAuth } from "@/lib/auth";
import { queryWmsInventory } from "@/lib/wms-inventory";

export default async function InventoryManagerPage() {
  const session = await requireAuth();
  const initialBoard = await queryWmsInventory({ hideDelivered: true, page: 1, pageSize: 100 });

  return (
    <div className="min-h-screen bg-base-200">
      <NavBar session={session} />
      <main className="max-w-[1500px] mx-auto px-4 py-8">
        <DesktopOnly><h1 className="text-2xl font-semibold mb-1">Inventory Manager</h1>
        <p className="text-base-content/70 mb-6">
          WMS inventory and incoming shipments, matched by LPN. <a className="link link-primary" href="/tools/inventory-audit">View physical inventory</a>
          {process.env.TEMCO_DEV_MODE === "copy" && <a href="/configuration#relays" className="link ml-2">Connect Temco Dev</a>}
        </p></DesktopOnly>
        <WmsInventoryClient initialBoard={initialBoard} />
      </main>
    </div>
  );
}
