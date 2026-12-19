import {nextDispatchDay} from "./pick-waves-manifest-core";
import { z } from "zod";
import { parseLookup } from "./dmp-core";
import { RelayError } from "./api-relay/model";
import type { PacingStats } from "./dmp-pacing";

export const sthOperations = {
  mars_returns: {
    label: "Shakopee MARS return requests",
    method: "GET",
    path: "/api/mars/ApplianceReturnRequests/v1/returnRequests/download?deliveryAgentNbr=5288",
    responseType: "base64" as const,
    maxResponseBytes: 4 * 1024 * 1024,
    timeoutMs: 90000,
  },
  sth_by_date: {
    label: "Shakopee STH schedule",
    method: "GET",
    path: "/api/dmp/v3/dmp/deliveryInfo?searchType=scheduledDeliveryDate&searchTerm={date}&pageNumber={page}&pageSize=100&latestReservationsOnly=true&deliveryLocation=5288&deliveryType=SHIP_TO_HOME",
  },
  sth_by_order: {
    label: "STH by customer order",
    method: "GET",
    path: "/api/dmp/v3/dmp/deliveryInfo?searchType=customerOrderNumber&searchTerm={orderNumber}&pageNumber={page}&pageSize=100&latestReservationsOnly=true&deliveryType=SHIP_TO_HOME",
  },
  sth_delivery_details: {
    label: "STH detail",
    method: "GET",
    path: "/api/dmp/v1/dmp/deliveryDetails?workOrderNumber={workOrderNumber}&customerOrderNumber={customerOrderNumber}&reservationId={reservationId}",
  },
};
export type SthLookup =
  | { name: "mars_returns"; input: Record<string, never> }
  | { name: "sth_by_order"; input: { orderNumber: string; page: number } }
  | { name: "sth_by_date"; input: { date: string; page: number } }
  | {
      name: "sth_delivery_details";
      input: { workOrderNumber: string; customerOrderNumber: string; reservationId: string };
    };
export type SthTarget = { order: string; work: string };
export type SthPlan = {
  dispatch: string;
  mode: "morning" | "date" | "order" | "mars";
  dates: string[];
  order?: string;
  targetCount?: number;
  digest?: string;
};
export function sthTarget(order: string, work: string | null): SthTarget | null {
  const wo = work?.trim().toUpperCase();
  const customer = parseLookup("order", order)?.query;
  if (
    !wo ||
    !customer ||
    !/^[A-Z0-9_-]+$/.test(customer) ||
    !wo.startsWith(customer + "-") ||
    !/^\d{8}$/.test(wo.slice(customer.length + 1))
  )
    return null;
  return { order: customer, work: wo };
}
export function missingTargets(targets: SthTarget[], rows: SthDelivery[]) {
  const found = new Set(rows.map((r) => r.customerOrderNumber + "|" + r.workOrder));
  return targets.filter((t) => !found.has(t.order + "|" + t.work));
}
export function sthPlan(dispatch: unknown, mode: unknown, today: string, order?: unknown): SthPlan {
  if (mode === "mars") return { dispatch: today, mode, dates: [] };
  if (mode === "order") {
    const customer = parseLookup("order", order)?.query;
    if (!customer || !/^[A-Z0-9_-]+$/.test(customer) || /-\d{8}$/.test(customer))
      throw new RelayError("Enter the customer order number without a work order suffix.");
    return { dispatch: today, mode, dates: [], order: customer };
  }
  const date = parseLookup("date", dispatch)?.query;
  if (!date || (mode !== "morning" && mode !== "date"))
    throw new RelayError("Choose a valid STH date and sync type.");
  const yesterday = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10);
  const next = nextDispatchDay(today);
  return { dispatch: date, mode, dates: mode === "date" ? [date] : [...new Set([date, today, yesterday,next,nextDispatchDay(next)])] };
}
const field = z
  .string()
  .trim()
  .max(160)
  .refine((v) => !v.includes("\0"));
