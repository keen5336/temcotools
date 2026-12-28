import { parseLookup } from "@/lib/dmp-core";
import { sthOrigin } from "@/lib/dmp-relay";
import type { ResultRow } from "@/lib/property-reviews";

type References = Pick<ResultRow, "kind" | "orderNumber" | "trackingNumber" | "sku" | "manifestReference">;

function LookupLink({ value, label, href }: { value: string; label: string; href?: string }) {
  if (!href) return <>{value}</>;
  return (
    <a
      className="link underline-offset-2 hover:text-primary print:no-underline"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={label + " (opens in a new tab)"}
      aria-label={label + " " + value + " (opens in a new tab)"}
    >
      {value}
      <span aria-hidden="true" className="text-xs ml-0.5 print:hidden">
        ↗
      </span>
    </a>
  );
}

function applianceUrl(type: "OrderNumber" | "MSNumber", input?: string) {
  if (!input) return;
  return "https://dmp.extapps.homedepot.com/?" + new URLSearchParams({ type, input });
}

export default function OrderReferences({ row }: { row: References }) {
  const { orderNumber, sku } = row;
  const trackingNumber = row.trackingNumber || row.manifestReference?.trackingNumber;
  const order = parseLookup("order", orderNumber)?.query;
  const tracking = parseLookup("msn", trackingNumber)?.query;
  const sth = row.kind === "STH" || row.manifestReference?.sth;
  const parent =
    sth && order
      ? sthOrigin +
        "/dmp/search?" +
        new URLSearchParams({
          searchType: "customerOrderNumber",
          searchTerm: order,
          page: "1",
          pageSize: "100",
        })
      : undefined;
  return (
    <div className="break-words">
      <div>
        {orderNumber && (
          <LookupLink
            value={orderNumber}
            label={sth ? "Ship to Home order" : "DMP order"}
            href={sth ? parent : applianceUrl("OrderNumber", order)}
          />
        )}
        {orderNumber && sku && " · "}
        {sku}
      </div>
      {trackingNumber && (
        <div>
          <span className="text-xs opacity-70">{sth ? "Work order" : "MSN"} </span>
          <LookupLink
            value={trackingNumber}
            label={sth ? "Open parent Ship to Home order for work order" : "DMP MSN"}
            href={sth ? parent : applianceUrl("MSNumber", tracking)}
          />
        </div>
      )}
    </div>
  );
}
