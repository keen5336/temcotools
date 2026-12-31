"use client";

import PutAwayBarcodes from "./PutAwayBarcodes";
import { putAwayList } from "@/lib/lpn-put-away";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useApiRelays } from "@/components/api-relay/ApiRelayProvider";
import {
  LPN_REPORT_COLUMNS as REQUIRED_COLUMNS,
  findLpnColumn as findColumn,
  lpnValueToString as valueToString,
  lpnInputDate as parseDateLike,
  type LpnSourceRow as SourceRow,
} from "@/lib/lpn-report";
import { loadLpnSpreadsheetParser, parseLpnWorkbook as parseWorkbook } from "@/lib/lpn-workbook";
import type { LpnPutAwayInventoryData, WmsInventorySyncSummary } from "@/lib/wms-inventory";

type SourceMode = "inventory" | "upload";

type PutAwayRow = {
  status: string;
  stagingRoute?: string;
  lpn: string;
  sku: string;
  vendor: string;
  customerName: string;
  orderNumber: string;
  description: string;
};

function escapeCsvCell(value: string) {
  if (!/[",\n\r]/.test(value)) return value;
  return `"${value.replace(/"/g, '""')}"`;
}

function downloadCsv(rows: PutAwayRow[], dateValue: string) {
  const headers = ["LPN", "Vendor", "Customer Name", "Order Number", "Description"];
  const body = rows.map((row) =>
    [row.lpn, row.vendor, row.customerName, row.orderNumber, row.description].map(escapeCsvCell).join(","),
  );
  const blob = new Blob([[headers.join(","), ...body].join("\n")], {
    type: "text/csv;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `lpn-put-away-${dateValue}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

function formatDateTime(value: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short" }).format(
    new Date(value),
  );
}

export default function LpnPutAwayClient({
  initialInventory,
}: {
  initialInventory: LpnPutAwayInventoryData;
}) {
  const api = useApiRelays();
  const [sourceMode, setSourceMode] = useState<SourceMode>("inventory");
  const [selectedDate, setSelectedDate] = useState(initialInventory.selectedDate);

  const [dispatchOverride, setDispatchOverride] = useState("");
  const [showStaging, setShowStaging] = useState(false);
  const [barcodes, setBarcodes] = useState(false);
  const request = useRef(0);
  const fileRequest = useRef(0);

  // Inventory Manager mode state
  const [inventoryData, setInventoryData] = useState<LpnPutAwayInventoryData>(initialInventory);
  const [loadingInventory, setLoadingInventory] = useState(false);
  const [inventoryError, setInventoryError] = useState("");
  const [syncingInventory, setSyncingInventory] = useState(false);
  const [syncSeconds, setSyncSeconds] = useState(0);
  const [syncMessage, setSyncMessage] = useState("");

  // Upload Spreadsheet mode state
  const [xlsxLoaded, setXlsxLoaded] = useState(false);
  const [xlsxLoadError, setXlsxLoadError] = useState("");
  const [rows, setRows] = useState<SourceRow[]>([]);
  const [fileName, setFileName] = useState("");
  const [fileError, setFileError] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [copyStatus, setCopyStatus] = useState("");

  const wmsConnection = useMemo(
    () => api.status?.connections.find((c) => c.relayId === "wms" && c.ready) ?? null,
    [api.status],
  );
  const wmsConnected = Boolean(wmsConnection);

  useEffect(() => {
    if (sourceMode !== "upload" || xlsxLoaded) return;
    void loadLpnSpreadsheetParser()
      .then(() => setXlsxLoaded(true))
      .catch((error: unknown) => {
        setXlsxLoadError(error instanceof Error ? error.message : "Unable to load the spreadsheet parser.");
      });
  }, [sourceMode, xlsxLoaded]);

  useEffect(() => {
    if (!syncingInventory) return;
    const timer = window.setInterval(() => setSyncSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(timer);
  }, [syncingInventory]);

  const fetchInventoryForDate = useCallback(async (dateValue: string, override: string) => {
    const id = ++request.current;
    setBarcodes(false);
    setCopyStatus("");
    if (!dateValue) {
      setLoadingInventory(false);
      return;
    }
    setLoadingInventory(true);
    setInventoryError("");
    try {
      const params = new URLSearchParams({ date: dateValue });
      if (override) params.set("dispatchDate", override);
      const res = await fetch(`/api/lpn-put-away?${params}`, {
        cache: "no-store",
      });
      const json = (await res.json()) as {
        ok?: boolean;
        data?: LpnPutAwayInventoryData;
        error?: string;
      };
      if (!res.ok || !json.ok || !json.data) {
        throw new Error(json.error || "Unable to load received LPNs from Inventory Manager.");
      }
      if (id === request.current) setInventoryData(json.data);
    } catch (err) {
      if (id === request.current)
        setInventoryError(
          err instanceof Error ? err.message : "Unable to load received LPNs from Inventory Manager.",
        );
    } finally {
      if (id === request.current) setLoadingInventory(false);
    }
  }, []);

  async function handleUpdateInventory() {
    if (!wmsConnection || syncingInventory) return;
    setBarcodes(false);
    setSyncSeconds(0);
    setSyncingInventory(true);
    setInventoryError("");
    setSyncMessage("");
    setCopyStatus("");
    try {
      const res = await fetch("/api/wms-inventory/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId: wmsConnection.id }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        sync?: WmsInventorySyncSummary;
        error?: string;
      };
      if (!res.ok || !json.ok || !json.sync) {
        throw new Error(json.error || "Failed to update WMS Inventory.");
      }
      const s = json.sync;
      setSyncMessage(
        `Inventory updated (${s.uniqueLpns.toLocaleString()} LPNs · +${s.insertedCount} new · ${s.updatedCount} updated in ${(s.durationMs / 1000).toFixed(1)}s).`,
      );
      await fetchInventoryForDate(selectedDate, dispatchOverride);
    } catch (err) {
      setInventoryError(err instanceof Error ? err.message : "Failed to update WMS Inventory.");
    } finally {
      setSyncingInventory(false);
    }
  }

  function handleDateChange(nextDate: string) {
    setSelectedDate(nextDate);
    setDispatchOverride("");
    setShowStaging(false);
    void fetchInventoryForDate(nextDate, "");
  }

  function changeDispatch(day: string) {
    setDispatchOverride(day);
    setShowStaging(false);
    void fetchInventoryForDate(selectedDate, day);
  }

  function handleModeSwitch(nextMode: SourceMode) {
    setBarcodes(false);
    setSourceMode(nextMode);
    setCopyStatus("");
    if (nextMode === "inventory" && selectedDate && inventoryData.selectedDate !== selectedDate) {
      void fetchInventoryForDate(selectedDate, dispatchOverride);
    }
  }

  // Upload spreadsheet parsing
  const columns = useMemo(() => {
    const first = rows[0];
    return {
      lpn: findColumn(first, "LPN"),
      status: findColumn(first, "Status"),
      sku: findColumn(first, "SKU"),
      orderNumber: findColumn(first, "Order Number"),
      vendor: findColumn(first, "Vendor"),
      receivedDate: findColumn(first, "Received Date"),
      description: findColumn(first, "Description"),
      customerName: findColumn(first, "Deliver to:"),
    };
  }, [rows]);

  const missingColumns = useMemo(() => {
    if (rows.length === 0) return [];
    return REQUIRED_COLUMNS.filter((column) => !findColumn(rows[0], column));
  }, [rows]);

  const uploadResults = useMemo<PutAwayRow[]>(() => {
    const { lpn, status, sku, orderNumber, vendor, receivedDate, description, customerName } = columns;
    if (
      missingColumns.length ||
      !lpn ||
      !status ||
      !orderNumber ||
      !vendor ||
      !receivedDate ||
      !description ||
      !customerName
    ) {
      return [];
    }
    return rows
      .filter((row) => parseDateLike(row[receivedDate]) === selectedDate)
      .map((row) => ({
        lpn: valueToString(row[lpn]),
        status: valueToString(row[status]),
        sku: sku ? valueToString(row[sku]) : "",
        vendor: valueToString(row[vendor]),
        customerName: valueToString(row[customerName]),
        orderNumber: valueToString(row[orderNumber]),
        description: valueToString(row[description]),
      }));
  }, [columns, rows, selectedDate, missingColumns]);

  const current =
    !!selectedDate && !loadingInventory && !syncingInventory && inventoryData.selectedDate === selectedDate &&
    (dispatchOverride ? inventoryData.dispatchDate === dispatchOverride : inventoryData.dispatchSource !== "manual");

  const list = useMemo(() => {
    if (sourceMode === "inventory") return inventoryData;
    const known = new Map([...inventoryData.rows, ...inventoryData.stagingRows].map(r => [r.lpn.toUpperCase(), r]));
    const receipts = uploadResults.map((r) => {
      const match = known.get(r.lpn.toUpperCase());
      return { ...r, sku: r.sku || (match?.orderNumber === r.orderNumber ? match.sku : "") };
    });
    return putAwayList(receipts, inventoryData.manifest?.items ?? []);
  }, [inventoryData, sourceMode, uploadResults]);
  const results = useMemo<PutAwayRow[]>(() => {
    if (!current) return [];
    return showStaging ? [...list.rows, ...list.stagingRows] : list.rows;
  }, [current, list, showStaging]);

  const lpnList = useMemo(
    () =>
      results
        .map((row) => row.lpn)
        .filter(Boolean)
        .join("\n"),
    [results],
  );

  function readFile(file: File) {
    const id = ++fileRequest.current;
    setBarcodes(false);
    setRows([]);
    setFileName(file.name);
    setFileError("");
    setCopyStatus("");

    const reader = new FileReader();
    reader.onload = (event) => {
      if (id !== fileRequest.current) return;
      try {
        const buffer = event.target?.result;
        if (!(buffer instanceof ArrayBuffer)) {
          throw new Error("Unable to read the selected file.");
        }
        const parsed = parseWorkbook(buffer);
        setRows(parsed);
      } catch (error) {
        setRows([]);
        setFileError(
          error instanceof Error
            ? error.message
            : "Failed to parse file. Make sure it is a valid .xlsx workbook.",
        );
      }
    };
    reader.onerror = () => {
      if (id !== fileRequest.current) return;
      setRows([]);
      setFileError("Unable to read the selected file.");
    };
    reader.readAsArrayBuffer(file);
  }

  function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (file) readFile(file);
  }

  async function handleCopyLpns() {
    if (!lpnList) return;
    await navigator.clipboard.writeText(lpnList);
    setCopyStatus(`Copied ${results.length} LPNs`);
  }

  const hasUploadRows = rows.length > 0;
  const canUseWorkbook = hasUploadRows && missingColumns.length === 0;
  const inventoryStale =
    sourceMode === "inventory" && (!inventoryData.latestSync || !inventoryData.latestSync.isFreshToday);
  const missingCustomerNames =
    sourceMode === "inventory" &&
    inventoryData.rows.length > 0 &&
    inventoryData.rows.every((r) => !r.customerName);

  return (
    <div className="space-y-4 print:space-y-0">
      <div className="space-y-4 print:hidden">
        {inventoryStale && (
          <div
            role="status"
            className="alert alert-warning text-sm flex flex-wrap items-center justify-between gap-2"
          >
            <span>
              {inventoryData.latestSync
                ? `WMS Inventory was last updated ${formatDateTime(inventoryData.latestSync.createdAt)} (not today, ${inventoryData.todayWarehouseDate}). Click Update Inventory for the latest received LPNs.`
                : "WMS Inventory has not been synced yet. Click Update Inventory or switch to Upload Spreadsheet."}
            </span>
            {wmsConnected && (
              <button
                type="button"
                className="btn btn-sm btn-warning"
                disabled={syncingInventory}
                onClick={() => void handleUpdateInventory()}
              >
                {syncingInventory ? `Updating… ${syncSeconds}s` : "Update Inventory"}
              </button>
            )}
          </div>
        )}

        {syncMessage && (
          <div role="status" className="alert alert-success text-sm">
            <span>{syncMessage}</span>
          </div>
        )}

        {inventoryError && (
          <div role="alert" className="alert alert-error text-sm">
            <span>{inventoryError}</span>
          </div>
        )}

        {missingCustomerNames && (
          <div className="alert alert-info text-xs py-2">
            <span>
              Customer Name (<code>Deliver to:</code>) was just added to Inventory Manager — click{" "}
              <strong>Update Inventory</strong> once to backfill Customer Names for existing LPNs.
            </span>
          </div>
        )}
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-[21rem_minmax(0,1fr)] gap-6 items-start print:block">
        <aside className="print:hidden card bg-base-100 border border-base-200 shadow-sm">
          <div className="card-body gap-5">
            {/* Source Switcher */}
            <div>
              <span className="label-text text-xs font-medium block mb-1.5">Data Source</span>
              <div className="join w-full">
                <button
                  type="button"
                  className={`btn btn-sm join-item flex-1 ${sourceMode === "inventory" ? "btn-primary" : "btn-outline"}`}
                  onClick={() => handleModeSwitch("inventory")}
                >
                  Inventory
                </button>
                <button
                  type="button"
                  className={`btn btn-sm join-item flex-1 ${sourceMode === "upload" ? "btn-primary" : "btn-outline"}`}
                  onClick={() => handleModeSwitch("upload")}
                >
                  Upload File
                </button>
              </div>
            </div>

            <div className="form-control">
              <label className="label pt-0" htmlFor="received-date">
                <span className="label-text font-medium">Received Date</span>
              </label>
              <input
                id="received-date"
                type="date"
                className="input input-bordered"
                value={selectedDate}
                disabled={syncingInventory}
                onChange={(event) => handleDateChange(event.target.value)}
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label htmlFor="dispatch-date" className="font-medium">Dispatch Date</label>
                {dispatchOverride && (
                  <button className="link text-sm" disabled={syncingInventory} onClick={() => changeDispatch("")}>
                    Use automatic date
                  </button>
                )}
              </div>
              <input id="dispatch-date" type="date" className="input input-bordered w-full"
                min={selectedDate} disabled={!selectedDate || syncingInventory}
                value={dispatchOverride || (inventoryData.selectedDate === selectedDate ? inventoryData.dispatchDate : "")}
                onChange={e => changeDispatch(e.target.value)} />
              {current && (
                <p className="text-xs text-base-content/75">
                  {{ audit: "Morning audit", calendar: "Next dispatch day", manual: "Manual date" }[inventoryData.dispatchSource]}
                  {inventoryData.manifest && ` · Manifest rev. ${inventoryData.manifest.revision}`}
                </p>
              )}
              {current && !inventoryData.manifest && (
                <p role="status" className="text-xs rounded-lg bg-warning/15 p-2">
                  No manifest for {inventoryData.dispatchDate}. Only WMS status is filtering the list.
                  Check the dispatch date before generating barcodes.
                </p>
              )}
              <label className="flex items-center gap-2 cursor-pointer font-medium">
                <input type="checkbox" className="checkbox checkbox-primary checkbox-sm"
                  checked={showStaging}
                  onChange={(e) => {
                    setShowStaging(e.target.checked);
                    setBarcodes(false);
                    setCopyStatus("");
                  }}
                />
                Include staging and shipping
              </label>
              {showStaging && <p className="text-xs">Barcodes, copy and CSV include staging and shipping.</p>}
              {current && inventoryData.manifest && results.some((row) => !row.sku && !row.stagingRoute) && (
                <p className="text-xs">
                  Placing rows without a SKU stay visible unless the manifest lists their LPN.
                </p>
              )}
            </div>

            <div className="space-y-2">
              {!barcodes && (
                <button
                  type="button"
                  className="btn btn-primary w-full"
                  disabled={!results.length}
                  onClick={() => setBarcodes(true)}
                >
                  Generate Barcodes · {results.length}
                </button>
              )}
              <div className="flex gap-2">
                <button
                  type="button"
                  className="btn btn-sm btn-outline flex-1"
                  onClick={() => void handleCopyLpns()}
                  disabled={!results.length}
                >
                  Copy LPNs
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-outline flex-1"
                  onClick={() => downloadCsv(results, selectedDate)}
                  disabled={!results.length}
                >
                  CSV
                </button>
              </div>
              {copyStatus && <p className="text-xs text-success text-center">{copyStatus}</p>}
            </div>

            {sourceMode === "inventory" ? (
              <div className="space-y-4">
                <div className="rounded-lg border border-base-300 bg-base-200/50 p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold uppercase tracking-wide text-base-content/70">
                      WMS Inventory
                    </span>
                    <span
                      className={`badge badge-xs ${
                        inventoryData.latestSync?.isFreshToday
                          ? "badge-success"
                          : inventoryData.latestSync
                            ? "badge-warning"
                            : "badge-ghost"
                      }`}
                    >
                      {inventoryData.latestSync?.isFreshToday
                        ? "Updated Today"
                        : inventoryData.latestSync
                          ? "Needs Refresh"
                          : "Empty"}
                    </span>
                  </div>

                  {inventoryData.latestSync ? (
                    <div className="text-xs text-base-content/70 space-y-0.5">
                      <div>
                        <strong>{inventoryData.latestSync.uniqueLpns.toLocaleString()}</strong> total LPNs
                      </div>
                      <div>
                        Last sync: {formatDateTime(inventoryData.latestSync.createdAt)}
                        {inventoryData.latestSync.syncedBy ? ` · ${inventoryData.latestSync.syncedBy}` : ""}
                      </div>
                    </div>
                  ) : (
                    <div className="text-xs text-base-content/65">No WMS Inventory sync recorded yet.</div>
                  )}

                  <button
                    type="button"
                    className="btn btn-outline btn-sm w-full"
                    disabled={!wmsConnected || syncingInventory}
                    onClick={() => void handleUpdateInventory()}
                  >
                    {syncingInventory ? (
                      <>
                        <span className="loading loading-spinner loading-xs" />
                        Updating Inventory… {syncSeconds}s
                      </>
                    ) : (
                      "Update Inventory from WMS"
                    )}
                  </button>

                  {!wmsConnected && (
                    <p className="text-[11px] text-base-content/60">
                      Connect WMS via <strong>Connect Temco</strong> to pull live, or open{" "}
                      <Link href="/tools/inventory" className="link link-primary">
                        Inventory Manager
                      </Link>
                      .
                    </p>
                  )}
                </div>

                {inventoryData.availableDates.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-base-content/70">
                      Receipt dates before filtering ({inventoryData.availableDates.length})
                    </div>
                    <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto">
                      {inventoryData.availableDates.map((d) => (
                        <button
                          key={d.date}
                          disabled={syncingInventory}
                          type="button"
                          className={`btn btn-xs ${
                            selectedDate === d.date ? "btn-primary" : "btn-ghost border border-base-300"
                          }`}
                          onClick={() => handleDateChange(d.date)}
                        >
                          {d.date} ({d.count})
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <div
                  className={`rounded-lg border border-dashed p-5 text-center transition ${
                    isDragging ? "border-primary bg-primary/10" : "border-base-300 bg-base-200/50"
                  }`}
                  onDragOver={(event) => {
                    event.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={(event) => {
                    event.preventDefault();
                    setIsDragging(false);
                    const file = event.dataTransfer.files[0];
                    if (file) readFile(file);
                  }}
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".xlsx,.xls"
                    className="hidden"
                    onChange={handleFileChange}
                    disabled={!xlsxLoaded}
                  />
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={!xlsxLoaded}
                  >
                    Upload Spreadsheet
                  </button>
                  <p className="text-xs text-base-content/60 mt-3">Drag and drop the LPN report here.</p>
                </div>

                {xlsxLoadError && <div className="alert alert-error text-sm">{xlsxLoadError}</div>}
                {!xlsxLoaded && !xlsxLoadError && (
                  <div className="flex items-center gap-2 text-sm text-base-content/60">
                    <span className="loading loading-spinner loading-xs" />
                    Loading spreadsheet parser
                  </div>
                )}
                {fileError && <div className="alert alert-error text-sm">{fileError}</div>}
                {hasUploadRows && (
                  <div className="text-sm text-base-content/70">
                    <div className="font-medium text-base-content truncate">{fileName}</div>
                    <div>{rows.length.toLocaleString()} source rows loaded</div>
                  </div>
                )}
                {missingColumns.length > 0 && (
                  <div className="alert alert-warning text-sm">
                    Missing columns: {missingColumns.join(", ")}
                  </div>
                )}
              </div>
            )}
          </div>
        </aside>

        <section className="min-w-0">
          {current && (sourceMode === "inventory" || canUseWorkbook) && (
            <div className="mb-4 print:hidden" role="status">
              <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-xl border border-base-300 p-4">
                {[
                  ["Received", list.counts.received],
                  ["Staging / shipping", list.counts.staging],
                  ["Already put away", list.counts.putAway],
                  ["Remaining", list.counts.remaining],
                ].map(([label, count]) => (
                  <div key={label}>
                    <dt className="text-xs text-base-content/70">{label}</dt>
                    <dd className={`text-2xl tabular-nums font-semibold ${label === "Remaining" ? "text-primary" : ""}`}>{count}</dd>
                  </div>
                ))}
              </dl>
              {list.counts.other > 0 && (
                <p className="text-sm mt-2">{list.counts.other} excluded with other or conflicting WMS statuses.</p>
              )}
            </div>
          )}
          {sourceMode === "upload" && !hasUploadRows ? (
            <div className="flex items-center justify-center min-h-72 border border-dashed border-base-300 rounded-lg text-base-content/50 text-sm">
              Filtered LPNs will appear here
            </div>
          ) : sourceMode === "upload" && !canUseWorkbook ? (
            <div className="flex items-center justify-center min-h-72 border border-dashed border-warning rounded-lg text-warning text-sm px-4 text-center">
              The workbook loaded, but the expected report columns were not found.
            </div>
          ) : loadingInventory || syncingInventory ? (
            <div className="flex items-center justify-center gap-2 min-h-72 border border-dashed border-base-300 rounded-lg text-base-content/60 text-sm">
              <span className="loading loading-spinner loading-sm" />
              Loading received LPNs for {selectedDate}…
            </div>
          ) : !current ? (
            <p>Check the received and dispatch dates to load the list.</p>
          ) : !results.length && list.counts.received > 0 ? (
            <div className="rounded-xl border border-base-300 p-6 text-center">
              No LPNs remaining for put-away on {selectedDate}.
            </div>
          ) : results.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 min-h-72 border border-dashed border-base-300 rounded-lg text-base-content/50 text-sm px-4 text-center">
              <span>No LPNs received on {selectedDate}.</span>
              {sourceMode === "inventory" && inventoryData.availableDates.length > 0 && (
                <button
                  type="button"
                  className="btn btn-xs btn-outline"
                  onClick={() => handleDateChange(inventoryData.availableDates[0].date)}
                >
                  Jump to {inventoryData.availableDates[0].date} ({inventoryData.availableDates[0].count}{" "}
                  received)
                </button>
              )}
            </div>
          ) : barcodes ? (
            <PutAwayBarcodes rows={results} day={selectedDate} back={() => setBarcodes(false)} />
          ) : (
            <div className="overflow-x-auto bg-base-100 border border-base-200 rounded-lg shadow-sm">
              <table className="table table-sm">
                <thead>
                  <tr>
                    <th>LPN</th>
                    <th>Vendor</th>
                    <th>Customer Name</th>
                    <th>Order Number</th>
                    <th>Description</th>
                  </tr>
                </thead>
                <tbody>
                  {results.map((row, index) => (
                    <tr key={`${row.lpn}-${row.orderNumber}-${index}`}>
                      <td className="font-mono whitespace-nowrap">
                        {row.lpn}
                        {row.stagingRoute && (
                          <div className="mt-1">
                            <span className="badge badge-info badge-sm">Staging · {row.stagingRoute}</span>
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap">{row.vendor}</td>
                      <td className="whitespace-nowrap">{row.customerName || "—"}</td>
                      <td className="font-mono whitespace-nowrap">{row.orderNumber}</td>
                      <td className="min-w-80">{row.description}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