const code = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const date = field.refine((v) => !!parseLookup("date", v));
const optional = field.nullish().transform((v) => v || "");
const summary = z.object({
  reservationId: z.uuid(),
  customerOrderNumber: code,
  workOrder: code,
  deliveryLocation: z.literal("5288"),
  scheduledDeliveryDate: date,
  promisedDeliveryDate: optional,
  deliveryStartDateTime: field.nullish(),
  deliveryEndDateTime: field.nullish(),
  deliveryStatus: optional,
  fulfillmentLocation: optional,
});
const schedule = z.object({
  metadata: z.object({
    filters: z.object({
      deliveryLocation: z.literal("5288"),
      deliveryType: z.literal("SHIP_TO_HOME"),
      latestReservationsOnly: z.literal("true"),
      scheduledDeliveryDate: date,
    }),
    pagination: z.object({
      page: z.number().int().nonnegative(),
      pageSize: z.literal(100),
      totalRecords: z.number().int().nonnegative(),
      totalPages: z.number().int().nonnegative(),
    }),
  }),
  deliveries: z.array(summary),
});
// Customer searches span facilities. Validate the full page before filtering it to Shakopee.
const orderPage = z.object({
  metadata: schedule.shape.metadata.extend({
    filters: schedule.shape.metadata.shape.filters
      .omit({ scheduledDeliveryDate: true, deliveryLocation: true })
      .extend({ customerOrderNumber: code }),
  }),
  deliveries: z.array(
    z.object({ customerOrderNumber: code, deliveryLocation: z.string().trim().min(1) }).passthrough(),
  ),
});
const detail = z.object({
  deliveryIdentifiers: z.object({ reservationId: z.uuid(), customerOrderNumber: code, workOrderNumber: code }),
  deliveryType: z.object({ deliveryType: field }),
  deliverySchedule: z.object({
    deliveryStartDateTime: optional,
    deliveryEndDateTime: optional,
    promiseDate: optional,
  }),
  deliveryStatus: z.object({ status: optional }),
  itemDetails: z.array(
    z.object({
      skuNumber: optional,
      internetSkuNumber: optional,
      modelNumber: optional,
      lineNumber: optional,
      comboLineType: field.nullish(),
      quantity: z.number().nonnegative(),
    }),
  ),
});
export type SthDelivery = z.infer<typeof summary> & {
  detail?: ReturnType<typeof readDetail>;
  byOrder?: boolean;
  detailFrom?: string;
};
export type SthRun = SthPlan & {
  id: string;
  mine: boolean;
  marsCount?: number;
  marsAt?: string;
  phase: string;
  started: string;
  finished: string | null;
  error: string;
  completed: number;
  total: number;
  orders: number;
  reused?: number;
  followUps?: number;
  checkedOrders?: number;
  pacing: PacingStats;
};
export type SthReport = {
  run: SthRun;
  rows: SthDelivery[];
  rejected?: { order: string; status: number }[];
  unmatched?: SthTarget[];
};
export function readPage(data: unknown, day: string, page: number, expected?: number) {
  const result = schedule.safeParse(data);
  if (!result.success) throw Error("Unrecognized Shakopee STH schedule. Verify the connected site.");
  const { metadata, deliveries } = result.data;
  if (metadata.filters.scheduledDeliveryDate !== day || deliveries.some((d) => d.scheduledDeliveryDate !== day))
    throw Error("Schedule date changed. Cancel and start a fresh STH sync.");
  return { rows: deliveries, ...pagination(metadata.pagination, deliveries.length, page, expected) };
}
function pagination(
  p: z.infer<typeof schedule.shape.metadata.shape.pagination>,
  count: number,
  page: number,
  expected?: number,
) {
  // Requests start at 1, while response metadata starts at 0.
  if (
    p.page !== page - 1 ||
    p.totalPages !== Math.ceil(p.totalRecords / 100) ||
    page > Math.max(1, p.totalPages) ||
    (expected !== undefined && p.totalRecords !== expected) ||
    count !== Math.min(100, p.totalRecords - p.page * 100)
  )
    throw Error("Result count or page changed. Cancel and start a fresh STH sync.");
  return { total: p.totalRecords, more: page < p.totalPages };
}
export function readOrderPage(data: unknown, order: string, page: number, expected?: number) {
  const result = orderPage.safeParse(data);
  if (
    !result.success ||
    result.data.metadata.filters.customerOrderNumber !== order ||
    result.data.deliveries.some((r) => r.customerOrderNumber !== order)
  )
    throw Error("Unexpected STH customer order response. Check the order and restart.");
  const { metadata, deliveries } = result.data;
  const rows = z.array(summary).safeParse(deliveries.filter((r) => r.deliveryLocation === "5288"));
  if (!rows.success) throw Error("Unrecognized Shakopee order. Check the delivery in DMP.");
  return {
    rows: rows.data.map((r) => ({ ...r, byOrder: true })),
    ...pagination(metadata.pagination, deliveries.length, page, expected),
  };
}
export function readDetail(data: unknown, row: z.infer<typeof summary>) {
  const result = detail.safeParse(data);
  if (!result.success) throw Error("Unrecognized STH item details. Check the delivery in DMP.");
  const {
    deliveryIdentifiers: ids,
    deliverySchedule: times,
    deliveryStatus,
    deliveryType,
    itemDetails,
  } = result.data;
  if (
    ids.reservationId !== row.reservationId ||
    ids.customerOrderNumber !== row.customerOrderNumber ||
    ids.workOrderNumber !== row.workOrder
  )
    throw Error("DMP returned a different reservation. Cancel and start a fresh STH sync.");
  return { status: deliveryStatus.status, service: deliveryType.deliveryType, items: itemDetails, ...times };
}
