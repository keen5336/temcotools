import { parseLookup } from "./dmp-core";

// Calendar days in Shakopee, independent of the device clock and daylight saving time.
export function daysSinceReceipt(received: string | null, asOf: string): number | null {
  if (!received || !parseLookup("date", received) || !parseLookup("date", asOf) || received > asOf) return null;
  return (Date.parse(asOf) - Date.parse(received)) / 86400000;
}
