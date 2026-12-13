import { listRelayDefinitions } from "@/lib/api-relay/definitions";
import { nextDispatchDate } from "@/lib/staging-review";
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
  const now = new Date();
  const tomorrow = nextDispatchDate(now);
  let dispatchDate = tomorrow;
  if (typeof query.date === "string" && query.date.trim()) {
    try {
      dispatchDate = normalizeManifestDate(query.date);
    } catch {
      // Keep the next dispatch day
    }
  }
  const nonce = typeof query.nonce === "string" ? query.nonce : "";
  const origin = typeof query.origin === "string" ? query.origin : "";
  const site = origin && session.isActive
    ? (await listRelayDefinitions()).find(row => row.id === "wms" && row.enabled && row.origins.includes(origin))
    : null;

  return (
    <StagingLanesApplyClient
      autoCheck={query.check === "1" && Boolean(query.connectionId)}
      initialDate={dispatchDate}
      nonce={nonce}
      openerOrigin={site ? origin : ""}
      today={warehouseCalendarDay(now)}
      tomorrow={tomorrow}
      connectionId={typeof query.connectionId === "string" ? query.connectionId : ""}
      signedIn={Boolean(session.userId && session.isActive)}
    />
  );
}
