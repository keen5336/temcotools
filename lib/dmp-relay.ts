import { parseLookup } from "./dmp-core";
import type { SyncProgress } from "./dmp-deliveries";

const origin = "https://dmp.extapps.homedepot.com";
const uuid = (s: unknown): s is string =>
  typeof s === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(s);

export type DmpLaunch = {
  openerOrigin: typeof origin;
  nonce: string;
  connectionId: string;
  mode: "morning" | "date";
  dispatch: string;
};

export function dmpLaunch(query: Record<string, unknown>): DmpLaunch | null {
  const { nonce, connectionId, action } = query;
  const dispatch = parseLookup("date", query.date)?.query;
  if (query.origin !== origin || !uuid(nonce) || !uuid(connectionId) ||
      (action !== "morning" && action !== "date") || !dispatch) return null;
  return { openerOrigin: origin, nonce, connectionId, mode: action, dispatch };
}

// Send only progress to the external site. Keep order details and errors in TemcoTools.
export function dmpProgress(launch: DmpLaunch, state: "preview" | "error" | "paused" | "running", run?: SyncProgress) {
  const status = run?.finished || run?.phase === "review" ? run.phase : run?.error ? "paused" : state;
  return {
    type: "temco-dmp-progress", nonce: launch.nonce, state: status,
    dispatch: run?.dispatch ?? launch.dispatch, completed: run?.completed ?? 0, total: run?.total ?? 0,
  };
}
