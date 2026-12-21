// Package counts from the manifest, never individual pieces inside a kit.
export const partsCatalog = [
  ["M911", "1000007539", "12 ft dishwasher kit without hose"],
  ["M912", "1000007540", "12 ft drain hose"],
  ["M914", "1000022592", "Steam dryer hoses · Maytag, Electrolux, LG, GE"],
  ["M916", "410739", "Semi-rigid dryer duct"],
  ["M917", "227490", "Anti-vibration pad"],
  ["M923", "141117", "Steam dryer hose · Samsung"],
  ["M924", "932562", "Rubber washer hoses · 2-pack"],
  ["M925", "932694", "Stainless washer hoses · 2-pack"],
  ["M931", "205059", "PEX water / ice line"],
  ["M932", "1001854188", "12 ft braided water line"],
  ["M933", "206332", "Range power cord"],
  ["M934", "206508", "Dryer power cord"],
  ["M936", "206436", "Dishwasher 110 V cord"],
  ["M937", "205893", "Natural gas cooking kit"],
  ["M938", "205834", "Gas dryer kit"],
  ["M939", "205954", "Dishwasher kit and adapter"],
  ["M957", "1004629407", "Hardwire junction box"],
].map(([code, sku, name]) => ({ code, sku, name }));

const services = new Set("M901 M902 M906 M907 M921 M922 M928 M929 M930 M940 M944 M948 M956 M961 M98A".split(" "));
const clean = (s: string) => s.trim().toUpperCase();
export function identifyPart(value: string) {
  const key = clean(value);
  return partsCatalog.find(p => p.code === key || p.sku === key);
}

type Item = { routeCode: string; driverName: string | null; sku: string; description: string; qty: number };
type Event = {
  id: number; route: string; code: string; expected: number; placed: number | null;
  note: string; createdAt: Date; user: {displayName: string} | null;
};
type Line = typeof partsCatalog[number] & {
  expected: number; version: number; previous: number | null;
  confirmation: { placed: number; note: string; by: string; at: string } | null;
};

export function buildParts(items: Item[], lanes: {routeCode: string; lane: string}[], events: Event[]) {
  const routes = new Map<string, { driver: string; lines: Map<string, Line> }>();
  const warnings = new Set<string>();
  function lineFor(route: string, part: typeof partsCatalog[number], driver?: string | null) {
    const bin = routes.get(route) ?? { driver: "", lines: new Map<string, Line>() };
    if (driver) bin.driver = driver;
    routes.set(route, bin);
    const line = bin.lines.get(part.code) ?? { ...part, expected: 0, version: 0, previous: null, confirmation: null };
    bin.lines.set(part.code, line);
    return line;
  }
  for (const item of items) {
    const route = clean(item.routeCode);
    const code = clean(item.description).match(/^(M9[A-Z0-9]{2})\b/)?.[1];
    const skuPart = identifyPart(item.sku);
    if (code && services.has(code) && !skuPart) continue;
    if (!code && !skuPart) continue;
    const part = code ? identifyPart(code) : skuPart;
    if (!part || (skuPart && skuPart !== part) || !route || item.qty <= 0) {
      warnings.add([route || "Unassigned", code, item.sku].filter(Boolean).join(" · "));
      continue;
    }
    lineFor(route, part, item.driverName).expected += item.qty;
  }
  // Most recent event wins. Preserve the actual contents if an amendment
  // changes the total, including when all of this part moved to another route.
  for (const event of events) {
    const part = identifyPart(event.code);
    if (!part) continue;
    const line = lineFor(event.route, part);
    if (line.version >= event.id) continue;
    line.version = event.id;
    line.previous = event.placed;
    line.confirmation = event.placed !== null && event.expected === line.expected ?
      { placed: event.placed, by: event.user?.displayName || "Former operator",
        at: event.createdAt.toISOString(), note: event.note } : null;
  }
  const bins = [...routes].map(([route, bin]) => {
    const lines = [...bin.lines.values()].filter(l => l.expected || l.previous)
      .sort((a,b) => a.code.localeCompare(b.code));
    const lane = [...new Set(lanes.filter(l => clean(l.routeCode) === route).map(l => l.lane))].join(", ");
    const done = lines.filter(l => l.confirmation).length;
    const shortages = lines.filter(l => l.confirmation && l.confirmation.placed < l.expected).length;
    return { route, driver: bin.driver, lane, lines, done, shortages };
  }).filter(bin => bin.lines.length).sort((a,b) => a.route.localeCompare(b.route, "en", { numeric: true }));
  const complete = bins.filter(b => b.done === b.lines.length).length;
  const shortages = bins.reduce((n,b) => n + b.shortages, 0);
  return { bins, complete, shortages, warnings: [...warnings] };
}
export type Bin = ReturnType<typeof buildParts>["bins"][number];
export type PartLine = Bin["lines"][number];
