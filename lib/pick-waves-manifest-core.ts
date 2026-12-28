import type { PickWaveImportedItem } from "@/lib/pick-waves";
import type { WmsInventoryRecord } from "@/lib/wms-inventory-core";

export const WAREHOUSE_TIMEZONE = "America/Chicago";

export function warehouseCalendarDay(date: Date = new Date()): string {
  // en-CA formats reliably as YYYY-MM-DD
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: WAREHOUSE_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

// Advance a warehouse calendar day, independent of the browser time zone and DST.
export function nextDispatchDay(today: string) {
  const date = new Date(today + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + (date.getUTCDay() === 6 ? 2 : 1));
  return date.toISOString().slice(0, 10);
}

export function isSameWarehouseDay(timestamp: Date | string, now: Date = new Date()): boolean {
  const target = typeof timestamp === "string" ? new Date(timestamp) : timestamp;
  if (Number.isNaN(target.getTime())) return false;
  return warehouseCalendarDay(target) === warehouseCalendarDay(now);
}

export type ManifestPickWaveSourceItem = {
  routeCode: string;
  stopNumber: number;
  serviceType: string;
  customerOrderNumber: string;
  dwoNumber: string | null;
  msnNumber?: string | null;
  clientName: string;
  sku: string;
  description: string;
  qty: number;
  isServiceOrAccessory: boolean;
};

export type ManifestInventoryMatchResult = {
  items: PickWaveImportedItem[];
  physicalManifestLines: number;
  matchedLines: number;
  unmatchedLines: number;
  matchedLpnCount: number;
  unmatchedSamples: {
    routeCode: string;
    orderNumber: string;
    sku: string;
    description: string;
  }[];
};

function statusPriority(status: string): number {
  const s = status.trim().toLowerCase();
  if (s === "delivered") return 2;
  if (s === "p retrning" || s === "returning") return 1;
  return 0;
}

function compareCandidates(a: WmsInventoryRecord, b: WmsInventoryRecord): number {
  const p = statusPriority(a.status) - statusPriority(b.status);
  if (p !== 0) return p;
  // Prefer most recently received LPN (important for replacements)
  if (a.receivedDate !== b.receivedDate) return b.receivedDate.localeCompare(a.receivedDate);
  return a.lpn.localeCompare(b.lpn);
}

function cleanOptional(value: string | null | undefined): string | null {
  const v = String(value ?? "").trim();
  return v ? v : null;
}

export function matchManifestItemsToInventory(
  manifestItems: readonly ManifestPickWaveSourceItem[],
  inventoryRows: readonly WmsInventoryRecord[],
): ManifestInventoryMatchResult {
  const byOrder = new Map<string, WmsInventoryRecord[]>();
  for (const row of inventoryRows) {
    const key = row.orderNumber.trim().toUpperCase();
    if (!key) continue;
    const list = byOrder.get(key);
    if (list) list.push(row);
    else byOrder.set(key, [row]);
  }
  for (const list of byOrder.values()) {
    list.sort(compareCandidates);
  }

  const physicalItems = manifestItems.filter((item) => !item.isServiceOrAccessory);
  const usedLpns = new Set<string>();
  const pickItems: PickWaveImportedItem[] = [];
  const unmatchedSamples: ManifestInventoryMatchResult["unmatchedSamples"] = [];
  let matchedLines = 0;
  let unmatchedLines = 0;
  let matchedLpnCount = 0;

  for (const m of physicalItems) {
    const orderKey = m.customerOrderNumber.trim().toUpperCase();
    const candidates = (byOrder.get(orderKey) || []).filter((r) => !usedLpns.has(r.lpn));
    const skuUp = m.sku.trim().toUpperCase();
    const descUp = m.description.trim().toUpperCase();
    const firstToken = descUp.split(/\s+/)[0] || "";

    // Pass 1: exact SKU match (STH orders)
    let matches = candidates.filter((r) => r.sku.trim().toUpperCase() === skuUp);
    // Pass 2: model number at start of manifest description (Home Delivery / THD orders)
    if (matches.length === 0 && firstToken) {
      matches = candidates.filter((r) => r.sku.trim().toUpperCase() === firstToken);
    }
    // Pass 3: model number appears anywhere in manifest description
    if (matches.length === 0 && descUp) {
      matches = candidates.filter((r) => {
        const invSku = r.sku.trim().toUpperCase();
        return invSku.length >= 4 && descUp.includes(invSku);
      });
    }

    const qty = Math.max(1, m.qty || 1);
    // Preserve the manifest quantity even when WMS reports a unit as delivered.
    // An explicit shipment match outranks the status of a replacement.
    const raw = m.msnNumber?.trim().toUpperCase() ?? "";
    const msns: string[] = /^(?:[A-Z0-9]{10})+$/.test(raw) ? raw.match(/.{10}/g)! : [];
    const shipment = (r: WmsInventoryRecord) => msns.includes(r.trackingNumber.trim().toUpperCase());
    const pool = msns.length ? matches.sort((a,b) => Number(shipment(b)) - Number(shipment(a))) : matches;
    const chosen = pool.slice(0, qty);

    if (chosen.length > 0) {
      matchedLines++;
      for (const inv of chosen) {
        usedLpns.add(inv.lpn);
        matchedLpnCount++;
        pickItems.push({
          rowNumber: pickItems.length + 1,
          routeNumber: cleanOptional(m.routeCode),
          contact: cleanOptional(m.clientName),
          orderNumber: cleanOptional(m.customerOrderNumber),
          lpn: cleanOptional(inv.lpn),
          serialNumber: cleanOptional(inv.serialNumber ?? ""),
          trackingNumber: cleanOptional(inv.trackingNumber) ?? cleanOptional(m.dwoNumber),
          partNumber: cleanOptional(inv.sku) ?? cleanOptional(m.sku),
          description: cleanOptional(inv.description) ?? cleanOptional(m.description),
        });
      }
    } else {
      unmatchedLines++;
      if (unmatchedSamples.length < 25) {
        unmatchedSamples.push({
          routeCode: m.routeCode,
          orderNumber: m.customerOrderNumber,
          sku: m.sku,
          description: m.description,
        });
      }
      pickItems.push({
        rowNumber: pickItems.length + 1,
        routeNumber: cleanOptional(m.routeCode),
        contact: cleanOptional(m.clientName),
        orderNumber: cleanOptional(m.customerOrderNumber),
        lpn: null,
        serialNumber: null,
        trackingNumber: cleanOptional(m.dwoNumber),
        partNumber: cleanOptional(m.sku),
        description: cleanOptional(m.description),
      });
    }
  }

  return {
    items: pickItems,
    physicalManifestLines: physicalItems.length,
    matchedLines,
    unmatchedLines,
    matchedLpnCount,
    unmatchedSamples,
  };
}
