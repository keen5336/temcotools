import { z } from "zod";
import { RelayError } from "./api-relay/model";

export const labelSchema = z.string().trim().min(1).max(120).regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/).toUpperCase();
const scalar = z.union([z.string(), z.number()]).nullish().transform(v => String(v ?? "").trim());
const reference = z.object({
  OrderNumber: scalar, CDN: scalar, Pocds_Uid: scalar, Location: scalar,
});
const orders = z.object({ Orders: z.array(reference.extend({ IsDealer: z.boolean().nullish() })) });
const details = z.array(reference.extend({
  LPN: scalar, SKU: scalar, PartDescription: scalar, TrackingNumber: scalar, ReceiveDate: scalar,
  Status: scalar,
}));

export type InquiryCandidate = {
  lpn: string; status: string; sku: string; orderNumber: string; trackingNumber: string;
  receivedDate: string; description: string; vendor: string;
};

async function readData(response: Promise<unknown>) {
  const reply = z.object({ ok: z.literal(true), body: z.string(), status: z.number().min(200).max(299).optional() }).safeParse(await response);
  if (reply.success) {
    try {
      const envelope = JSON.parse(reply.data.body);
      if (envelope?.Success === true && envelope.Data != null) return envelope.Data as unknown;
    } catch { /* WMS may return a login page after the tab times out. */ }
  }
  throw new RelayError("Order Inquiry failed. Check the signed-in WMS tab and reconnect if needed.", 502);
}

type Inquiry = (operation: string, params: Record<string, string>) => Promise<unknown>;

// One search and at most one detail request. GetOrders can omit OrderNumber,
// so the detail must independently identify the exact order, CDN and SKU.
export async function lookupOrderLabels(call: Inquiry, order: string, sku: string | string[]) {
  return lookupOrderInventory(call,order,sku);
}

// Reconciliation needs sibling items as context. Finals always supplies its SKU filter.
export async function lookupOrderInventory(call: Inquiry, order: string, sku?: string | string[]) {
  const searchByValue = order.trim().toUpperCase();
  const parts = new Set((Array.isArray(sku) ? sku : [sku ?? ""]).map(s => s.trim().toUpperCase()).filter(Boolean));
  if (!searchByValue || (sku !== undefined && !parts.size)) throw new RelayError("The manifest line needs an order number and SKU.");
  // The locked manifest determines what belongs in this Final. Include closed
  // dispatches too. Order/line status and holds are never eligibility tests.
  const search = orders.safeParse(await readData(call("order_inquiry_get_orders", { searchByValue, showClosedCdns: "true" })));
  if (!search.success) throw new RelayError("Unexpected WMS order search response.", 502);
  const matching = search.data.Orders.filter(row => row.Location === "0SH" && row.CDN && /^[1-9]\d*$/.test(row.Pocds_Uid)
    && (!row.OrderNumber || row.OrderNumber.toUpperCase() === searchByValue));
  const exact = matching.filter(row => row.OrderNumber);
  const distinct = new Map((exact.length ? exact : matching).map(row => [row.Pocds_Uid + "/" + row.CDN, row]));
  if (!distinct.size) return [];
  if (distinct.size > 1) throw new RelayError("Multiple dispatches match this order. Check the CDN in WMS before adding any labels.", 409);
  const [match] = distinct.values();
  const result = details.safeParse(await readData(call("order_inquiry_get_order_details", {
    searchByValue, customerDispatchNumber: match.CDN, pocdsUid: match.Pocds_Uid, isDealer: String(match.IsDealer ?? false),
  })));
  if (!result.success) throw new RelayError("Unexpected WMS order detail response.", 502);
  const candidates = new Map<string, InquiryCandidate>();
  for (const row of result.data) {
    const label = labelSchema.safeParse(row.LPN);
    const part = row.SKU.toUpperCase();
    if (!label.success || row.OrderNumber.toUpperCase() !== searchByValue || !part || (sku !== undefined && !parts.has(part)) ||
        row.Pocds_Uid !== match.Pocds_Uid || row.CDN !== match.CDN || row.Location !== match.Location) continue;
    const previous = candidates.get(label.data);
    if (previous && previous.sku !== part) throw new RelayError("WMS lists one LPN under multiple SKUs. Check this order individually.", 409);
    candidates.set(label.data, {
      lpn: label.data, orderNumber: searchByValue, sku: part, status: row.Status || "Status unavailable",
      description: row.PartDescription, vendor: "", trackingNumber: row.TrackingNumber,
      receivedDate: row.ReceiveDate.match(/^\d{4}-\d\d-\d\d/)?.[0] ?? "",
    });
  }
  return [...candidates.values()];
}
