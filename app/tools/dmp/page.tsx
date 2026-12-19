import { parseLookup } from "@/lib/dmp-core";
import { dmpLaunch } from "@/lib/dmp-relay";
import NavBar from "@/components/NavBar";
import DmpManager from "@/components/dmp/DmpManager";
import { requireAuth } from "@/lib/auth";
import { recentChecks } from "@/lib/dmp";
import { warehouseCalendarDay } from "@/lib/pick-waves-manifest-core";

export default async function DmpPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requireAuth();
  const query = await searchParams;
  const launch = dmpLaunch(query);
  if (!launch && ("action" in query || "connectionId" in query || "nonce" in query)) {
    return <main className="p-6">Invalid sync link. Reopen Actions from the connected DMP tab.</main>;
  }
  const history = launch ? [] : await recentChecks(session.userId!);
  return <div className="min-h-screen bg-base-200">
    {!launch && <NavBar session={session} />}
    <main className="max-w-[1500px] mx-auto px-4 py-7">
      <DmpManager showSth={process.env.TEMCO_DEV_MODE !== "live"} initialDispatch={parseLookup("date", query.dispatch)?.query} launch={launch} history={history} today={warehouseCalendarDay()} copy={process.env.TEMCO_DEV_MODE === "copy"} />
    </main>
  </div>;
}
