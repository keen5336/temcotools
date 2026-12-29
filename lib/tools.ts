export type ToolRole = "admin" | "manager" | "user";
export type Tool = { id: string; name: string; href: string; description: string; roles?: readonly ToolRole[]; hidden?: boolean };

// One catalog keeps the dashboard and navigation in sync. Visibility here is
// presentation only; each tool still enforces its own server authorization.
export const TOOLS: readonly Tool[] = [
  { id: "driver-paperwork", name: "Driver Paperwork", href: "/tools/driver-paperwork", description: "Install the bookmarklet to prepare and print driver paperwork from a route manifest." },
  { id: "mars", name: "MARS Tracking", href: "/tools/mars", description: "Import MARS spreadsheets, browse current units, run audits, and reconcile discrepancies." },
  { id: "rtv-label", name: "MARS Label Tool", href: "/tools/rtv-label", description: "Generate and print MARS return shipping labels." },
  { id: "lpn-put-away", name: "LPN Put Away", href: "/tools/lpn-put-away", description: "Generate barcodes for received LPNs after setting aside units planned for staging." },
  { id: "barcode-generator", name: "Barcode Generator", href: "/tools/barcode-generator", description: "Paste a list of values to generate and print a batch of barcodes." },
  { id: "scan-lists", name: "Scan Lists", href: "/tools/scan-lists", description: "Review saved scan lists, export CSV files, and manage archives." },
  // Keep the ID registered so saved favorites survive while the legacy tool is unlisted.
  { id: "pick-waves", hidden: true, name: "Pick Waves", href: "/tools/pick-waves", description: "Build waves, manage staging locations, review progress, and print labels." },
  { id: "manifests", name: "Manifest Manager", href: "/tools/manifests", description: "Store Route Planner manifests by day, view revision history, and diff added, removed, or moved items." },
  { id: "dmp-manager", name: "DMP Manager", href: "/tools/dmp", description: "Sync delivery dates, review missed attempts and look up individual orders, MSNs or delivery IDs." },
  { id: "property-audit", name: "Inventory Audit", href: "/tools/inventory-audit", description: "Count physical units and review dispatch assignments." },
  { id: "reconciliation", name: "Reconciliation", href: "/tools/reconciliation", description: "Check missing items and verify discrepancies from each completed audit." },
  { id: "daily-progress", name: "Daily Progress", href: "/tools/daily-progress", description: "Track today’s warehouse progress or review earlier days.", roles: ["admin"] },
  { id: "ship-to-home", name: "Ship To Home", href: "/tools/ship-to-home", description: "Review arrivals, routing, staging and seven-day storage for Ship To Home items." },
  { id: "worklist", name: "Worklist", href: "/tools/worklist", description: "Follow up on dock checks, replacements, freight claims, MARS and aging stock." },
  { id: "wms-inventory", name: "Inventory Manager", href: "/tools/inventory", description: "Sync and search the running WMS LPN inventory list and statuses directly from WMS." },
  { id: "staging-lanes", name: "Staging Lanes", href: "/tools/staging-lanes", description: "Configure blocked lanes, route locks, and distance-based employee staging assignments for WMS." },
  { id: "finals", name: "Finals", href: "/tools/finals", description: "Create Finals, review route and lane progress, and manage amendments." },
  { id: "parts", name: "Parts", href: "/tools/parts", description: "Prepare route bins from Finals, review shortages and print route sheets or bin barcodes." },
  { id: "disciplinary-cases", name: "Disciplinary Cases", href: "/admin/disciplinary-cases", description: "Review attendance and safety cases, Paycom points and employee warnings." },
  { id: "crew-schedule", name: "Crew Schedule", href: "/tools/crew-schedule", description: "Continuous scrolling crew route tracker with pop-out status codes, drag-and-drop roster, and weekly/rolling/monthly totals." },
  { id: "route-recon", name: "Route Recon", href: "/tools/route-recon", description: "Organize pick lists by route and print readable item reports with scannable LPN barcodes." },
  { id: "files", name: "File Manager", href: "/admin/files", description: "Upload, download, organize, and clear shared swap-space files.", roles: ["admin"] },
  { id: "labels", name: "Configuration", href: "/configuration", description: "Connect external systems and configure label relay, printers and templates." },
  { id: "ai-management", name: "AI Management", href: "/admin/ai", description: "Configure OpenRouter, review feature instructions and track AI spending.", roles: ["admin"] },
  { id: "api-relay-manager", name: "API Relay Management", href: "/admin/api-relays", description: "Manage allowed sites, named API operations and injection payloads.", roles: ["admin"] },
  { id: "users", name: "User Management", href: "/admin/users", description: "Manage users, roles, and access.", roles: ["admin"] },
  { id: "mcp", name: "MCP clients", href: "/configuration#mcp", description: "Authorize and manage administrator MCP connections.", roles: ["admin"] },
  { id: "scanner-diagnostic", name: "Scanner Diagnostic", href: "/admin/scanner-diagnostic", description: "Test focus-free scanner events, keyboard suppression, and scan acknowledgement.", roles: ["admin"] },
];

export function toolsForRole(role: ToolRole, caseAccess = role === "admin") {
  return TOOLS.filter((tool) => !tool.hidden && (tool.id !== "disciplinary-cases" || caseAccess) && (!tool.roles || tool.roles.includes(role)));
}

export function visibleFavoriteIds(ids: readonly string[], role: ToolRole, caseAccess?: boolean) {
  const allowed = new Set(toolsForRole(role, caseAccess).map((tool) => tool.id));
  return [...new Set(ids)].filter((id) => allowed.has(id));
}

const mobileTasks = [
  ["property-audit", "Inventory Audit", "Scan the warehouse and finish the count"],
  ["reconciliation", "Reconciliation", "Check missing units after each count"],
  ["ship-to-home", "Ship To Home", "Check arrivals, age and staging"],
  ["worklist", "Worklist", "Dock checks and follow-up tasks"],
  ["finals", "Finals", "Check items by lane"],
  ["parts", "Parts", "Pack and verify route bins"],
  ["scan-lists", "Scan Lists", "Start or resume a list"],
  ["wms-inventory", "Inventory Lookup", "Find an LPN, order or SKU"],
  ["mars", "MARS Audit", "Scan returns and record sightings"],
  ["daily-progress", "Daily Progress", "Track today or review previous days"],
  ["disciplinary-cases", "Disciplinary Cases", "Review cases and Paycom records"],
  ["scanner-diagnostic", "Scanner Diagnostic", "Test scanner input"],
] as const;

export function toolSections(role: ToolRole, ids: readonly string[], experience?: "desktop" | "mobile", caseAccess?: boolean) {
  const available = toolsForRole(role, caseAccess);
  const tools = experience === "mobile" ? mobileTasks.flatMap(([id, name, description]) => {
    const tool = available.find(item => item.id === id);
    return tool ? [{ ...tool, name, description, href: id === "mars" ? "/tools/mars/audit" : tool.href }] : [];
  }) : available.filter(tool => experience !== "desktop" || tool.id !== "scanner-diagnostic");
  const favorites = [...new Set(ids)].flatMap(id => tools.filter(tool => tool.id === id));
  const starred = new Set(favorites.map((tool) => tool.id));
  return { favorites, remaining: tools.filter((tool) => !starred.has(tool.id)) };
}
