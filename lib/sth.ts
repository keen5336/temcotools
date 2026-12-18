import { z } from "zod";
import { parseLookup } from "./dmp-core";
import { RelayError } from "./api-relay/model";
import type { PacingStats } from "./dmp-pacing";

export const sthOperations = {
  sth_by_date: {
    label: "Shakopee STH schedule",
    method: "GET",
    path: "/api/dmp/v3/dmp/deliveryInfo?searchType=scheduledDeliveryDate&searchTerm={date}&pageNumber={page}&pageSize=100&latestReservationsOnly=true&deliveryLocation=5288&deliveryType=SHIP_TO_HOME",
  },
  sth_delivery_details: {
    label: "STH detail",
    method: "GET",
    path: "/api/dmp/v1/dmp/deliveryDetails?workOrderNumber={workOrderNumber}&customerOrderNumber={customerOrderNumber}&reservationId={reservationId}",
  },
};
export type SthLookup =
  | { name: "sth_by_date"; input: { date: string; page: number } }
  | {
      name: "sth_delivery_details";
      input: { workOrderNumber: string; customerOrderNumber: string; reservationId: string };
    };
export type SthPlan = { dispatch: string; mode: "morning" | "date"; dates: string[] };
export function sthPlan(dispatch: unknown, mode: unknown, today: string): SthPlan {
  const date = parseLookup("date", dispatch)?.query;
  if (!date || (mode !== "morning" && mode !== "date"))
    throw new RelayError("Choose a valid STH date and sync type.");
  const yesterday = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10);
  return { dispatch: date, mode, dates: mode === "date" ? [date] : [...new Set([date, today, yesterday])] };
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
      quantity: z.number().nonnegative(),
    }),
  ),
});
export type SthDelivery = z.infer<typeof summary> & { detail?: ReturnType<typeof readDetail> };
export type SthRun = SthPlan & {
  id: string;
  mine: boolean;
  phase: string;
  started: string;
  finished: string | null;
  error: string;
  completed: number;
  total: number;
  orders: number;
  pacing: PacingStats;
};
export type SthReport = { run: SthRun; rows: SthDelivery[] };
export function readPage(data: unknown, day: string, page: number, expected?: number) {
  const result = schedule.safeParse(data);
  if (!result.success) throw Error("Unrecognized Shakopee STH schedule. Verify the connected site.");
  const { metadata, deliveries } = result.data;
  const p = metadata.pagination;
  // Requests start at 1, while response metadata starts at 0.
  if (
    metadata.filters.scheduledDeliveryDate !== day ||
    p.page !== page - 1 ||
    p.totalPages !== Math.ceil(p.totalRecords / 100) ||
    page > Math.max(1, p.totalPages) ||
    (expected !== undefined && p.totalRecords !== expected) ||
    deliveries.length !== Math.min(100, p.totalRecords - p.page * 100) ||
    deliveries.some((d) => d.scheduledDeliveryDate !== day)
  )
    throw Error("Schedule date, count or page changed. Cancel and start a fresh STH sync.");
  return { rows: deliveries, total: p.totalRecords, more: page < p.totalPages };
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
