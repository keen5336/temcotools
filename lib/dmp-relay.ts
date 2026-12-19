import { parseLookup } from "./dmp-core";
import type { SyncProgress } from "./dmp-deliveries";

const origin = "https://dmp.extapps.homedepot.com";
export const sthOrigin = "https://delivery-management.homedepot.com";
const uuid = (s: unknown): s is string =>
  typeof s === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(s);

export type DmpLaunch = {
  openerOrigin: typeof origin | typeof sthOrigin;
  nonce: string;
  connectionId: string;
  mode: "morning" | "date";
  dispatch: string;
};

export type SthLaunch = Omit<DmpLaunch, "mode"> & { mode: DmpLaunch["mode"] | "order" | "mars" };
export function dmpLaunch(query: Record<string, unknown>): DmpLaunch | null;
export function dmpLaunch(query: Record<string, unknown>, expected: typeof sthOrigin): SthLaunch | null;
export function dmpLaunch(
  query: Record<string, unknown>,
  expected: DmpLaunch["openerOrigin"] = origin,
): SthLaunch | null {
  const { nonce, connectionId, action } = query;
  const dispatch = parseLookup("date", query.date)?.query;
  if (
    query.origin !== expected ||
    !uuid(nonce) ||
    !uuid(connectionId) ||
    (action !== "morning" && action !== "date" && !(expected === sthOrigin && (action === "order" || action === "mars"))) ||
    !dispatch
  )
    return null;
  return { openerOrigin: expected, nonce, connectionId, mode: action, dispatch };
}

// Send only progress to the external site. Keep order details and errors in TemcoTools.
export function dmpProgress(
  launch: SthLaunch,
  state: "preview" | "error" | "paused" | "running",
  run?: Pick<SyncProgress, "phase" | "finished" | "error" | "dispatch" | "completed" | "total">,
) {
  const status = run?.finished || run?.phase === "review" ? run.phase : run?.error ? "paused" : state;
  return {
    type: "temco-dmp-progress",
    nonce: launch.nonce,
    state: status,
    dispatch: run?.dispatch ?? launch.dispatch,
    completed: run?.completed ?? 0,
    total: run?.total ?? 0,
  };
}
