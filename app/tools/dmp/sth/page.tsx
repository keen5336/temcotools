import NavBar from "@/components/NavBar";
import { requireAuth } from "@/lib/auth";
import { notFound } from "next/navigation";
import { dmpLaunch, sthOrigin } from "@/lib/dmp-relay";
import { parseLookup } from "@/lib/dmp-core";
import { nextDispatchDate } from "@/lib/staging-review";
import SthSyncPanel from "@/components/dmp/SthSyncPanel";

export default async function SthPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireAuth();
  if (process.env.TEMCO_DEV_MODE === "live") notFound();
  const query = await searchParams;
  const launch = dmpLaunch(query, sthOrigin);
  if (!launch && ["origin", "action", "nonce", "connectionId"].some((k) => k in query))
    return <main className="p-6">Invalid sync link. Reopen Actions from the Ship to Home tab.</main>;
  return (
    <div className="min-h-screen bg-base-200">
      {!launch && <NavBar session={session} />}
      <main className="max-w-6xl mx-auto px-4 py-7">
        <SthSyncPanel launch={launch} tomorrow={parseLookup("date", query.dispatch)?.query ?? nextDispatchDate()} />
      </main>
    </div>
  );
}
