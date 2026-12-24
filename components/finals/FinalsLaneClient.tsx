"use client";

import { ManifestCheck } from "./ManifestCheck";
import type { ScanTarget } from "@/lib/scan-match";

import { useExperience } from "@/components/ExperienceProvider";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import ScannerCapture, {
  type ScannerCaptureSource,
  type ScannerFeedback,
} from "@/components/scanner/ScannerCapture";
import type { FinalsReportDetail } from "@/lib/finals";
import { summarizeFinalsItems, type FinalsItemLike } from "@/lib/finals-core";

type LaneFilter = "remaining" | "all" | "finalized";

type ScanResponse = {
  outcome: "matched" | "already_finalized" | "wrong_lane" | "not_in_final";
  message: string;
  item: FinalsItemLike | null;
  completedAt: string | null;
};

function formatTime(value: string | null) {
  if (!value) return "—";
  return new Intl.DateTimeFormat(undefined, {
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date(value));
}

function formatDateTime(value: string | null) {
  if (!value) return "—";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short" }).format(new Date(value));
}

export default function FinalsLaneClient({
  initialReport, targets,
  lane,
}: {
  initialReport: FinalsReportDetail;
  targets: ScanTarget[];
  lane: string;
}) {
  const { mobile } = useExperience();
  const router = useRouter();
  const [items, setItems] = useState<FinalsItemLike[]>(initialReport.items);
  const [archivedAt] = useState(initialReport.archivedAt);
  const [filter, setFilter] = useState<LaneFilter>("remaining");
  const [search, setSearch] = useState("");
  const [selectedItem, setSelectedItem] = useState<FinalsItemLike | null>(null);
  const [manualNote, setManualNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [lastScan, setLastScan] = useState<{ scannedValue: string; result: ScanResponse } | null>(null);
  const [banner, setBanner] = useState<{ tone: "success" | "warning" | "error" | "info"; text: string } | null>(null);

  const summary = useMemo(() => summarizeFinalsItems(items), [items]);
  const laneNames = useMemo(() => summary.lanes.map((l) => l.lane), [summary.lanes]);
  const laneIndex = laneNames.findIndex((l) => l.toUpperCase() === lane.toUpperCase());
  const prevLane = laneIndex > 0 ? laneNames[laneIndex - 1] : null;
  const nextLane = laneIndex >= 0 && laneIndex < laneNames.length - 1 ? laneNames[laneIndex + 1] : null;

  const laneSummary = useMemo(
    () => summary.lanes.find((l) => l.lane.toUpperCase() === lane.toUpperCase()) ?? null,
    [summary.lanes, lane],
  );

  const laneItems = useMemo(
    () =>
      items.filter(
        (i) => i.removedInAmendment === null && i.lane.toUpperCase() === lane.toUpperCase(),
      ),
    [items, lane],
  );

  const remainingItems = useMemo(() => laneItems.filter((i) => !i.finalizedAt), [laneItems]);
  const finalizedItems = useMemo(() => laneItems.filter((i) => Boolean(i.finalizedAt)), [laneItems]);

  const visibleItems = useMemo(() => {
    const base =
      filter === "remaining"
        ? remainingItems
        : filter === "finalized"
          ? finalizedItems
          : laneItems;
    const needle = search.trim().toLowerCase();
    if (!needle) return base;
    return base.filter((i) =>
      [i.lpn, i.customerOrderNumber, i.clientName, i.sku, i.description, i.trackingNumber, i.routeCode].some((v) =>
        v?.toLowerCase().includes(needle),
      ),
    );
  }, [filter, remainingItems, finalizedItems, laneItems, search]);

  async function handleScan(scannedValue: string, source: ScannerCaptureSource, itemId?: string) {
    if (!scannedValue || archivedAt) return;
    setBanner(null);
    const res = await fetch(`/api/finals/${encodeURIComponent(initialReport.id)}/scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scannedValue, lane, source, itemId }),
    });
    const json = (await res.json()) as { ok?: boolean; error?: string; result?: ScanResponse };
    if (!res.ok || !json.ok || !json.result) {
      const errText = json.error || "Scan failed.";
      setBanner({ tone: "error", text: errText });
      throw new Error(errText);
    }

    const result = json.result;
    setLastScan({ scannedValue, result });

    if (result.item && result.outcome === "matched") {
      const updated = result.item;
      setItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
    }

    const tone =
      result.outcome === "matched"
        ? "success"
        : result.outcome === "already_finalized"
          ? "warning"
          : result.outcome === "wrong_lane"
            ? "error"
            : "info";
    setBanner({ tone, text: result.message });
  }

  async function handleManualToggle(item: FinalsItemLike, finalized: boolean) {
    if (busy || archivedAt) return;
    setBusy(true);
    setBanner(null);
    try {
      const res = await fetch(
        `/api/finals/${encodeURIComponent(initialReport.id)}/items/${encodeURIComponent(item.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            finalized,
            ...(finalized && manualNote.trim() ? { manualNote: manualNote.trim() } : {}),
          }),
        },
      );
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        result?: { item: FinalsItemLike | null };
      };
      if (!res.ok || !json.ok || !json.result?.item) {
        throw new Error(json.error || "Unable to update item.");
      }
      const updated = json.result.item;
      setItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
      setSelectedItem(null);
      setManualNote("");
      setBanner({
        tone: finalized ? "warning" : "info",
        text: finalized
          ? `Marked ${updated.lpn} as Finalized (Manual UI).`
          : `Returned ${updated.lpn} to Remaining.`,
      });
    } catch (err) {
      setBanner({ tone: "error", text: err instanceof Error ? err.message : "Unable to update item." });
    } finally {
      setBusy(false);
    }
  }

  const scanFeedback: ScannerFeedback | null = lastScan
    ? {
        tone:
          lastScan.result.outcome === "matched"
            ? "success"
            : lastScan.result.outcome === "already_finalized"
              ? "warning"
              : lastScan.result.outcome === "wrong_lane"
                ? "error"
                : "info",
        title:
          lastScan.result.outcome === "matched"
            ? "Finalized in Lane"
            : lastScan.result.outcome === "already_finalized"
              ? "Already Finalized"
              : lastScan.result.outcome === "wrong_lane"
                ? "Wrong Lane!"
                : "No matching label",
        detail: lastScan.result.message,
        value: lastScan.scannedValue,
      }
    : null;

  const finalizedCount = laneSummary?.finalizedCount ?? finalizedItems.length;
  const totalCount = laneSummary?.totalItems ?? laneItems.length;
  const percent = laneSummary?.percentComplete ?? 0;

  return (
    <div className="space-y-5">
      {/* Header & Lane Switcher */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link
            href={`/tools/finals/${encodeURIComponent(initialReport.id)}`}
            className="link link-primary text-sm"
          >
            {mobile ? "← All lanes" : "← Full report"}
          </Link>
          {!mobile && <Link href={`/tools/finals/${encodeURIComponent(initialReport.id)}/board`} className="btn btn-sm btn-primary ml-3">Finals Board →</Link>}
          <div className="flex flex-wrap items-center gap-2 mt-1.5">
            <h1 className="text-2xl sm:text-3xl font-mono font-bold">{lane}</h1>
            {laneSummary?.routes.map((rt) => (
              <span key={rt} className="badge badge-primary font-mono">
                {rt}
              </span>
            ))}
            {laneSummary?.completed ? (
              <span className="badge badge-success">Lane Complete ✓</span>
            ) : (
              <span className="badge badge-outline">{remainingItems.length} remaining</span>
            )}
          </div>
          {laneSummary && laneSummary.drivers.length > 0 && (
            <p className="text-xs text-base-content/70 mt-1">{laneSummary.drivers.join(" · ")}</p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {prevLane && (
            <Link
              href={`/tools/finals/${encodeURIComponent(initialReport.id)}/lanes/${encodeURIComponent(prevLane)}`}
              className="btn btn-sm btn-outline"
            >
              ← {prevLane}
            </Link>
          )}
          <select
            aria-label="Switch lane"
            className="select select-bordered select-sm font-mono max-w-full"
            value={lane}
            onChange={(e) => {
              router.push(
                `/tools/finals/${encodeURIComponent(initialReport.id)}/lanes/${encodeURIComponent(e.target.value)}`,
              );
            }}
          >
            {summary.lanes.map((l) => (
              <option key={l.lane} value={l.lane}>
                {l.lane} ({l.routes.join(",")}) — {l.finalizedCount}/{l.totalItems} ({l.percentComplete}%)
              </option>
            ))}
          </select>
          {nextLane && (
            <Link
              href={`/tools/finals/${encodeURIComponent(initialReport.id)}/lanes/${encodeURIComponent(nextLane)}`}
              className="btn btn-sm btn-outline"
            >
              {nextLane} →
            </Link>
          )}
        </div>
      </div>

      {/* Lane Progress Bar */}
      <section className="card bg-base-100 border border-base-300 shadow-sm">
        <div className="card-body p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-baseline gap-2.5">
              <span className={`text-3xl font-black ${laneSummary?.completed ? "text-success" : ""}`}>
                {percent}%
              </span>
              <span className="text-sm font-medium">
                {finalizedCount} / {totalCount} finalized
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5 text-xs">
              <span className="badge badge-sm badge-success badge-outline">
                {laneSummary?.scannedCount ?? 0} scanned
              </span>
              {(laneSummary?.manualUiCount ?? 0) > 0 && (
                <span className="badge badge-sm badge-warning">
                  {laneSummary?.manualUiCount} Manual (UI)
                </span>
              )}
              <span className="badge badge-sm badge-ghost">
                Overall Final: {summary.percentComplete}% ({summary.finalizedCount}/{summary.totalItems})
              </span>
            </div>
          </div>
          <progress
            className={`progress h-2.5 w-full ${laneSummary?.completed ? "progress-success" : "progress-primary"}`}
            value={percent}
            max={100}
          />
        </div>
      </section>

      {banner && (
        <div
          role={banner.tone === "error" ? "alert" : "status"}
          className={`alert text-sm ${
            banner.tone === "success"
              ? "alert-success"
              : banner.tone === "warning"
                ? "alert-warning"
                : banner.tone === "error"
                  ? "alert-error"
                  : "alert-info"
          }`}
        >
          <span>{banner.text}</span>
        </div>
      )}

      {/* Focus-Free ScannerCapture (Same Tool as Pick Waves) */}
      {mobile && <ScannerCapture
        targets={targets} action="Check" key={lane}
        autoActivate={remainingItems.some(i => !i.manifestCheck)}
        title={lane}
        description={`Scan LPN barcodes staged in ${lane}. Items belonging to another lane will trigger a Wrong Lane warning.`}
        onScan={handleScan}
        enabled={!archivedAt && !!laneSummary}
        disabledReason="Restore this Final before scanning."
        startLabel="Enter Scanning Mode"
        manualPlaceholder="LPN, serial, MSN or order"
        count={finalizedCount}
        countLabel={`of ${totalCount}`}
        feedback={scanFeedback}
        result={
          <div className="space-y-4">
            {lastScan ? (
              lastScan.result.outcome === "wrong_lane" && lastScan.result.item ? (
                <div className="rounded-xl border-2 border-rose-400 bg-rose-950/60 p-4 space-y-2">
                  <div className="text-xs uppercase tracking-[0.18em] text-rose-300 font-bold">
                    Wrong Lane — Do Not Stage Here
                  </div>
                  <div className="text-3xl sm:text-5xl font-black text-rose-200 leading-none">
                    Move to {lastScan.result.item.lane}
                  </div>
                  <div className="text-sm text-rose-100">
                    Route <strong>{lastScan.result.item.routeCode}</strong> · LPN{" "}
                    <strong className="font-mono">{lastScan.result.item.lpn}</strong> · Stop #
                    {lastScan.result.item.stopNumber}
                  </div>
                  <div className="text-xs text-rose-200/80">{lastScan.result.item.description}</div>
                </div>
              ) : lastScan.result.item ? (
                <div
                  className={`rounded-xl border-2 p-4 space-y-2 ${
                    lastScan.result.outcome === "already_finalized"
                      ? "border-amber-400 bg-amber-950/50"
                      : "border-emerald-400 bg-emerald-950/50"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs uppercase tracking-[0.18em] text-slate-300 font-bold">
                      {lastScan.result.outcome === "already_finalized"
                        ? "Already Finalized"
                        : `Finalized · ${remainingItems.length} Left in ${lane}`}
                    </span>
                    <span className="font-mono text-xs text-slate-300">
                      Stop #{lastScan.result.item.stopNumber} · {lastScan.result.item.routeCode}
                    </span>
                  </div>
                  <div className="text-2xl sm:text-4xl font-mono font-black break-all">
                    {lastScan.result.item.lpn}
                  </div>
                  <div className="text-sm text-slate-200 font-medium">{lastScan.result.item.description}</div>
                  <div className="text-xs text-slate-400">
                    Order {lastScan.result.item.customerOrderNumber} · {lastScan.result.item.clientName} · SKU{" "}
                    {lastScan.result.item.sku}
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border-2 border-sky-400 bg-sky-950/50 p-4 text-center">
                  <div className="text-2xl sm:text-3xl font-black text-sky-200">No matching label</div>
                  <div className="text-xs text-sky-300 mt-1 font-mono">{lastScan.scannedValue}</div>
                </div>
              )
            ) : null}

            {/* Live Remaining Checklist inside Scanning Mode */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs uppercase tracking-wider text-slate-400 font-semibold">
                <span>
                  {remainingItems.length === 0
                    ? `All ${totalCount} items in ${lane} finalized!`
                    : `Checks left in ${lane} (${remainingItems.length})`}
                </span>
                {remainingItems.some(i => i.manifestCheck) && <button className="btn btn-sm" type="button"
                  onClick={() => window.location.reload()}>Refresh labels</button>}
                <span>{percent}%</span>
              </div>
              {remainingItems.length === 0 ? (
                <div className="rounded-xl border border-emerald-500/50 bg-emerald-950/40 p-4 text-center text-emerald-300 font-bold">
                  Lane {lane} is 100% Complete!
                </div>
              ) : (
                <div className="space-y-1.5">
                  {remainingItems.map((it) => it.manifestCheck ? (
                    <ManifestCheck key={it.id} id={initialReport.id} item={it} archived={!!archivedAt} disabled={busy}/>
                  ) : (
                    <div
                      key={it.id}
                      className="rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-2 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-mono font-bold text-slate-100 break-all">{it.lpn}</div>
                        <div className="text-slate-300 truncate">{it.description}</div>
                      </div>
                      <div className="text-right shrink-0 text-slate-400 font-mono">
                        <div>Stop #{it.stopNumber}</div>
                        <div>{it.customerOrderNumber}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        }
      />}

      {/* Lane Items List (Tap any item to Mark Finalized via UI) */}
      <section className="card bg-base-100 border border-base-300 shadow-sm">
        <div className="card-body p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="join">
              <button
                type="button"
                className={`btn btn-sm join-item ${filter === "remaining" ? "btn-primary" : "btn-outline"}`}
                onClick={() => setFilter("remaining")}
              >
                Remaining ({remainingItems.length})
              </button>
              <button
                type="button"
                className={`btn btn-sm join-item ${filter === "all" ? "btn-primary" : "btn-outline"}`}
                onClick={() => setFilter("all")}
              >
                All ({laneItems.length})
              </button>
              <button
                type="button"
                className={`btn btn-sm join-item ${filter === "finalized" ? "btn-primary" : "btn-outline"}`}
                onClick={() => setFilter("finalized")}
              >
                Finalized ({finalizedItems.length})
              </button>
            </div>

            <input
              type="search"
              className="input input-bordered input-sm w-full sm:w-64"
              placeholder="Filter LPN, order, client, SKU…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <p className="text-xs text-base-content/65">
            Tap any item below to view details or mark it finalized manually in the UI (manual confirmations are flagged on the Finals Report).
          </p>

          {visibleItems.length === 0 ? (
            <div className="rounded-xl border border-dashed border-base-300 p-8 text-center text-sm text-base-content/65">
              {filter === "remaining" && remainingItems.length === 0
                ? `Every item in ${lane} has been finalized!`
                : "No items match the current filter."}
            </div>
          ) : (
            <div className="divide-y divide-base-200 border border-base-200 rounded-xl overflow-hidden">
              {visibleItems.map((item) => item.manifestCheck ? (
                <ManifestCheck key={item.id} id={initialReport.id} item={item} archived={!!archivedAt} disabled={busy}/>
              ) : (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setSelectedItem(item);
                    setManualNote(item.manualNote || "");
                  }}
                  className={`w-full text-left p-3.5 transition hover:bg-base-200/70 flex flex-wrap sm:flex-nowrap items-start justify-between gap-3 ${
                    item.finalizedMethod === "manual_ui"
                      ? "bg-warning/5"
                      : item.finalizedAt
                        ? "bg-success/5"
                        : "bg-base-100"
                  }`}
                >
                  <div className="min-w-0 space-y-0.5 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-bold text-base">{item.lpn}</span>
                      <span className="badge badge-xs badge-ghost font-mono">Stop #{item.stopNumber}</span>
                      <span className="font-mono text-xs text-base-content/70">{item.customerOrderNumber}</span>
                      {item.addedInAmendment > 0 && (
                        <span className="badge badge-xs badge-secondary badge-outline">
                          Amended +A{item.addedInAmendment}
                        </span>
                      )}
                    </div>
                    <div className="text-sm font-medium">{item.description}</div>
                    <div className="text-xs text-base-content/65">
                      {item.clientName} · SKU <span className="font-mono">{item.sku}</span>
                      {item.inventoryStatus ? ` · WMS: ${item.inventoryStatus}` : ""}
                    </div>
                    {item.manualNote && (
                      <div className="text-xs text-warning font-medium">Note: {item.manualNote}</div>
                    )}
                  </div>

                  <div className="shrink-0 text-right space-y-1">
                    {item.finalizedMethod === "manual_ui" ? (
                      <span className="badge badge-sm badge-warning font-semibold">Manual (UI)</span>
                    ) : item.finalizedMethod === "camera" ? (
                          <span className="badge badge-sm badge-info">Camera OCR</span>
                        ) : item.finalizedMethod === "scan" ? (
                      <span className="badge badge-sm badge-success font-semibold">Scanned</span>
                    ) : (
                      <span className="badge badge-sm badge-outline">Tap to Finalize</span>
                    )}
                    {item.finalizedAt && (
                      <div className="text-[11px] font-mono text-base-content/65">
                        {formatTime(item.finalizedAt)}
                        {item.finalizedBy ? ` · ${item.finalizedBy}` : ""}
                      </div>
                    )}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Tap-to-Finalize / Item Detail Modal */}
      {selectedItem && (
        <div
          className="fixed inset-0 z-50 bg-black/60 p-4 grid place-items-center"
          onClick={() => setSelectedItem(null)}
        >
          <div
            className="card bg-base-100 w-full max-w-lg shadow-2xl border border-base-300"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="card-body p-5 space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-xs uppercase text-base-content/60">
                    {selectedItem.lane} · {selectedItem.routeCode} · Stop #{selectedItem.stopNumber}
                  </div>
                  <h3 className="text-xl font-mono font-bold">{selectedItem.lpn}</h3>
                </div>
                <button type="button" className="btn btn-xs btn-ghost" onClick={() => setSelectedItem(null)}>
                  ✕
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <div className="text-base-content/60">Order</div>
                  <div className="font-mono font-semibold">{selectedItem.customerOrderNumber}</div>
                </div>
                <div>
                  <div className="text-base-content/60">Client</div>
                  <div className="font-semibold">{selectedItem.clientName}</div>
                </div>
                <div>
                  <div className="text-base-content/60">SKU</div>
                  <div className="font-mono">{selectedItem.sku}</div>
                </div>
                <div>
                  <div className="text-base-content/60">Tracking / DWO</div>
                  <div className="font-mono">{selectedItem.trackingNumber || selectedItem.dwoNumber || "—"}</div>
                </div>
                <div className="col-span-2">
                  <div className="text-base-content/60">Description</div>
                  <div className="font-medium text-sm">{selectedItem.description}</div>
                </div>
                {selectedItem.finalizedAt && (
                  <>
                    <div>
                      <div className="text-base-content/60">Finalized At</div>
                      <div className="font-mono font-semibold">{formatDateTime(selectedItem.finalizedAt)}</div>
                    </div>
                    <div>
                      <div className="text-base-content/60">Method / By</div>
                      <div>
                        <span
                          className={`badge badge-xs mr-1 ${
                            selectedItem.finalizedMethod === "manual_ui" ? "badge-warning" : "badge-success"
                          }`}
                        >
                          {selectedItem.finalizedMethod === "manual_ui" ? "Manual (UI)" : selectedItem.finalizedMethod === "camera" ? "Camera OCR" : "Scanned"}
                        </span>
                        {selectedItem.finalizedBy || ""}
                      </div>
                    </div>
                  </>
                )}
              </div>

              {!archivedAt &&
                (selectedItem.finalizedAt ? (
                  <div className="flex flex-wrap justify-between items-center gap-2 pt-2 border-t border-base-200">
                    <button
                      type="button"
                      className="btn btn-sm btn-outline btn-error"
                      disabled={busy}
                      onClick={() => void handleManualToggle(selectedItem, false)}
                    >
                      {busy ? "Updating…" : "Unmark / Return to Remaining"}
                    </button>
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => setSelectedItem(null)}>
                      Close
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3 pt-2 border-t border-base-200">
                    <div className="alert alert-warning py-2 text-xs">
                      <span>
                        Marking finalized here records this item as <strong>Manual (UI)</strong> on the Finals Report instead of Scanned.
                      </span>
                    </div>
                    <label className="form-control">
                      <span className="label-text text-xs mb-1">Optional Note</span>
                      <input
                        type="text"
                        className="input input-bordered input-sm w-full"
                        placeholder="e.g. Barcode unreadable, verified visually"
                        value={manualNote}
                        onChange={(e) => setManualNote(e.target.value)}
                        maxLength={300}
                      />
                    </label>
                    <div className="flex flex-wrap justify-end gap-2">
                      <button type="button" className="btn btn-sm btn-ghost" onClick={() => setSelectedItem(null)}>
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-warning"
                        disabled={busy}
                        onClick={() => void handleManualToggle(selectedItem, true)}
                      >
                        {busy ? "Saving…" : "Mark as Finalized (Manual UI)"}
                      </button>
                    </div>
                  </div>
                ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
