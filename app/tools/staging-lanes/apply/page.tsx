import { getSession } from "@/lib/auth";
import { normalizeManifestDate } from "@/lib/manifests-core";
import { warehouseCalendarDay } from "@/lib/pick-waves-manifest-core";
import StagingLanesApplyClient from "@/components/staging-lanes/StagingLanesApplyClient";

export default async function StagingLanesApplyPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getSession();
  const query = await searchParams;
  let dispatchDate = warehouseCalendarDay(new Date());
  if (typeof query.date === "string" && query.date.trim()) {
    try {
      dispatchDate = normalizeManifestDate(query.date);
    } catch {
      // Keep default today date
    }
  }
  const nonce = typeof query.nonce === "string" ? query.nonce : "";
  const origin = typeof query.origin === "string" ? query.origin : "";

  return (
    <StagingLanesApplyClient
      initialDate={dispatchDate}
      nonce={nonce}
      openerOrigin={origin}
      displayName={session.userId && session.isActive ? session.displayName : null}
    />
  );
}
