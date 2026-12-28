import { z } from "zod";
import type { ManifestRouteSummary } from "@/lib/manifests-core";

export class StagingLaneValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StagingLaneValidationError";
  }
}

export type FillStrategy = "letter_first" | "door_first";
export type DoorDirection = "asc" | "desc";

const zonesSchema = z.record(z.string().regex(/^([1-9]|1[0-6])$/), z.enum(["employee", "ic", "shared"]));
export type DoorZones = z.infer<typeof zonesSchema>;
export type DoorZone = DoorZones[string];

export type StagingLaneConfigState = {
  doorZones?: DoorZones;
  fillStrategy: FillStrategy;
  doorDirection: DoorDirection;
  clearInactiveRoutes: boolean;
};

export type StagingLaneRuleState = {
  lane: string;
  door: number;
  letter: string;
  blocked: boolean;
  lockedRoute: string | null;
};

export type WmsWarehouseRoute = {
  uid: string;
  routeNumber: string;
  stagingLocation: string;
  deluxingLocation: string;
  preDeluxeLocation: string;
  loadingDockUid: string;
  driverName: string;
  monday: string;
  tuesday: string;
  wednesday: string;
  thursday: string;
  friday: string;
  saturday: string;
  sunday: string;
};

export type StagingAssignmentRow = {
  routeCode: string;
  driverName: string | null;
  distanceKm: number | null;
  onManifest: boolean;
  locked: boolean;
  currentLane: string | null;
  targetLane: string | null;
  wmsUid: string | null;
  deferred?: string;
  status: "unchanged" | "assign" | "move" | "clear" | "overflow" | "missing_in_wms";
};

export type WmsRouteEditOp = {
  phase: "clear_inactive" | "clear_collision" | "assign";
  uid: string;
  routeNumber: string;
  fromLane: string;
  stagingLocation: string;
  deluxingLocation: string;
  preDeluxeLocation: string;
  loadingDockUid: string;
  driverName: string;
  monday: string;
  tuesday: string;
  wednesday: string;
  thursday: string;
  friday: string;
  saturday: string;
  sunday: string;
};

export const stagingEditsSchema = z.array(z.object({
  routeCode: z.string().min(1).max(100), lane: z.string().min(1).max(32),
}).strict()).max(500);
export type StagingEdit = z.infer<typeof stagingEditsSchema>[number];

export function parseStagingEdits(raw: unknown) {
  const result = stagingEditsSchema.optional().safeParse(raw);
  if (!result.success) throw new StagingLaneValidationError("Invalid lane changes. Review staging again.");
  return result.data ?? [];
}

export type DispatchLane = {
  exact?: boolean;
  manual?: boolean;
  routeId: string;
  truck: string | null;
  routeCode: string;
  lane: string;
};

export function pendingTruck(code: string) {
  return /^TRUCK-\d+$/i.test(code.trim());
}

export type StagingPlanResult = {
  pending: number;
  links: (DispatchLane & { previousLane: string | null; previousCode: string | null })[];
  removed: DispatchLane[];
  doorZones: DoorZones;
  openLaneOrder: string[];
  assignments: StagingAssignmentRow[];
  wmsOperations: WmsRouteEditOp[];
  warnings: string[];
  summary: {
    activeManifestRoutes: number;
    lockedCount: number;
    dynamicAssignedCount: number;
    clearedCount: number;
    changedCount: number;
    unchangedCount: number;
    overflowCount: number;
  };
};

export const stagingConfigUpdateSchema = z.object({
  config: z.object({
    fillStrategy: z.enum(["letter_first", "door_first"]),
    doorDirection: z.enum(["asc", "desc"]),
    doorZones: zonesSchema.optional(),
    clearInactiveRoutes: z.boolean(),
  }).strict(),
  lanes: z.array(
    z.object({
      lane: z.string().trim().min(1).max(32),
      blocked: z.boolean(),
      lockedRoute: z.string().trim().max(32).nullable(),
    }).strict(),
  ).max(500),
}).strict();

