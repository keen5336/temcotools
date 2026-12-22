import type { DailyReceiving } from "@/lib/daily-receiving";
import { WAREHOUSE_TIMEZONE } from "@/lib/pick-waves-manifest-core";

const clock = new Intl.DateTimeFormat("en-US", {
  timeZone: WAREHOUSE_TIMEZONE,
  hour: "numeric",
  minute: "2-digit",
});

function LegacyReceiving({ data, history }: Props) {
  const { expected, received, asOf, current, shipments } = data;
  return (
    <div className="space-y-2 text-sm">
      <div className="flex flex-wrap justify-between gap-x-3 gap-y-1">
        {expected > 0 && (
          <strong className="tabular-nums">
            {received} of {expected} units received
          </strong>
        )}
        <span className={current ? "text-xs text-base-content/70" : "text-xs font-medium text-warning"}>
          {asOf
            ? "WMS · " +
              (current
                ? ""
                : new Date(asOf).toLocaleDateString("en-US", {
                    timeZone: WAREHOUSE_TIMEZONE,
                    month: "short",
                    day: "numeric",
                  }) + " · ") +
              clock.format(new Date(asOf)) +
              " CT"
            : "Waiting for the first ASN sync"}
        </span>
      </div>
      {!!expected && (
        <>
          <progress
            className="progress progress-info h-2 w-full block"
            aria-label="Units received"
            max={expected}
            value={received}
          />
          <div className="divide-y divide-base-300 rounded-xl border border-base-300 px-3">
            {shipments.map((s) => (
              <div key={s.id} className="grid gap-1 py-2 sm:grid-cols-[1fr_auto] sm:items-center">
                <div className="min-w-0 break-words">
                  <b>{[s.carrier, s.trailer].filter(Boolean).join(" · ") || "Shipment " + s.id}</b>
                  <div className="text-xs text-base-content/70">
                    {s.bill ? "BOL " + s.bill : "ASN " + s.id}
                    {s.cancelled > 0 && " · " + s.cancelled + " canceled"}
                    {s.overages > 0 && " · " + s.overages + " extra"}
                  </div>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs">{s.status}</span>
                  <b className="tabular-nums">
                    {s.received} / {s.expected}
                  </b>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
      {!history && (
        <p className="text-xs text-base-content/70">
          {current ? "Based on today’s scheduled arrivals." : "Update WMS to confirm today’s arrivals."}{" "}
          Receiving can continue during Finals.
        </p>
      )}
    </div>
  );
}

type Props = { data: DailyReceiving; history?: boolean };

type Load = DailyReceiving["shipments"][number];
function label(s: Pick<Load, "shipper" | "trailer" | "id"> & { carrier?: string }) {
  return (
    [s.shipper, s.carrier !== s.shipper ? s.carrier : "", s.trailer].filter(Boolean).join(" · ") ||
    "ASN " + s.id
  );
}
function eta(day: string | null | undefined) {
  return day
    ? new Date(day + "T12:00:00Z").toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        timeZone: WAREHOUSE_TIMEZONE,
      })
    : "No ETA";
}

export default function Receiving({ data, history }: Props) {
  const { breakdown: b, asOf, shipments, received, expected, day } = data;
  if (!b) return <LegacyReceiving data={data} history={history} />;
  const pending = b.announced.reduce((sum, s) => sum + s.expected, 0);
  const preview = !b.auditAt;
  return (
    <div className="space-y-4 text-sm mt-2">
      <div className="text-xs text-base-content/75">
        {b.auditAt ? "First audit · " + clock.format(new Date(b.auditAt)) : "Preview · No audit baseline"}
        {asOf && " · WMS " + clock.format(new Date(asOf))} CT
      </div>
      <div className={"grid gap-2 tabular-nums " + (preview ? "grid-cols-2" : "grid-cols-3")}>
        {[
          [preview ? "Outstanding" : "Expected", preview ? expected : received + " / " + expected],
          ...(preview ? [] : [["Additional", b.additional]]),
          ["Total received", b.total],
        ].map(([title, value]) => (
          <div className="min-w-0 rounded-xl bg-base-200 p-2 sm:p-3" key={title}>
            <strong className="block text-base sm:text-xl">{value}</strong>
            <div className="text-xs text-base-content/80">{title}</div>
          </div>
        ))}
      </div>
      {preview && (
        <p>
          {history ? "No morning plan was saved." : "The first audit will set the expected units for today."}
        </p>
      )}
      <div>
        <div className="flex flex-wrap justify-between gap-1 items-baseline">
          <strong>{preview ? "Due or overdue" : "Morning plan"}</strong>
          {b.overdue > 0 && <span className="font-semibold">{b.overdue} overdue</span>}
        </div>
        {!preview && expected > 0 && (
          <progress
            className="progress progress-primary my-2 h-2 w-full block"
            aria-label="Expected units received"
            max={expected}
            value={received}
          />
        )}
        {!expected && (
          <p className="mt-1 text-base-content/70">
            {preview ? "No outstanding units due." : "No units were outstanding at audit start."}
          </p>
        )}
        <div className="divide-y divide-base-300">
          {shipments.map((s) => (
            <div key={s.id} className="flex justify-between items-start gap-3 py-2">
              <div className="min-w-0 break-words">
                <b>{label(s)}</b>
                <div className="text-xs text-base-content/75">
                  {s.bill ? "BOL " + s.bill : "ASN " + s.id} · {s.status}
                </div>
                <div
                  className={
                    "text-xs " +
                    (s.eta && s.eta < day && s.expected > s.received ? "font-bold" : "text-base-content/75")
                  }
                >
                  Due {eta(s.eta)}
                  {s.eta && s.eta < day && s.expected > s.received ? " · Overdue" : ""}
                </div>
              </div>
              <b className="tabular-nums whitespace-nowrap">
                {preview ? s.expected : s.received + " / " + s.expected}
              </b>
            </div>
          ))}
        </div>
      </div>
      {b.additional > 0 && (
        <details className="border-t border-base-300 pt-3">
          <summary className="cursor-pointer font-semibold">
            {preview ? "Receipts" : "Additional receipts"} · {b.additional} units
          </summary>
          {!preview && (
            <p className="text-xs mt-1 text-base-content/75">These count toward the daily total only.</p>
          )}
          {b.extraLoads.map((s) => (
            <div key={s.id ?? "no-asn"} className="flex justify-between gap-2 py-1">
              <span>
                {[s.shipper, s.trailer].filter(Boolean).join(" · ") || "ASN " + s.id}
                {s.eta && " · Due " + eta(s.eta)}
              </span>
              <b>{s.units}</b>
            </div>
          ))}
        </details>
      )}
      {pending > 0 && (
        <div className="border-t border-base-300 pt-3">
          <strong>New inbound freight · {pending} pending</strong>
          <p className="text-xs mt-1 text-base-content/75">
            First seen after the audit started. These units don’t affect the percentage.
          </p>
          {b.announced.map((s) => (
            <div key={s.id} className="flex justify-between gap-2 py-2">
              <div>
                <b>{label(s)}</b>
                <div className="text-xs text-base-content/75">
                  ASN {s.id} · {eta(s.eta)} · {s.status}
                </div>
              </div>
              <b>{s.expected}</b>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
