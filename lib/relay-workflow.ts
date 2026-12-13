import { listRelayDefinitions } from "@/lib/api-relay/definitions";
import { normalizeManifestDate } from "@/lib/manifests-core";
import { warehouseCalendarDay } from "@/lib/pick-waves-manifest-core";
import { nextDispatchDate } from "@/lib/staging-review";

export async function workflowContext(query: Record<string, string | string[] | undefined>, signedIn: boolean) {
  const now = new Date();
  const today = warehouseCalendarDay(now);
  const tomorrow = nextDispatchDate(now);
  let date = "";
  if (typeof query.date === "string" && query.date.trim()) {
    try { date = normalizeManifestDate(query.date); } catch { /* Use the workflow default. */ }
  }
  const origin = typeof query.origin === "string" ? query.origin : "";
  const site = origin && signedIn
    ? (await listRelayDefinitions()).find(row => row.id === "wms" && row.enabled && row.origins.includes(origin))
    : null;
  const relay = {
    openerOrigin: site ? origin : "",
    nonce: typeof query.nonce === "string" ? query.nonce : "",
    connectionId: typeof query.connectionId === "string" ? query.connectionId : "",
  };
  return { today, tomorrow, date, relay, signedIn };
}