export function stagingConfig(row?: {
  fillStrategy: string; doorDirection: string; clearInactiveRoutes: boolean; doorZones: unknown;
} | null): StagingLaneConfigState {
  return {
    fillStrategy: row?.fillStrategy === "door_first" ? "door_first" : "letter_first",
    doorDirection: row?.doorDirection === "asc" ? "asc" : "desc",
    clearInactiveRoutes: row?.clearInactiveRoutes ?? true,
    doorZones: zonesSchema.parse(row?.doorZones ?? {}),
  };
}

export function parseLaneParts(lane: string): { door: number; letter: string } {
  const m = lane.trim().toUpperCase().match(/^(?:STG-)?(\d+)-([A-Z]+)$/);
  if (!m) return { door: 999, letter: lane.trim().toUpperCase() };
  return { door: Number(m[1]), letter: m[2] };
}

export function normalizeRouteCode(raw: string | null | undefined): string | null {
  const cleaned = String(raw || "").trim().toUpperCase();
  if (!cleaned) return null;
  return cleaned;
}

export function extractRouteNumber(routeCode: string): number | null {
  const m = routeCode.trim().toUpperCase().match(/^SH(\d+)$/);
  return m ? Number(m[1]) : null;
}

export function routeGroup(code: string): Exclude<DoorZone, "shared"> | null {
  const n = extractRouteNumber(code);
  if (n === null || n < 1) return null;
  return n <= 20 ? "employee" : "ic";
}

export function defaultLaneBlocked(lane: string): boolean {
  const { door, letter } = parseLaneParts(lane);
  // Default floor setup (fully editable in Staging Lanes UI):
  // Doors 4-7 start blocked until IC routes (>20) are locked onto specific lanes;
  // Door 8, 13, 14 are blocked; 11-A and 12-A are blocked; rest of 9-12 open.
  if (door >= 4 && door <= 8) return true;
  if (door === 13 || door === 14) return true;
  if ((door === 11 || door === 12) && letter === "A") return true;
  return false;
}

export function sortOpenLanes(
  rules: readonly StagingLaneRuleState[],
  config: Pick<StagingLaneConfigState, "fillStrategy" | "doorDirection">,
): StagingLaneRuleState[] {
  const open = rules.filter((r) => !r.blocked && !r.lockedRoute);
  return [...open].sort((a, b) => {
    const doorCmp = config.doorDirection === "desc" ? b.door - a.door : a.door - b.door;
    const letterCmp = a.letter.localeCompare(b.letter);
    if (config.fillStrategy === "door_first") {
      return doorCmp || letterCmp || a.lane.localeCompare(b.lane);
    }
    // letter_first: all A's closest to doors first, then B's, C's, D's, E's
    return letterCmp || doorCmp || a.lane.localeCompare(b.lane);
  });
}

// Use dedicated doors first so a longer route cannot take the only shared
// space available to another group. Each pool retains the configured order.
export function lanePools(ordered: readonly StagingLaneRuleState[], zones: DoorZones = {}) {
  const pools: Record<DoorZone, StagingLaneRuleState[]> = { employee: [], ic: [], shared: [] };
  for (const lane of ordered) pools[zones[lane.door] ?? "shared"].push(lane);
  return pools;
}

function readField(row: Record<string, unknown>, candidates: readonly string[]): string {
  const map = new Map<string, unknown>();
  for (const [k, v] of Object.entries(row)) map.set(k.toLowerCase(), v);
  for (const name of candidates) {
    const val = map.get(name.toLowerCase());
    if (val !== undefined && val !== null) {
      if (typeof val === "boolean") return val ? "true" : "";
      const s = String(val).trim();
      if (s !== "null" && s !== "undefined") return s;
    }
  }
  return "";
}

export function readWmsLane(row: Record<string, unknown>) {
  // Warehouse Routes space-pads each segment separately, e.g. "STG  -9    -B    ".
  // Only strip separator padding on staging codes. Other location names can contain spaces.
  return readField(row, ["StagingLocation", "LoadLocation"]).toUpperCase()
    .replace(/^STG\s*-\s*(\d+)\s*-\s*([A-Z]+)$/, "STG-$1-$2");
}

