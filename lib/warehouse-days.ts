import { WAREHOUSE_TIMEZONE } from "./pick-waves-manifest-core";

export function offsetDay(day: string, days: number) {
  const date = new Date(day + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const localHour = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  hourCycle: "h23",
  timeZone: WAREHOUSE_TIMEZONE,
});

function midnight(day: string) {
  // 06:00 UTC is midnight or 1 am in Shakopee, before any DST transition.
  const probe = new Date(day + "T06:00:00Z");
  return new Date(+probe - Number(localHour.format(probe)) * 3600000);
}

export function warehouseDayRange(day: string) {
  return { gte: midnight(day), lt: midnight(offsetDay(day, 1)) };
}
