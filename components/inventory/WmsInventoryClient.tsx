"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { normalized } from "@/lib/scan-match";
import type { InventoryScan } from "@/lib/inventory-scan";
import ScannerCapture from "@/components/scanner/ScannerCapture";
import { usePropertyLabels } from "./PropertyLabels";
import { useReverseLabels } from "./ReverseLabels";
import { useExperience } from "@/components/ExperienceProvider";
import type { WmsInventoryBoard, WmsInventorySyncSummary } from "@/lib/wms-inventory";

type RelayConnection = {
  id: string;
  relayId?: string;
  ready: boolean;
  dmpUser: string | null;
};

function formatDateTime(iso: string) {
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function SerialDetails({ row }: { row: WmsInventoryBoard["items"][number] }) {
  const report = row.serialNumber;
  const asn = row.asn?.serialNumber;
  if (!report && !asn) return null;
  const conflict = report && asn && normalized(report) !== normalized(asn);
  return <div className="text-sm">
    <div className="font-mono">S/N {report || asn}</div>
    {conflict && <div className="font-semibold">Check serial · ASN shows {asn}</div>}
    {row.ignoredSerialSuffix && <div className="font-semibold">Check label · ignored suffix {row.ignoredSerialSuffix}</div>}
  </div>;
}

function AsnDetails({ row }: { row: WmsInventoryBoard["items"][number] }) {
  const a = row.asn;
  if (!a) return null;
  const conflict = (a.orderNumber && row.orderNumber && a.orderNumber.toUpperCase() !== row.orderNumber.toUpperCase()) ||
    (a.sku && row.sku && a.sku.toUpperCase() !== row.sku.toUpperCase());
  return <details className="text-xs mt-1 whitespace-normal min-w-44">
    <summary className="cursor-pointer text-primary">
      {row.asnOpen ? a.received ? "ASN · Received" : "ASN · Awaiting receipt" : "Past ASN"}
      {row.asnOpen && !a.received && a.eta && " · ETA " + a.eta}
      {conflict && <span className="text-error"> · Check order / SKU</span>}
    </summary>
    <div className="space-y-1 py-2">
      <p>Shipment {a.shipmentImportUid} · {a.shipmentStatus}</p>
      <p>{[a.shipperName || a.shipper, a.carrier, a.equipment, a.liveDrop].filter(Boolean).join(" · ")}</p>
      {a.billOfLading && <p>BOL {a.billOfLading}</p>}
      {a.sscc && <p>SSCC {a.sscc}</p>}
      <p>Truck ETA {a.eta || "unknown"}</p>
      <p>WMS appointment {a.appointmentDate || "unknown"}</p>
      <p>{a.status} {a.scanDate} {a.scanTime?.slice(0, 8)}</p>
      {conflict && <p>ASN order {a.orderNumber} · SKU {a.sku}</p>}
      {row.asnLastSeenAt && <p>Last seen in receiving {formatDateTime(row.asnLastSeenAt)}</p>}
    </div>
  </details>;
}

export default function WmsInventoryClient({ initialBoard }: { initialBoard: WmsInventoryBoard }) {
  const { mobile } = useExperience();
  return mobile ? <InventoryLookup initialBoard={initialBoard}/> : <DesktopInventory initialBoard={initialBoard}/>;
}

function DesktopInventory({ initialBoard }: { initialBoard: WmsInventoryBoard }) {
  const [board, setBoard] = useState<WmsInventoryBoard>(initialBoard);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [vendorFilter, setVendorFilter] = useState("ALL");
  const [asnFilter, setAsnFilter] = useState("all");
  const [pendingOnly, setPendingOnly] = useState(false);
  const [hideDelivered, setHideDelivered] = useState(true);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncSeconds, setSyncSeconds] = useState(0);
  const [wmsConnection, setWmsConnection] = useState<RelayConnection | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const firstLoadRef = useRef(true);

  const checkWmsRelay = useCallback(async () => {
    try {
      const res = await fetch("/api/api-relay/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        cache: "no-store",
      });
      if (!res.ok) return;
      const json = (await res.json()) as { connections?: RelayConnection[] };
      const conn = (json.connections || []).find((c) => c.relayId === "wms" && c.ready) ?? null;
      setWmsConnection(conn);
    } catch {
      // Ignore background relay check errors.
    }
  }, []);

  useEffect(() => {
    const initial = window.setTimeout(() => void checkWmsRelay(), 0);
    const onFocus = () => void checkWmsRelay();
    window.addEventListener("focus", onFocus);
    const interval = window.setInterval(() => void checkWmsRelay(), 20000);
    return () => {
      window.clearTimeout(initial);
      window.removeEventListener("focus", onFocus);
      window.clearInterval(interval);
    };
  }, [checkWmsRelay]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    if (!syncing) return;
    const timer = window.setInterval(() => setSyncSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(timer);
  }, [syncing]);

  const fetchBoard = useCallback(
    async (opts?: { nextPage?: number }) => {
      const targetPage = opts?.nextPage ?? page;
      setLoading(true);
      setError("");
      try {
        const sp = new URLSearchParams({
          search,
          status: statusFilter,
          vendor: vendorFilter,
          asn: asnFilter,
          pendingOnly: String(pendingOnly),
          hideDelivered: hideDelivered ? "true" : "false",
          page: String(targetPage),
          pageSize: "100",
        });
        const res = await fetch(`/api/wms-inventory?${sp.toString()}`, { cache: "no-store" });
        const json = (await res.json()) as { ok?: boolean; board?: WmsInventoryBoard; error?: string };
        if (!res.ok || !json.ok || !json.board) throw new Error(json.error || "Failed to load inventory.");
        setBoard(json.board);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load inventory.");
      } finally {
        setLoading(false);
      }
    },
    [asnFilter, hideDelivered, pendingOnly, page, search, statusFilter, vendorFilter],
  );

  useEffect(() => {
    if (firstLoadRef.current) {
      firstLoadRef.current = false;
      return;
    }
    void fetchBoard();
  }, [fetchBoard]);

  const labels = usePropertyLabels();
  const reverse = useReverseLabels(() => void fetchBoard());

  const asn = board.latestSync?.asnSummary;
  const handleUpdateFromWms = async () => {
    if (syncing || !wmsConnection) return;
    setSyncSeconds(0);
    setSyncing(true);
    setError("");
    setMessage("");
    try {
      const res = await fetch("/api/wms-inventory/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId: wmsConnection.id }),
      });
      const json = (await res.json()) as { ok?: boolean; sync?: WmsInventorySyncSummary; error?: string };
      if (!res.ok || !json.ok || !json.sync) throw new Error(json.error || `HTTP ${res.status}`);
      const s = json.sync;
      setMessage(
        `Updated inventory from WMS in ${(s.durationMs / 1000).toFixed(1)}s — ${s.uniqueLpns.toLocaleString()} LPNs (${s.insertedCount.toLocaleString()} new, ${s.updatedCount.toLocaleString()} updated, ${s.unchangedCount.toLocaleString()} unchanged).`,
      );
      setPage(1);
      await fetchBoard({ nextPage: 1 });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update inventory from WMS.");
    } finally {
      setSyncing(false);
    }
  };

  const handleUploadFile = async (file: File) => {
    if (syncing) return;
    setSyncSeconds(0);
    setSyncing(true);
    setError("");
    setMessage("");
    try {
      setUploading(true);
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/wms-inventory/upload", { method: "POST", body: form });
      const json = (await res.json()) as { ok?: boolean; sync?: WmsInventorySyncSummary; error?: string };
      if (!res.ok || !json.ok || !json.sync) throw new Error(json.error || `HTTP ${res.status}`);
      const s = json.sync;
      setMessage(
        `Loaded ${file.name} in ${(s.durationMs / 1000).toFixed(1)}s — ${s.uniqueLpns.toLocaleString()} LPNs (${s.insertedCount.toLocaleString()} new, ${s.updatedCount.toLocaleString()} updated, ${s.unchangedCount.toLocaleString()} unchanged).`,
      );
      setPage(1);
      await fetchBoard({ nextPage: 1 });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to upload LPN report.");
    } finally {
      setSyncing(false);
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  return (
    <div className="space-y-5">
      {labels.dialog}
      {reverse.dialog}
      {/* Top sync action bar */}
      <section className="card bg-base-100 shadow-sm border border-base-300">
        <div className="card-body p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span
                className={`inline-block w-2.5 h-2.5 rounded-full ${wmsConnection ? "bg-success" : "bg-base-300"}`}
                title={wmsConnection ? "WMS Relay connected" : "WMS Relay disconnected"}
              />
              <span className="text-sm font-medium">
                {wmsConnection
                  ? `WMS Connected${wmsConnection.dmpUser ? ` (${wmsConnection.dmpUser})` : ""}`
                  : "WMS Relay not connected"}
              </span>
            </div>
            {board.latestSync ? (
              <p className="text-xs text-base-content/70">
                Last updated {formatDateTime(board.latestSync.createdAt)}
                {board.latestSync.syncedBy ? ` by ${board.latestSync.syncedBy}` : ""} ·{" "}
                {board.latestSync.uniqueLpns.toLocaleString()} LPNs ({board.latestSync.insertedCount.toLocaleString()}{" "}
                new, {board.latestSync.updatedCount.toLocaleString()} updated)
              </p>
            ) : (
              <p className="text-xs text-base-content/70">
                Connect WMS to sync the LPN report and incoming shipments.
              </p>
            )}
            {asn && <p className="text-sm">
              {asn.shipments} open shipments · {asn.lpns} ASN units · {asn.lpns - asn.received} awaiting receipt · {asn.overlapping} also in the report · {asn.withSerial} with serials
            </p>}
            {board.latestSync && !asn && <p className="text-xs">Report only · Receiving data was not refreshed.</p>}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn btn-primary"
              disabled={!wmsConnection || syncing}
              onClick={() => void handleUpdateFromWms()}
            >
              {syncing ? (
                <>
                  <span className="loading loading-spinner loading-xs" />
                  {uploading ? "Importing report" : "Syncing LPN report and ASNs"}… ({syncSeconds}s)
                </>
              ) : (
                "Update Inventory"
              )}
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.xls"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleUploadFile(file);
              }}
            />
            <button
              type="button"
              className="btn btn-outline btn-sm"
              disabled={syncing}
              onClick={() => fileInputRef.current?.click()}
            >
              Upload .xlsx
            </button>
          </div>
        </div>
      </section>

      {error && (
        <div role="alert" className="alert alert-error">
          <span>{error}</span>
        </div>
      )}
      {message && (
        <div role="status" className="alert alert-success">
          <span>{message}</span>
        </div>
      )}

      {/* Summary stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="stat bg-base-100 rounded-box border border-base-300 py-3 px-4">
          <div className="stat-title text-xs">Active incl. inbound</div>
          <div className="stat-value text-2xl">{board.activeCount.toLocaleString()}</div>
        </div>
        <div className="stat bg-base-100 rounded-box border border-base-300 py-3 px-4">
          <div className="stat-title text-xs">Delivered</div>
          <div className="stat-value text-2xl text-base-content/70">{board.deliveredCount.toLocaleString()}</div>
        </div>
        <div className="stat bg-base-100 rounded-box border border-base-300 py-3 px-4">
          <div className="stat-title text-xs">Total Tracked LPNs</div>
          <div className="stat-value text-2xl">{board.totalAll.toLocaleString()}</div>
        </div>
        <div className="stat bg-base-100 rounded-box border border-base-300 py-3 px-4">
          <div className="stat-title text-xs">Filtered Results</div>
          <div className="stat-value text-2xl text-primary">{board.total.toLocaleString()}</div>
        </div>
      </div>

      {/* Inventory filters and actions */}
      <section className="card bg-base-100 shadow-sm border border-base-300">
        <div className="card-body p-4 space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            <label className="form-control flex-1 min-w-56">
              <span className="label-text text-xs mb-1">Search</span>
              <input
                type="text"
                className="input input-bordered input-sm w-full"
                placeholder="LPN, serial, order, SKU, BOL, tracking…"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
            </label>

            <label className="form-control">
              <span className="label-text text-xs mb-1">Receiving</span>
              <select className="select select-bordered select-sm" value={asnFilter}
                onChange={e => { setAsnFilter(e.target.value); setPage(1); }}>
                <option value="all">Current inventory</option>
                <option value="open">All open ASNs</option>
                <option value="pending">Awaiting receipt</option>
                <option value="received">Received on open ASNs</option>
                <option value="history">Past ASNs</option>
              </select>
            </label>
            <label className="form-control w-48">
              <span className="label-text text-xs mb-1">Status</span>
              <select
                className="select select-bordered select-sm"
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
              >
                <option value="ALL">{hideDelivered ? "All Active Statuses" : "All Statuses"}</option>
                {board.statusCounts.map((sc) => (
                  <option key={sc.status} value={sc.status}>
                    {sc.status} ({sc.count.toLocaleString()})
                  </option>
                ))}
              </select>
            </label>

            <label className="form-control w-36">
              <span className="label-text text-xs mb-1">Vendor</span>
              <select
                className="select select-bordered select-sm"
                value={vendorFilter}
                onChange={(e) => {
                  setVendorFilter(e.target.value);
                  setPage(1);
                }}
              >
                <option value="ALL">All Vendors</option>
                {board.vendors.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            </label>

            <label className="label cursor-pointer gap-2 py-1">
              <input
                type="checkbox"
                className="checkbox checkbox-sm checkbox-primary"
                checked={hideDelivered}
                disabled={statusFilter !== "ALL"}
                onChange={(e) => {
                  setHideDelivered(e.target.checked);
                  setPage(1);
                }}
              />
              <span className="label-text text-sm">Hide Delivered</span>
            </label>
            <label className="label cursor-pointer gap-2 py-1">
              <input type="checkbox" className="checkbox checkbox-sm checkbox-primary" checked={pendingOnly}
                onChange={e => { setPendingOnly(e.target.checked); setPage(1); }}/>
              <span className="label-text text-sm">Awaiting LPN report</span>
            </label>

            <button
              type="button"
              className="btn btn-sm btn-outline"
              disabled={loading}
              onClick={() => void fetchBoard()}
            >
              {loading ? <span className="loading loading-spinner loading-xs" /> : "Refresh"}
            </button>
          </div>

          {reverse.bar}
          <div className="overflow-x-auto max-h-[65vh]">
            <table className="table table-xs table-pin-rows">
              <thead>
                <tr>
                  <th>{reverse.checkbox(board.items, "Select this page")}</th>
                  <th>LPN</th>
                  <th>Status</th>
                  <th>Order Number</th>
                  <th>Tracking Number</th>
                  <th>Vendor</th>
                  <th>Received Date</th>
                  <th>SKU</th>
                  <th>Description</th>
                  <th className="sticky right-0 bg-base-100">Actions</th>
                </tr>
              </thead>
              <tbody>
                {board.items.map((row) => (
                  <tr key={row.lpn} className={reverse.has(row) ? "bg-primary/10" : ""}>
                    <td>{reverse.checkbox([row], "Select " + row.lpn)}</td>
                    <td className="whitespace-nowrap">
                      <strong className="font-mono">{row.lpn}</strong>
                      <SerialDetails row={row}/>
                      <AsnDetails row={row}/>
                      {reverse.note(row)}
                      {row.supplement && <div className={row.supplement.conflict ? "text-error" : "text-base-content/70"}>
                        {row.supplement.source} · {row.supplement.pending ? "Awaiting report" : row.supplement.conflict
                          ? "Report differs from " + row.supplement.order + " / " + row.supplement.sku : "In report"}
                      </div>}
                    </td>
                    <td className="whitespace-nowrap">
                      <span
                        className={`badge badge-xs ${
                          row.status.toLowerCase() === "delivered"
                            ? "badge-ghost"
                            : row.status.toLowerCase() === "placing"
                              ? "badge-info"
                              : row.status.toLowerCase() === "pick wait"
                                ? "badge-warning"
                                : row.status.toLowerCase() === "loading" || row.status.toLowerCase() === "delivering"
                                  ? "badge-success"
                                  : "badge-neutral"
                        }`}
                      >
                        {row.status || "—"}
                      </span>
                    </td>
                    <td className="font-mono whitespace-nowrap">{row.orderNumber || "—"}</td>
                    <td className="font-mono text-xs whitespace-nowrap">{row.trackingNumber || "—"}</td>
                    <td className="font-mono whitespace-nowrap">{row.vendor || "—"}</td>
                    <td className="font-mono whitespace-nowrap">{row.receivedDate || "—"}</td>
                    <td className="font-mono whitespace-nowrap">{row.sku || "—"}</td>
                    <td className="max-w-[360px] truncate" title={row.description}>
                      {row.description || "—"}
                    </td>
                    <td className="sticky right-0 bg-base-100"><div className="flex flex-wrap gap-1">{labels.button(row.lpn)}{reverse.action(row)}</div></td>
                  </tr>
                ))}
                {board.items.length === 0 && (
                  <tr>
                    <td colSpan={10} className="text-center py-8 text-base-content/60">
                      {board.totalAll === 0
                        ? "No inventory loaded yet. Connect WMS and click Update Inventory above."
                        : "No LPNs match the current filters."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          {board.total > 0 && (
            <div className="flex items-center justify-between text-xs text-base-content/70 pt-2">
              <span>
                Page {board.page} of {board.pageCount} ({board.total.toLocaleString()} matching LPNs)
              </span>
              <div className="join">
                <button
                  type="button"
                  className="join-item btn btn-xs"
                  disabled={loading || board.page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  Prev
                </button>
                <button
                  type="button"
                  className="join-item btn btn-xs"
                  disabled={loading || board.page >= board.pageCount}
                  onClick={() => setPage((p) => Math.min(board.pageCount, p + 1))}
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

// Read the saved inventory only. Live sync and spreadsheet imports stay on Desktop.
function InventoryLookup({ initialBoard }: { initialBoard: WmsInventoryBoard }) {
  const [input, setInput] = useState("");
  const [results, setResults] = useState<WmsInventoryBoard | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  async function search(page: number, value = input) {
    if (!value.trim()) return;
    setLoading(true);
    setError("");
    setResults(null);
    try {
      const params = new URLSearchParams({ search: value.trim(), hideDelivered: "false", page: String(page), pageSize: "20" });
      const res = await fetch("/api/wms-inventory?" + params, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok || !data.ok || !data.board) throw new Error(data.error || "Lookup failed.");
      setResults(data.board);
      if (field.current === document.activeElement) field.current?.select();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to search inventory.");
    } finally { setLoading(false); }
  }
  async function lookupLabel(values: string[], signal: AbortSignal) {
    setResults(null);
    setInput("");
    setError("");
    if (!values.length) return [];
    const response = await fetch("/api/wms-inventory/scan", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ values }), signal, cache: "no-store",
    });
    const data: InventoryScan & { error?: string } = await response.json();
    if (!response.ok || !Array.isArray(data.choices)) throw Error(data.error || "Inventory lookup failed.");
    if (data.choices.length === 1 && !signal.aborted) {
      if (!data.board || data.board.items.length !== 1) throw Error("Inventory changed. Read the label again.");
      setInput(data.choices[0].value);
      setResults(data.board);
    }
    return data.choices;
  }
  const labels = usePropertyLabels();
  const reverse = useReverseLabels(() => { if (results) void search(results.page); });
  const sync = (results ?? initialBoard).latestSync;
  return <section className="space-y-4">
    <div><h1 className="text-2xl font-bold">Inventory Lookup</h1>
      <p className="text-sm text-base-content/70">{sync ? "Last synced " + formatDateTime(sync.createdAt) : "No inventory sync yet"}</p></div>
    <form onSubmit={e => { e.preventDefault(); void search(1); }} className="flex gap-2">
      <input className="input min-w-0 flex-1" type="search" aria-label="LPN, serial, order or SKU" placeholder="LPN, serial, order or SKU"
        ref={field} value={input} readOnly={loading} onChange={e => { setInput(e.target.value); setResults(null); setError(""); }}/>
      <button className="btn btn-primary" disabled={!input.trim() || loading}>{loading ? "Finding…" : "Find"}</button>
    </form>
    <ScannerCapture enabled={!labels.opened} lookupLabel={lookupLabel} title="Inventory lookup" startLabel="Scan a label" action="Find"
      description="Scan an LPN or use the camera to read a serial number, MSN or order."
      manualPlaceholder="LPN, serial, MSN or order" count={results?.total || 0} countLabel="results"
      onScan={async value => { setInput(value); await search(1, value); }}
      feedback={error ? { tone: "error", title: error } : results ? { tone: results.total ? "success" : "warning",
        title: results.total === 1 ? "Item found" : results.total ? "Inventory matches" : "No match", value: results.total === 1 && input === results.items[0]?.lpn ? undefined : input } : null}
      result={results?.items.map(row => <div key={row.lpn} className="border-b border-slate-600 py-2 break-words">
        <strong>{row.lpn} · {row.status}</strong><p>{row.sku} · {row.orderNumber}</p>
        <SerialDetails row={row}/><p>{row.description}</p>
        {labels.button(row.lpn)}
      </div>)} />
    {error && <p role="alert">{error}</p>}
    {labels.dialog}
    {reverse.dialog}
    {reverse.bar}
    {results && <>
      <p className="text-sm" role="status">{results.total} matching LPNs</p>
      {results.items.map(row => <article key={row.lpn} className="space-y-1 rounded-xl border border-base-300 bg-base-100 p-3 text-sm break-words">
        <div className="flex flex-wrap justify-between items-center gap-1"><strong className="break-all">{row.lpn}</strong>
          <span className="badge badge-neutral">{row.status}</span></div>
        <p>{row.description}</p><p>Order {row.orderNumber || "—"} · SKU {row.sku || "—"}</p>
        <p>{[row.vendor, row.trackingNumber, row.receivedDate].filter(Boolean).join(" · ")}</p>
        <SerialDetails row={row}/>
        <AsnDetails row={row}/>
        {row.supplement && <p className="font-semibold">{row.supplement.conflict ? "Inventory conflict" : row.supplement.pending ? "Awaiting report" : "In report"}</p>}
        {labels.button(row.lpn)}
        {reverse.note(row)}
        <div className="flex items-center justify-between gap-2 pt-2">
          <label className="flex gap-2 items-center">{reverse.checkbox([row], "Select " + row.lpn)} Select</label>
          {reverse.action(row)}
        </div>
      </article>)}
      {results.pageCount > 1 && <div className="flex justify-between items-center">
        <button className="btn" disabled={results.page <= 1} onClick={() => void search(results.page - 1)}>Previous</button>
        {results.page} / {results.pageCount}
        <button className="btn" disabled={results.page >= results.pageCount} onClick={() => void search(results.page + 1)}>Next</button>
      </div>}
    </>}
  </section>;
}