export function parseWmsWarehouseRoutesPayload(body: string): WmsWarehouseRoute[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new StagingLaneValidationError("WMS GetWarehouseRoutes returned invalid JSON.");
  }

  let rows: unknown[] = [];
  if (Array.isArray(parsed)) {
    rows = parsed;
  } else if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    if (obj.Success === false) {
      throw new StagingLaneValidationError(String(obj.Message || "WMS GetWarehouseRoutes failed."));
    }
    if (Array.isArray(obj.Data)) rows = obj.Data;
    else if (Array.isArray(obj.data)) rows = obj.data;
    else if (Array.isArray(obj.Routes)) rows = obj.Routes;
  }

  const out: WmsWarehouseRoute[] = [];
  for (const entry of rows) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    const routeNumber = readField(rec, ["RouteNumber", "Route", "route_number"]).toUpperCase();
    const uid = readField(rec, ["UID", "Uid", "Id", "WarehouseRouteUid", "PO_WarehouseRoute_UID"]);
    if (!routeNumber || !uid) continue;
    out.push({
      uid: String(Math.trunc(Number(uid)) || uid),
      routeNumber,
      stagingLocation: readWmsLane(rec),
      deluxingLocation: readField(rec, ["DeluxingLocation"]),
      preDeluxeLocation: readField(rec, ["PreDeluxeLocation"]),
      loadingDockUid: readField(rec, ["PO_LoadingDock_UID", "LoadingDockUid"]) || "0",
      driverName: readField(rec, ["DriverName", "Driver"]),
      monday: readField(rec, ["Monday"]),
      tuesday: readField(rec, ["Tuesday"]),
      wednesday: readField(rec, ["Wednesday"]),
      thursday: readField(rec, ["Thursday"]),
      friday: readField(rec, ["Friday"]),
      saturday: readField(rec, ["Saturday"]),
      sunday: readField(rec, ["Sunday"]),
    });
  }
  return out;
}

export function parseDistance(raw: string | null | undefined): number | null {
  const value = String(raw ?? "").trim().replace(/,/g, "");
  const match = value.match(/^(\d+(?:\.\d+)?)\s*(mi|miles?|kms?|kilomet(?:er|re)s?)?$/i);
  return match ? Number(match[1]) * (/^mi/i.test(match[2] ?? "") ? 1.609344 : 1) : null;
}

