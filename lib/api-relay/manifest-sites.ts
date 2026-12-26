import { listRelayDefinitions } from "./definitions";
import type { RelayDefinition } from "./model";

// Copy mode can read the open dashboard into its own local manifest store.
// No broker registration, identity request or pairing capability is added.
export async function manifestSites(): Promise<RelayDefinition[]> {
  const sites = await listRelayDefinitions();
  if (process.env.TEMCO_DEV_MODE !== "copy") return sites;
  return [...sites, {
    id: "routeplanner", name: "Dev · Route Planner", enabled: true, revision: 1,
    origins: ["https://routeplannerui.homedepot.com"], pathPrefix: "/RP",
    identityPath: "/RP/", subjectPath: "subject", operations: {},
    program: `function startTemcoSiteRelay(config) {
      const ui = startDmpRelay(config);
      if (!ui) return;
      ui.controls.firstElementChild.hidden = true;
      ui.controls.lastElementChild.textContent = "Close";
      ui.say("Dev copy · Actions save only to the dev manifest library.");
    }`,
  }];
}
