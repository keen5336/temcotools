import type { RelayOwner } from "@/lib/api-relay/control";
import { getRelayStatus, requestViaRelay } from "@/lib/api-relay/service";
import { listPickWaveLocations } from "@/lib/pick-wave-locations";
import { normalizeStagingLocation, PickWaveValidationError, type PickWaveRouteInput } from "@/lib/pick-wave-validation";
import { createPickWaveFromItems, type PickWaveImportedItem } from "@/lib/pick-waves";

export const DEFAULT_WMS_PICK_WAVE_COLUMN = "LinkedDeliverLPNs";

interface WmsEnvelope<T> {
  Data?: T[];
  Success?: boolean;
  Message?: string | null;
}

interface WmsRouteRow {
  RouteNumber?: string | null;
  Equipment?: string | null;
  LoadLocation?: string | null;
}

interface WmsTreeRow {
  PoaiHdl_Uid?: number | null;
  Route?: string | null;
  Contact?: string | null;
  Consignee?: string | null;
  CdnText?: string | null;
  Order?: string | null;
  LPN?: string | null;
  SerialNumber?: string | null;
  TrackingNumber?: string | null;
  PartNumber?: string | null;
  Description?: string | null;
}

export function formatWmsDispatchDate(value: unknown): string {
  if (typeof value !== "string") throw new PickWaveValidationError("A dispatch date is required (YYYY-MM-DD or YYYY/MM/DD).");
  const trimmed = value.trim();
  const match = /^(\d{4})[-/](\d{2})[-/](\d{2})$/.exec(trimmed);
  if (!match) throw new PickWaveValidationError("Dispatch date must use YYYY-MM-DD or YYYY/MM/DD format.");
  const [, yearText, monthText, dayText] = match;
  const year = Number(yearText), month = Number(monthText), day = Number(dayText);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw new PickWaveValidationError("Dispatch date is not a valid calendar date.");
  }
  return `${yearText}/${monthText}/${dayText}`;
}

export function normalizeWmsColumnName(value: unknown): string {
  if (value === undefined || value === null || value === "") return DEFAULT_WMS_PICK_WAVE_COLUMN;
  if (typeof value !== "string" || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value.trim())) {
    throw new PickWaveValidationError("Invalid WMS column name.");
  }
  return value.trim();
}

function cleanText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\s+/g, " ");
  return trimmed && !["n/a", "na", "null"].includes(trimmed.toLowerCase()) ? trimmed : null;
}

export function extractContactFromCdnText(cdnText: unknown): string | null {
  const cleaned = cleanText(cdnText);
  if (!cleaned) return null;
  const atIndex = cleaned.indexOf(" @ ");
  if (atIndex === -1) return null;
  return cleanText(cleaned.slice(atIndex + 3));
}

function parseJsonEnvelope<T>(body: string, label: string): T[] {
  let parsed: WmsEnvelope<T>;
  try {
    parsed = JSON.parse(body) as WmsEnvelope<T>;
  } catch {
    throw new PickWaveValidationError(`WMS returned invalid JSON for ${label}.`);
  }
  if (!parsed || typeof parsed !== "object" || parsed.Success === false || !Array.isArray(parsed.Data)) {
    const detail = typeof parsed?.Message === "string" && parsed.Message.trim() ? `: ${parsed.Message.trim()}` : "";
    throw new PickWaveValidationError(`WMS ${label} request failed${detail}.`);
  }
  return parsed.Data;
}

export function parseWmsRoutesPayload(body: string) {
  const rows = parseJsonEnvelope<WmsRouteRow>(body, "GetDeliveryRoutes");
  if (!rows.length) {
    throw new PickWaveValidationError("WMS returned no delivery routes for that dispatch date.");
  }
  const totalsRow =
    rows.find((row) => cleanText(row.Equipment)?.toLowerCase() === "totals:") ??
    [...rows].reverse().find((row) => /^\d+\s+routes?$/i.test(cleanText(row.RouteNumber) ?? ""));
  const totalsRouteNumber = cleanText(totalsRow?.RouteNumber);
  if (!totalsRouteNumber) {
    throw new PickWaveValidationError("Could not find the WMS totals row (RouteNumber) in GetDeliveryRoutes.");
  }

  const loadLocationByRoute = new Map<string, string | null>();
  for (const row of rows) {
    if (row === totalsRow) continue;
    const routeNumber = cleanText(row.RouteNumber);
    if (!routeNumber) continue;
    const rawLoc = cleanText(row.LoadLocation);
    let stagingLocation: string | null = null;
    if (rawLoc && !/^no\s+loc$/i.test(rawLoc)) {
      try {
        stagingLocation = normalizeStagingLocation(rawLoc);
      } catch {
        stagingLocation = null;
      }
    }
    loadLocationByRoute.set(routeNumber.toLowerCase(), stagingLocation);
  }
  return { totalsRouteNumber, loadLocationByRoute };
}