export function computeStagingPlan(options: {
  rules: readonly StagingLaneRuleState[];
  config: StagingLaneConfigState;
  manifestRoutes: readonly (Pick<ManifestRouteSummary, "routeCode" | "driverName" | "totalDistance"> &
    Partial<Pick<ManifestRouteSummary, "routeId" | "resourceKey">>)[];
  previous?: readonly DispatchLane[];
  edits?: readonly StagingEdit[];
  wmsRoutes?: readonly WmsWarehouseRoute[];
  // A partial manifest alone cannot establish whether a WMS route is inactive.
  partial?: boolean;
  boardRoutes?: readonly string[];
}): StagingPlanResult {
  const { rules, config, manifestRoutes, previous = [] } = options;
  const pending = manifestRoutes.filter(m => pendingTruck(m.routeCode)).length;
  // A partial SH roster cannot tell us which WMS routes are inactive.
  const partial = !!pending || !!options.partial;
  const wmsRoutes = options.wmsRoutes ?? [];
  const warnings: string[] = [];
  const prior = new Map(previous.map(r => [r.routeId, r]));
  const routeIds = new Set<string>();
  const byCode = new Map<string, (typeof manifestRoutes)[number]>();
  const wmsByRoute = new Map<string, WmsWarehouseRoute>();
  for (const r of wmsRoutes) {
    wmsByRoute.set(r.routeNumber.toUpperCase(), r);
  }
  const hasWmsContext = wmsRoutes.length > 0;

  const manifestByRoute = new Map<string, { driverName: string | null; distanceKm: number | null }>();
  for (const m of manifestRoutes) {
    const code = m.routeCode.trim().toUpperCase();
    if (!code) continue;
    const id = m.routeId?.trim();
    if (byCode.has(code)) warnings.push(`Route ${code} appears twice. Check the manifest before staging.`);
    if (pending || previous.length || options.edits?.length || options.partial !== undefined) {
      if (!id) warnings.push(`${code} is missing its Route Planner ID. Reload the manifest.`);
      else if (routeIds.has(id)) warnings.push(`Route Planner ID ${id} appears twice. Check the manifest.`);
    }
    if (id) routeIds.add(id);
    byCode.set(code, m);
    manifestByRoute.set(code, {
      driverName: m.driverName ?? null,
      distanceKm: parseDistance(m.totalDistance),
    });
  }

  // A reservation always removes the lane from the free pool. It only creates
  // an assignment when the driver actually has a route for this dispatch.
  const reservations = new Map<string, string>();
  for (const rule of rules) {
    const code = normalizeRouteCode(rule.lockedRoute);
    if (code) reservations.set(code, rule.lane);
  }
  const lockedLaneByRoute = new Map([...reservations].filter(([code]) => manifestByRoute.has(code)));
  const reservedLanes = new Set(reservations.values());
  const board = new Set(options.boardRoutes);
  const boardCoversRoutes = manifestByRoute.size > pending && board.size >= manifestByRoute.size &&
    [...manifestByRoute.keys()].every(code => pendingTruck(code) || board.has(code));
  function clearInactive(wms: WmsWarehouseRoute) {
    const code = wms.routeNumber;
    if (!wms.stagingLocation || !manifestByRoute.size || manifestByRoute.has(code) || board.has(code)) return false;
    // A stale reservation must also be vacated when general cleanup is off.
    // For a partial roster require corroboration from this dispatch's board.
    if (reservations.has(code) || reservedLanes.has(wms.stagingLocation)) return !partial || boardCoversRoutes;
    return !partial && config.clearInactiveRoutes;
  }

  const openLanes = sortOpenLanes(rules, config);
  const openLaneOrder = openLanes.map((l) => l.lane);

  const targetLaneByRoute = new Map<string, string | null>();
  const assignments: StagingAssignmentRow[] = [];

  // 2. Dynamic manifest routes (not locked): sort by furthest distance first
  const dynamicManifestRoutes = [...manifestByRoute.entries()]
    .filter(([code]) => !lockedLaneByRoute.has(code))
    .sort((a, b) => (b[1].distanceKm ?? 0) - (a[1].distanceKm ?? 0) || a[0].localeCompare(b[0], undefined, { numeric: true }));

  // Keep a known route's physical lane across manifest revisions, even if
  // distance or the driver changed. Locks and zone eligibility take priority.
  const fixed = new Map<string, string>();
  const free = new Map(openLanes.map(l => [l.lane, l]));
  const usable = new Set(rules.filter(r => !r.blocked).map(r => r.lane));
  // Reserve previously approved swaps before reflowing any other route.
  for (const [code, route] of byCode) {
    const old = prior.get(route.routeId?.trim() ?? "");
    if (!old?.manual || old.routeCode !== code || !usable.has(old.lane)) continue;
    // A newly active lock may now claim a previously vacant reservation.
    // Keep approved swaps together but let an unpaired returning lock win.
    const reserved = rules.find(l => l.lane === old.lane)?.lockedRoute;
    if (reserved && reserved !== code && byCode.has(reserved)) {
      const partner = prior.get(byCode.get(reserved)?.routeId?.trim() ?? "");
      if (!partner?.manual || partner.routeCode !== reserved || !usable.has(partner.lane)) continue;
    }
    if (lockedLaneByRoute.has(code)) lockedLaneByRoute.set(code, old.lane);
    else fixed.set(code, old.lane);
    free.delete(old.lane);
  }
  const keep = (code: string) => {
    if (fixed.has(code)) return;
    const old = prior.get(byCode.get(code)?.routeId?.trim() ?? "");
    const lane = old && free.get(old.lane);
    if (!lane) return;
    const zone = config.doorZones?.[lane.door] ?? "shared";
    if ((old.manual && old.routeCode === code) || pendingTruck(code) || zone === "shared" || zone === routeGroup(code)) {
      fixed.set(code, lane.lane);
      free.delete(lane.lane);
    }
  };
  const known = dynamicManifestRoutes.filter(([code]) => !pendingTruck(code));
  const trucks = dynamicManifestRoutes.filter(([code]) => pendingTruck(code));
  for (const [code] of known) keep(code);
  const pools = lanePools([...free.values()], config.doorZones);
  for (const [code] of known) {
    if (fixed.has(code)) continue;
    const group = routeGroup(code);
    const lane = (group ? pools[group].shift() : undefined) ?? pools.shared.shift();
    if (lane) {
      fixed.set(code, lane.lane);
      free.delete(lane.lane);
    }
  }
  // A retained shared lane can strand another group even with dedicated
  // capacity still open. Move only as many routes as the shortage requires.
  for (const [code] of known) {
    if (fixed.has(code)) continue;
    for (const [other, shared] of fixed) {
      const group = routeGroup(other);
      const priorLane = prior.get(byCode.get(other)?.routeId?.trim() ?? "");
      if (!group || !pools[group].length || (priorLane?.manual && priorLane.routeCode === other)) continue;
      const rule = openLanes.find(l => l.lane === shared);
      if (!rule || (config.doorZones?.[rule.door] ?? "shared") !== "shared") continue;
      const dedicated = pools[group].shift()!;
      fixed.set(other, dedicated.lane);
      fixed.set(code, shared);
      free.delete(dedicated.lane);
      break;
    }
  }
  // A local truck has no WMS edit to trigger collision protection. Keep it
  // away from occupied lanes that are not being vacated by this plan.
  if (trucks.length) {
    for (const wms of wmsRoutes) {
      if (!clearInactive(wms)) free.delete(wms.stagingLocation);
    }
  }
  for (const [code] of trucks) keep(code);
  const remaining = [...free.keys()];
  for (const [code] of trucks) {
    if (fixed.has(code)) continue;
    const lane = remaining.shift();
    if (lane) fixed.set(code, lane);
  }
  // Apply exceptions together, so swaps never reflow unrelated routes.
  // A new SH code loses the previous code’s zone exception.
  const edited = new Set<string>();
  for (const {routeCode, lane} of options.edits ?? []) {
    if (edited.has(routeCode) || !manifestByRoute.has(routeCode) ||
        !usable.has(lane)) {
      throw new StagingLaneValidationError("Only active routes can move to unblocked lanes. Refresh staging.");
    }
    edited.add(routeCode);
    if (lockedLaneByRoute.has(routeCode)) lockedLaneByRoute.set(routeCode, lane);
    else fixed.set(routeCode, lane);
  }
  const destinations = [...fixed.values(), ...lockedLaneByRoute.values()];
  if (new Set(destinations).size !== destinations.length)
    throw new StagingLaneValidationError("Two routes would share a lane. Review both sides of the swap.");
  // Render only locks with an active route, including any one-day overrides.
  for (const [routeCode, lane] of [...lockedLaneByRoute.entries()].sort((a, b) =>
    a[0].localeCompare(b[0], undefined, { numeric: true }),
  )) {
    targetLaneByRoute.set(routeCode, lane);
    const m = manifestByRoute.get(routeCode);
    const wms = pendingTruck(routeCode) ? undefined : wmsByRoute.get(routeCode);
    const currentLane = wms?.stagingLocation || null;
    const status: StagingAssignmentRow["status"] =
      hasWmsContext && !wms && !pendingTruck(routeCode)
        ? "missing_in_wms"
        : !hasWmsContext || currentLane === lane
          ? "unchanged"
          : currentLane
            ? "move"
            : "assign";
    if (status === "missing_in_wms" && !partial) {
      warnings.push(`Locked route ${routeCode} (${lane}) was not found in WMS Warehouse Routes.`);
    }
    assignments.push({
      routeCode,
      driverName: m?.driverName ?? wms?.driverName ?? null,
      distanceKm: m ? m.distanceKm : null,
      onManifest: Boolean(m),
      locked: true,
      currentLane,
      targetLane: lane,
      wmsUid: wms?.uid ?? null,
      status,
    });
  }

  let overflowCount = 0;
  let dynamicAssignedCount = 0;

  for (const [routeCode, info] of dynamicManifestRoutes) {
    const wms = pendingTruck(routeCode) ? undefined : wmsByRoute.get(routeCode);
    const currentLane = wms?.stagingLocation || null;
    const group = routeGroup(routeCode);
    const assignedLane = fixed.get(routeCode);
    if (!assignedLane) {
      overflowCount++;
      const pool = pendingTruck(routeCode) ? "unlocked" : group === "ic" ? "IC or shared" : group === "employee" ? "employee or shared" : "shared";
      warnings.push(`${routeCode} has no open ${pool} lane. Adjust door zones, open a lane or set a route lock.`);
      assignments.push({
        routeCode,
        driverName: info.driverName,
        distanceKm: info.distanceKm,
        onManifest: true,
        locked: false,
        currentLane,
        targetLane: null,
        wmsUid: wms?.uid ?? null,
        status: "overflow",
      });
      continue;
    }

    dynamicAssignedCount++;
    targetLaneByRoute.set(routeCode, assignedLane);
    const status: StagingAssignmentRow["status"] =
      hasWmsContext && !wms && !pendingTruck(routeCode)
        ? "missing_in_wms"
        : !hasWmsContext || pendingTruck(routeCode)
          ? "assign"
          : currentLane === assignedLane
            ? "unchanged"
            : currentLane
              ? "move"
              : "assign";
    if (status === "missing_in_wms" && !partial) {
      warnings.push(`Active manifest route ${routeCode} was not found in WMS Warehouse Routes.`);
    }
    assignments.push({
      routeCode,
      driverName: info.driverName,
      distanceKm: info.distanceKm,
      onManifest: true,
      locked: false,
      currentLane,
      targetLane: assignedLane,
      wmsUid: wms?.uid ?? null,
      status,
    });
  }

  // 3. Release stale reservations and any other inactive assignments selected for cleanup.
  let clearedCount = 0;
  if (hasWmsContext) {
    const inactiveWithLane = wmsRoutes.filter(clearInactive)
      .sort((a, b) => a.routeNumber.localeCompare(b.routeNumber, undefined, { numeric: true }));

    for (const wms of inactiveWithLane) {
      clearedCount++;
      targetLaneByRoute.set(wms.routeNumber.toUpperCase(), "");
      assignments.push({
        routeCode: wms.routeNumber.toUpperCase(),
        driverName: wms.driverName || null,
        distanceKm: null,
        onManifest: false,
        locked: false,
        currentLane: wms.stagingLocation,
        targetLane: null,
        wmsUid: wms.uid,
        status: "clear",
      });
    }
  }

  if (!partial && hasWmsContext && !config.clearInactiveRoutes) {
    // Keep occupied lanes visible even when inactive routes are left alone.
    const targets = new Set(targetLaneByRoute.values());
    for (const r of wmsRoutes) {
      if (clearInactive(r) || !r.stagingLocation || manifestByRoute.has(r.routeNumber)) continue;
      if (targets.has(r.stagingLocation)) warnings.push(`${r.routeNumber} still holds ${r.stagingLocation}. Move it or enable inactive route clearing.`);
      assignments.push({
        routeCode: r.routeNumber, driverName: r.driverName || null, distanceKm: null, onManifest: false,
        locked: false, currentLane: r.stagingLocation, targetLane: r.stagingLocation, wmsUid: r.uid, status: "unchanged",
      });
    }
  }

  // 4. Build collision-safe WMS edit operations (clear inactive -> clear swap collisions -> assign targets)
  const wmsOperations = stagingOperations(wmsRoutes, assignments, targetLaneByRoute, partial);

  const changedCount = assignments.filter((a) => a.status === "assign" || a.status === "move" || a.status === "clear").length;
  const unchangedCount = assignments.filter((a) => a.status === "unchanged").length;

  const links = assignments.flatMap(row => {
    const route = byCode.get(row.routeCode);
    const routeId = route?.routeId?.trim();
    if (!routeId || !row.targetLane) return [];
    const old = prior.get(routeId);
    const truckNo = route?.resourceKey?.match(/3PLShakopee_(\d+)/i)?.[1];
    const truck = pendingTruck(row.routeCode) ? row.routeCode : truckNo ? "TRUCK-" + truckNo : null;
    return [{ routeId, truck: old?.truck ?? truck, routeCode: row.routeCode, lane: row.targetLane,
      manual: (edited.has(row.routeCode) ||
        (!!old?.manual && old.routeCode === row.routeCode && old.lane === row.targetLane)),
      previousLane: old?.lane ?? null, previousCode: old?.routeCode ?? null }];
  });
  return {
    pending, links, removed: previous.filter(r => !routeIds.has(r.routeId)),
    doorZones: config.doorZones ?? {},
    openLaneOrder,
    assignments,
    wmsOperations,
    warnings,
    summary: {
      activeManifestRoutes: manifestByRoute.size,
      lockedCount: assignments.filter(r => r.locked).length,
      dynamicAssignedCount,
      clearedCount,
      changedCount,
      unchangedCount,
      overflowCount,
    },
  };
}

