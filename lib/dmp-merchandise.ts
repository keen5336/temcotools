import type { Delivery, DmpLine, Seed } from "./dmp-deliveries";

export type Relationship = {
  kind: "Original" | "Exchange" | "Replacement";
  order?: string;
  delivery?: string;
  line?: string;
  serial?: string;
};

function value(v: unknown) {
  if (typeof v !== "string" && typeof v !== "number") return "";
  const s = String(v).trim().toUpperCase();
  return /^[A-Z0-9][A-Z0-9 ._/-]{0,119}$/.test(s) ? s : "";
}

// Only consume explicit merchandise fields. Notes, quantity and a different
// serial on another row cannot prove cancellation or replacement.
export function merchandise(raw: Record<string, unknown>) {
  const status = value(raw.lineStatus || raw.lineStatusDescription || raw.lineStatusCode || raw.statusCode || raw.status);
  const flag = value(raw.cancelledFlag ?? raw.canceledFlag ?? raw.cancelIndicator);
  const cancelled = raw.isCancelled === true || raw.isCanceled === true ||
    ["Y", "TRUE"].includes(flag) || /^(CANCELLED|CANCELED)$/.test(status);
  return {
    ...(status && { status }),
    ...(cancelled && { cancelled: true }),
  };
}

export function relationships(...sources: unknown[]): Relationship[] {
  const links = new Map<string, Relationship>();
  for (const source of sources) {
    if (!source || typeof source !== "object") continue;
    const fields = source as Record<string, unknown>;
    for (const kind of ["Original", "Exchange", "Replacement"] as const) {
      const prefix = kind.toLowerCase();
      const read = (...keys: string[]) => keys.map(k => value(fields[prefix + k])).find(Boolean);
      const order = read("OrderNumber", "OrderNbr", "CustOrdId");
      const delivery = read("DeliveryId", "ReferenceId");
      const line = read("LineReferenceId", "LineNbr");
      const serial = read("SerialNbr", "SerialNumber");
      if (!order && !delivery && !line && !serial) continue;
      const link = { kind, ...(order && {order}), ...(delivery && {delivery}), ...(line && {line}), ...(serial && {serial}) };
      links.set(JSON.stringify(link), link);
    }
  }
  return [...links.values()];
}

export function isCancelled(d: Delivery, line: DmpLine) {
  return !!line.cancelled || /^cancelled$|^canceled$/i.test(d.outcome);
}

export function coversUnit(seed: Seed, line: DmpLine) {
  return (!seed.msn || line.msn === seed.msn) &&
    (!seed.sku || [line.model, line.sku].includes(seed.sku)) &&
    (!seed.serial || line.serial === seed.serial);
}