export function parseWmsTreePayload(body: string): PickWaveImportedItem[] {
  const rows = parseJsonEnvelope<WmsTreeRow>(body, "GetDeliveryRouteDetailsTree");
  const items: PickWaveImportedItem[] = [];
  for (const row of rows) {
    const lpn = cleanText(row.LPN);
    const serialNumber = cleanText(row.SerialNumber);
    const trackingNumber = cleanText(row.TrackingNumber);
    const partNumber = cleanText(row.PartNumber);
    const orderNumber = cleanText(row.Order);
    // Parent nodes in the Dispatch Board tree have LPN === null; leaf nodes represent actual LPN items.
    const isLeaf = Boolean(lpn) || (typeof row.PoaiHdl_Uid === "number" && row.PoaiHdl_Uid > 0 && Boolean(serialNumber || trackingNumber || partNumber || orderNumber));
    if (!isLeaf) continue;
    items.push({
      rowNumber: items.length + 1,
      routeNumber: cleanText(row.Route),
      contact: cleanText(row.Contact) ?? extractContactFromCdnText(row.CdnText) ?? cleanText(row.Consignee),
      orderNumber,
      lpn,
      serialNumber,
      trackingNumber,
      partNumber,
      description: cleanText(row.Description),
    });
  }
  if (!items.length) {
    throw new PickWaveValidationError("WMS returned no delivery LPN items for that dispatch date.");
  }
  return items;
}

export function buildWmsRouteMappings(
  items: PickWaveImportedItem[],
  loadLocationByRoute: Map<string, string | null>,
  configuredLocations: string[],
) {
  const routeNumbers = [...new Set(items.map((item) => item.routeNumber).filter((route): route is string => Boolean(route)))]
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const available = new Set(configuredLocations);
  const usedLocations = new Set<string>();
  const unmappedLocations: Array<{ routeNumber: string; wmsLocation: string; reason: "unconfigured" | "duplicate" }> = [];
  const routeMappings: PickWaveRouteInput[] = [];

  for (const routeNumber of routeNumbers) {
    const candidate = loadLocationByRoute.get(routeNumber.toLowerCase()) ?? null;
    if (!candidate) {
      routeMappings.push({ routeNumber, stagingLocation: null });
      continue;
    }
    if (!available.has(candidate)) {
      unmappedLocations.push({ routeNumber, wmsLocation: candidate, reason: "unconfigured" });
      routeMappings.push({ routeNumber, stagingLocation: null });
      continue;
    }
    const locationKey = candidate.toLowerCase();
    if (usedLocations.has(locationKey)) {
      unmappedLocations.push({ routeNumber, wmsLocation: candidate, reason: "duplicate" });
      routeMappings.push({ routeNumber, stagingLocation: null });
      continue;
    }
    usedLocations.add(locationKey);
    routeMappings.push({ routeNumber, stagingLocation: candidate });
  }

  return { routeMappings, unmappedLocations };
}

function assertRelayResponseOk(
  response: { ok?: boolean; status?: number; body?: string; error?: string },
  label: string,
): string {
  if (!response?.ok) {
    throw new PickWaveValidationError(response?.error || `WMS ${label} relay request failed.`);
  }
  if (typeof response.status !== "number" || response.status < 200 || response.status >= 300 || typeof response.body !== "string") {
    throw new PickWaveValidationError(`WMS ${label} returned HTTP ${response.status ?? "error"}.`);
  }
  return response.body;
}

export async function importPickWaveFromWms(options: {
  owner: RelayOwner;
  name: string;
  dispatchDate: string;
  connectionId?: string;
  columnName?: string;
}) {
  const name = options.name.trim();
  if (!name) throw new PickWaveValidationError("A pick-wave name is required.");
  if (name.length > 120) throw new PickWaveValidationError("Pick-wave name must be 120 characters or fewer.");
  const dispatchDate = formatWmsDispatchDate(options.dispatchDate);
  const columnName = normalizeWmsColumnName(options.columnName);

  const status = await getRelayStatus(options.owner);
  if (status.serviceError) {
    throw new PickWaveValidationError(status.serviceError);
  }
  const wmsConnections = status.connections.filter((connection) => connection.relayId === "wms" && connection.ready);
  const connection = options.connectionId
    ? wmsConnections.find((row) => row.id === options.connectionId)
    : wmsConnections[0];
  if (!connection) {
    throw new PickWaveValidationError("WMS relay is not connected. Connect WMS first, then try importing again.");
  }

  const routesResult = await requestViaRelay(options.owner, connection.id, "get_delivery_routes", { dispatchDate });
  const routesBody = assertRelayResponseOk(routesResult, "GetDeliveryRoutes");
  const { totalsRouteNumber, loadLocationByRoute } = parseWmsRoutesPayload(routesBody);

  const treeResult = await requestViaRelay(options.owner, connection.id, "get_delivery_route_details_tree", {
    dispatchDate,
    routeNumber: totalsRouteNumber,
    columnName,
  });
  const treeBody = assertRelayResponseOk(treeResult, "GetDeliveryRouteDetailsTree");
  const items = parseWmsTreePayload(treeBody);

  const configuredLocations = await listPickWaveLocations();
  const { routeMappings, unmappedLocations } = buildWmsRouteMappings(items, loadLocationByRoute, configuredLocations);

  const pickWave = await createPickWaveFromItems({
    name,
    sourceFilename: `WMS ${dispatchDate} (${totalsRouteNumber} · ${columnName})`,
    items,
    routeMappings,
    userId: options.owner.userId,
    missingColumns: [],
  });

  return {
    pickWave,
    summary: {
      dispatchDate,
      totalsRouteNumber,
      columnName,
      itemCount: items.length,
      routeCount: routeMappings.length,
      mappedCount: routeMappings.filter((mapping) => Boolean(mapping.stagingLocation)).length,
      unmappedLocations,
    },
  };
}