export function stagingOperations(wmsRoutes: readonly WmsWarehouseRoute[], assignments: StagingAssignmentRow[],
  targetLaneByRoute: Map<string, string | null>, partial = false) {
  const wmsByRoute = new Map(wmsRoutes.map(r => [r.routeNumber, r]));
  const wmsOperations: WmsRouteEditOp[] = [];
  if (wmsRoutes.length) {
    const makeOp = (wms: WmsWarehouseRoute, phase: WmsRouteEditOp["phase"], stagingLocation: string): WmsRouteEditOp => ({
      phase,
      uid: wms.uid,
      routeNumber: wms.routeNumber,
      fromLane: wms.stagingLocation,
      stagingLocation,
      deluxingLocation: wms.deluxingLocation,
      preDeluxeLocation: wms.preDeluxeLocation,
      loadingDockUid: wms.loadingDockUid || "0",
      driverName: wms.driverName,
      monday: wms.monday,
      tuesday: wms.tuesday,
      wednesday: wms.wednesday,
      thursday: wms.thursday,
      friday: wms.friday,
      saturday: wms.saturday,
      sunday: wms.sunday,
    });

    const clearedSet = new Set<string>();
    const changingAssigns: { wms: WmsWarehouseRoute; target: string }[] = [];

    for (const [routeCode, target] of targetLaneByRoute.entries()) {
      if (pendingTruck(routeCode)) continue;
      const wms = wmsByRoute.get(routeCode);
      if (!wms) continue;
      const desired = target ?? "";
      if (wms.stagingLocation === desired) continue;
      if (desired === "") {
        wmsOperations.push(makeOp(wms, "clear_inactive", ""));
        clearedSet.add(routeCode);
      } else {
        changingAssigns.push({ wms, target: desired });
      }
    }

    // Any lane desired by a changing route that is currently held by another changing route
    // gets vacated first so WMS never hits a temporary duplicate-location conflict.
    // A held lane can also block a whole chain of moves. Drop every
    // dependent edit before constructing the intermediate clears.
    if (partial) {
      let changed;
      do {
        changed = false;
        for (const move of [...changingAssigns]) {
          const holder = wmsRoutes.find(r => r.stagingLocation === move.target && !clearedSet.has(r.routeNumber) &&
            !changingAssigns.some(other => other.wms.uid === r.uid));
          if (!holder) continue;
          const row = assignments.find(r => r.wmsUid === move.wms.uid)!;
          row.deferred = holder.routeNumber + " still holds " + move.target;
          changingAssigns.splice(changingAssigns.indexOf(move), 1);
          changed = true;
        }
      } while (changed);
    }
    const desiredTargets = new Set(changingAssigns.map((c) => c.target));
    for (const item of changingAssigns) {
      if (item.wms.stagingLocation && desiredTargets.has(item.wms.stagingLocation) && !clearedSet.has(item.wms.routeNumber)) {
        wmsOperations.push(makeOp(item.wms, "clear_collision", ""));
        clearedSet.add(item.wms.routeNumber);
      }
    }

    for (const item of changingAssigns) {
      wmsOperations.push(makeOp(item.wms, "assign", item.target));
    }
  }

  return wmsOperations;
}
