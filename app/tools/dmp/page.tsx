import NavBar from "@/components/NavBar";
import DmpManager from "@/components/dmp/DmpManager";
import { requireAuth } from "@/lib/auth";
import { recentChecks } from "@/lib/dmp";
import { warehouseCalendarDay } from "@/lib/pick-waves-manifest-core";

export default async function DmpPage() {
  const session = await requireAuth();
  const history = await recentChecks(session.userId!);
  return <div className="min-h-screen bg-base-200">
    <NavBar session={session} />
    <main className="max-w-[1500px] mx-auto px-4 py-7">
      <DmpManager history={history} today={warehouseCalendarDay()} copy={process.env.TEMCO_DEV_MODE === "copy"} />
    </main>
  </div>;
}
