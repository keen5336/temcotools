"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useApiRelays } from "@/components/api-relay/ApiRelayProvider";
import type { PickWaveManifestReadiness } from "@/lib/pick-waves-manifest";
import type { WmsInventorySyncSummary } from "@/lib/wms-inventory";
import PickWaveLocationsEditor from "./PickWaveLocationsEditor";

export interface PickWaveSummary {
  id: string;
  name: string;
  sourceFilename: string;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  createdBy: string | null;
  itemCount: number;
  scannedCount: number;
  routeCount: number;
  scanCount: number;
}

interface SpreadsheetPreview {
  itemCount: number;
  routeNumbers: string[];
  missingColumns: string[];
}

export default function PickWavesClient({
  initialWaves,
  initialLocations,
  initialDispatchDate,
  initialReadiness,
}: {
  initialWaves: PickWaveSummary[];
  initialLocations: string[];
  initialDispatchDate: string;
  initialReadiness: PickWaveManifestReadiness;
}) {
  const router = useRouter();
  const api = useApiRelays();
  const [waves, setWaves] = useState(initialWaves);
  const [locations, setLocations] = useState(initialLocations);
  const [showArchived, setShowArchived] = useState(false);
  const [name, setName] = useState("");
  const [dispatchDate, setDispatchDate] = useState(initialDispatchDate);
  const [readiness, setReadiness] = useState<PickWaveManifestReadiness>(initialReadiness);
  const [checkingReadiness, setCheckingReadiness] = useState(false);
  const [importingManifest, setImportingManifest] = useState(false);
  const [syncingInventory, setSyncingInventory] = useState(false);
  const [syncSeconds, setSyncSeconds] = useState(0);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<SpreadsheetPreview | null>(null);
  const [assignments, setAssignments] = useState<Record<string, string>>({});
  const [previewing, setPreviewing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const firstDateRef = useRef(true);

  const visibleWaves = useMemo(
    () => waves.filter((wave) => Boolean(wave.archivedAt) === showArchived),
    [waves, showArchived],
  );
  const assignedLocations = useMemo(() => new Set(Object.values(assignments).filter(Boolean)), [assignments]);
  const noLocationRoutes = preview?.routeNumbers.filter((route) => !assignments[route]) ?? [];
  const wmsConnection = useMemo(
    () => api.status?.connections.find((connection) => connection.relayId === "wms" && connection.ready) ?? null,
    [api.status],
  );
  const wmsConnected = Boolean(wmsConnection);

  const fetchReadiness = useCallback(async (targetDate: string) => {
    if (!targetDate) return;
    setCheckingReadiness(true);
    try {
      const response = await fetch(`/api/pick-waves/manifest?date=${encodeURIComponent(targetDate)}`, {
        cache: "no-store",
      });
      const payload = (await response.json()) as {
        ok?: boolean;
        readiness?: PickWaveManifestReadiness;
        error?: string;
      };
      if (response.ok && payload.ok && payload.readiness) {
        setReadiness(payload.readiness);
      }
    } catch {
      // Keep last readiness state on transient fetch failures.
    } finally {
      setCheckingReadiness(false);
    }
  }, []);

  useEffect(() => {
    if (firstDateRef.current) {
      firstDateRef.current = false;
      return;
    }
    void fetchReadiness(dispatchDate);
  }, [dispatchDate, fetchReadiness]);

  useEffect(() => {
    if (!syncingInventory) return;
    const timer = window.setInterval(() => setSyncSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(timer);
  }, [syncingInventory]);

  async function handleFile(fileValue: File | null) {
    setFile(fileValue);
    setPreview(null);
    setAssignments({});
    setError(null);
    if (!fileValue) return;
    setPreviewing(true);
    try {
      const form = new FormData();
      form.set("file", fileValue);
      const response = await fetch("/api/pick-waves/preview", { method: "POST", body: form });
      const payload = (await response.json()) as
        | { ok: true; preview: SpreadsheetPreview }
        | { ok: false; error: string };
      if (!response.ok || !payload.ok) {
        throw new Error("error" in payload ? payload.error : "Failed to read spreadsheet.");
      }
      setPreview(payload.preview);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to read spreadsheet.");
    } finally {
      setPreviewing(false);
    }
  }

  function assignLocation(routeNumber: string, stagingLocation: string) {
    setAssignments((current) => ({ ...current, [routeNumber]: stagingLocation }));
  }

  function updateLocations(next: string[]) {
    setLocations(next);
    setAssignments((current) =>
      Object.fromEntries(Object.entries(current).map(([route, location]) => [route, next.includes(location) ? location : ""])),
    );
    router.refresh();
  }

  async function handleUpdateInventory() {
    if (!wmsConnection || syncingInventory || importingManifest || isPending) return;
    setSyncSeconds(0);
    setSyncingInventory(true);
    setError(null);
    setSyncMessage(null);
    try {
      const response = await fetch("/api/wms-inventory/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId: wmsConnection.id }),
      });
      const payload = (await response.json()) as {
        ok?: boolean;
        sync?: WmsInventorySyncSummary;
        error?: string;
      };
      if (!response.ok || !payload.ok || !payload.sync) {
        throw new Error(payload.error || "Failed to update WMS inventory.");
      }
      const s = payload.sync;
      setSyncMessage(
        `Inventory updated (${s.uniqueLpns.toLocaleString()} LPNs: ${s.insertedCount.toLocaleString()} new, ${s.updatedCount.toLocaleString()} updated).`,
      );
      await fetchReadiness(dispatchDate);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update WMS inventory.");
    } finally {
      setSyncingInventory(false);
    }
  }

  async function handleManifestImport() {
    if (!readiness.canCreate || !name.trim() || !dispatchDate || importingManifest || syncingInventory || isPending) return;
    setImportingManifest(true);
    setError(null);
    try {
      const response = await fetch("/api/pick-waves/manifest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          dispatchDate,
          ...(wmsConnection ? { connectionId: wmsConnection.id } : {}),
        }),
      });
      const payload = (await response.json()) as
        | { ok: true; pickWave: { id: string } }
        | { ok: false; error: string };
      if (!response.ok || !payload.ok) {
        throw new Error("error" in payload ? payload.error : "Failed to create pick wave from manifest.");
      }
      router.push(`/tools/pick-waves/${encodeURIComponent(payload.pickWave.id)}`);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create pick wave from manifest.");
      setImportingManifest(false);
      void fetchReadiness(dispatchDate);
    }
  }

  function handleCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || !name.trim()) return;
    startTransition(async () => {
      setError(null);
      const form = new FormData();
      form.set("name", name.trim());
      form.set("file", file);
      form.set(
        "routeMappings",
        JSON.stringify(
          preview?.routeNumbers.map((routeNumber) => ({
            routeNumber,
            stagingLocation: assignments[routeNumber] || null,
          })) ?? [],
        ),
      );
      const response = await fetch("/api/pick-waves", { method: "POST", body: form });
      const payload = (await response.json()) as
        | { ok: true; pickWave: { id: string } }
        | { ok: false; error: string };
      if (!response.ok || !payload.ok) {
        setError("error" in payload ? payload.error : "Failed to create pick wave.");
        return;
      }
      router.push(`/tools/pick-waves/${encodeURIComponent(payload.pickWave.id)}`);
      router.refresh();
    });
  }

  function handleArchive(wave: PickWaveSummary, archived: boolean) {
    startTransition(async () => {
      setError(null);
      const response = await fetch(`/api/pick-waves/${encodeURIComponent(wave.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ archived }),
      });
      const payload = (await response.json()) as
        | { ok: true; pickWave: { archivedAt: string | null } }
        | { ok: false; error: string };
      if (!response.ok || !payload.ok) {
        setError("error" in payload ? payload.error : "Failed to update pick wave.");
        return;
      }
      setWaves((current) =>
        current.map((entry) => (entry.id === wave.id ? { ...entry, archivedAt: payload.pickWave.archivedAt } : entry)),
      );
    });
  }

  const busy = importingManifest || syncingInventory || isPending;

  return (
    <div className="space-y-6">
      <section className="card bg-base-100 border border-base-200 shadow-sm">
        <form className="card-body gap-5" onSubmit={handleCreate}>
          <div>
            <h2 className="card-title">Create Pick Wave</h2>
            <p className="text-sm text-base-content/65 mt-1">
              Build from today&apos;s latest Route Manifest for the chosen dispatch date + today&apos;s WMS Inventory update, or upload an XLSX backup.
            </p>
          </div>

          {readiness.warnings.length > 0 && (
            <div role="alert" className="alert alert-warning flex-col items-start gap-1.5">
              <div className="font-semibold text-sm">Action needed before generating a pick wave for {readiness.dispatchDate}:</div>
              <ul className="list-disc pl-5 text-sm space-y-1">
                {readiness.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
              {readiness.existingWave && (
                <div className="pt-1">
                  <Link
                    href={`/tools/pick-waves/${encodeURIComponent(readiness.existingWave.id)}`}
                    className="link font-semibold text-sm"
                  >
                    Open existing pick wave “{readiness.existingWave.name}” →
                  </Link>
                </div>
              )}
            </div>
          )}

          {syncMessage && (
            <div role="status" className="alert alert-success">
              <span>{syncMessage}</span>
            </div>
          )}

          <label className="form-control max-w-xl">
            <span className="label font-semibold">Pick-wave name</span>
            <input
              className="input input-bordered"
              maxLength={120}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Example: AM Wave - Dec 10"
              disabled={busy}
            />
          </label>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-xl border border-base-300 bg-base-200/40 p-4 flex flex-col justify-between gap-4">
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-semibold">Import From Manifest</h3>
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost"
                    disabled={checkingReadiness || busy}
                    onClick={() => void fetchReadiness(dispatchDate)}
                  >
                    {checkingReadiness ? <span className="loading loading-spinner loading-xs" /> : "Refresh status"}
                  </button>
                </div>

                <label className="form-control max-w-xs">
                  <span className="label py-1 text-sm font-medium">Dispatch date</span>
                  <input
                    className="input input-bordered input-sm"
                    type="date"
                    value={dispatchDate}
                    onChange={(event) => setDispatchDate(event.target.value)}
                    disabled={busy}
                  />
                </label>

                <div className="space-y-2 text-xs">
                  {/* Manifest freshness status (read-only; updated from Route Planner) */}
                  <div className="rounded-lg border border-base-300 bg-base-100 p-2.5 flex items-start justify-between gap-2">
                    <div>
                      <div className="font-semibold flex items-center gap-1.5">
                        <span>Route Manifest ({readiness.dispatchDate})</span>
                        <span
                          className={`badge badge-xs ${
                            readiness.manifest?.isFreshToday ? "badge-success" : "badge-warning"
                          }`}
                        >
                          {readiness.manifest
                            ? readiness.manifest.isFreshToday
                              ? `Rev #${readiness.manifest.revision} · Today`
                              : `Rev #${readiness.manifest.revision} · Out of date`
                            : "Missing"}
                        </span>
                      </div>
                      <div className="text-base-content/65 mt-0.5">
                        {readiness.manifest
                          ? `${readiness.manifest.routeCount} routes · ${readiness.manifest.physicalCount} physical items · loaded ${formatDate(readiness.manifest.createdAt)}`
                          : "Load from Route Planner using Connect Temco → Load Manifest."}
                      </div>
                    </div>
                    <Link
                      href={`/tools/manifests?date=${encodeURIComponent(readiness.dispatchDate)}`}
                      className="link link-primary whitespace-nowrap"
                    >
                      View
                    </Link>
                  </div>

                  {/* WMS Inventory freshness status + Update Inventory button */}
                  <div className="rounded-lg border border-base-300 bg-base-100 p-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold flex items-center gap-1.5">
                        <span
                          aria-hidden="true"
                          className={`inline-block h-2 w-2 rounded-full ${wmsConnected ? "bg-success" : "bg-base-content/30"}`}
                        />
                        <span>WMS Inventory</span>
                        <span
                          className={`badge badge-xs ${
                            readiness.inventory?.isFreshToday ? "badge-success" : "badge-warning"
                          }`}
                        >
                          {readiness.inventory
                            ? readiness.inventory.isFreshToday
                              ? "Updated today"
                              : "Out of date"
                            : "Not synced"}
                        </span>
                      </div>
                      <div className="text-base-content/65 mt-0.5">
                        {readiness.inventory
                          ? `${readiness.inventory.uniqueLpns.toLocaleString()} LPNs · synced ${formatDate(readiness.inventory.createdAt)}`
                          : "No inventory sync yet."}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        className="btn btn-xs btn-outline btn-primary"
                        disabled={!wmsConnected || busy}
                        onClick={() => void handleUpdateInventory()}
                      >
                        {syncingInventory ? (
                          <>
                            <span className="loading loading-spinner loading-xs" />
                            Updating… ({syncSeconds}s)
                          </>
                        ) : (
                          "Update Inventory"
                        )}
                      </button>
                      {!wmsConnected && (
                        <Link href="/configuration" className="link link-primary whitespace-nowrap">
                          Connect WMS
                        </Link>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <button
                  type="button"
                  className="btn btn-primary gap-2"
                  disabled={!readiness.canCreate || !name.trim() || !dispatchDate || busy}
                  onClick={() => void handleManifestImport()}
                >
                  {importingManifest ? (
                    <>
                      <span className="loading loading-spinner loading-xs" />
                      Building Pick Wave…
                    </>
                  ) : (
                    "Import From Manifest"
                  )}
                </button>
                {readiness.canCreate && !name.trim() ? (
                  <span className="text-xs text-base-content/60">Enter a pick-wave name to build.</span>
                ) : readiness.canCreate && wmsConnected ? (
                  <span className="text-xs text-base-content/60">Auto-maps STG-* bays from WMS.</span>
                ) : null}
              </div>
            </div>

            <div className="rounded-xl border border-base-200 p-4 flex flex-col justify-between gap-4">
              <div className="space-y-2">
                <h3 className="font-semibold">Spreadsheet Backup (.xlsx)</h3>
                <p className="text-sm text-base-content/65">
                  Upload an exported XLSX workbook as a fallback. Routes will populate the staging map below.
                </p>
                <label className="form-control pt-1">
                  <span className="label py-1 text-sm font-medium">Pick spreadsheet (.xlsx)</span>
                  <input
                    className="file-input file-input-bordered file-input-sm w-full"
                    type="file"
                    accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    disabled={busy}
                    onChange={(event) => void handleFile(event.target.files?.[0] ?? null)}
                  />
                </label>
              </div>
              {file ? (
                <div className="flex justify-end">
                  <button
                    className="btn btn-outline btn-primary btn-sm"
                    disabled={!name.trim() || !file || !preview || previewing || busy}
                  >
                    {isPending ? "Creating…" : "Create from Spreadsheet"}
                  </button>
                </div>
              ) : null}
            </div>
          </div>

          {previewing ? (
            <div className="flex items-center gap-3 text-base-content/70">
              <span className="loading loading-spinner loading-sm" /> Reading spreadsheet and discovering routes…
            </div>
          ) : null}
          {preview ? (
            <div className="space-y-4">
              <div className="flex flex-wrap gap-2 items-center">
                <span className="badge badge-success">{preview.itemCount} items found</span>
                <span className="badge badge-primary">{preview.routeNumbers.length} routes found</span>
                {noLocationRoutes.length ? (
                  <span className="badge badge-ghost">{noLocationRoutes.length} with no location</span>
                ) : (
                  <span className="badge badge-success">All routes have locations</span>
                )}
              </div>
              <div>
                <h3 className="font-semibold">Route staging map</h3>
                <p className="text-sm text-base-content/60 mt-1">
                  Choose a staging location for each route. Routes default to No Location, and each actual location can
                  be used once.
                </p>
              </div>
              <div className="overflow-x-auto border border-base-200 rounded-xl">
                <table className="table table-sm">
                  <thead>
                    <tr>
                      <th>Route Number</th>
                      <th>Staging Location</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.routeNumbers.map((routeNumber) => {
                      const currentLocation = assignments[routeNumber] ?? "";
                      return (
                        <tr key={routeNumber}>
                          <td className="font-semibold">{routeNumber}</td>
                          <td>
                            <select
                              className="select select-bordered select-sm w-full"
                              value={currentLocation}
                              onChange={(event) => assignLocation(routeNumber, event.target.value)}
                            >
                              <option value="">No Location</option>
                              {locations.map((location) => (
                                <option
                                  key={location}
                                  value={location}
                                  disabled={assignedLocations.has(location) && location !== currentLocation}
                                >
                                  {location}
                                </option>
                              ))}
                            </select>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="card-actions justify-end">
                <button className="btn btn-primary" disabled={!name.trim() || !file || !preview || previewing || busy}>
                  {isPending ? "Creating…" : "Create Pick Wave"}
                </button>
              </div>
            </div>
          ) : null}
          {error ? (
            <div className="alert alert-error">
              <span>{error}</span>
            </div>
          ) : null}
        </form>
      </section>

      <section className="card bg-base-100 border border-base-200 shadow-sm">
        <div className="card-body">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="card-title">{showArchived ? "Archived Pick Waves" : "Active Pick Waves"}</h2>
              <p className="text-sm text-base-content/60 mt-1">{visibleWaves.length} waves</p>
            </div>
            <label className="label cursor-pointer gap-3">
              <span className="label-text">Show archived</span>
              <input
                type="checkbox"
                className="toggle toggle-primary"
                checked={showArchived}
                onChange={(event) => setShowArchived(event.target.checked)}
              />
            </label>
          </div>
          <div className="overflow-x-auto border border-base-200 rounded-xl mt-3">
            <table className="table table-zebra">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Created</th>
                  <th>Progress</th>
                  <th>Routes</th>
                  <th>Source</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {visibleWaves.length ? (
                  visibleWaves.map((wave) => (
                    <tr key={wave.id}>
                      <td>
                        <Link className="link link-primary font-semibold" href={`/tools/pick-waves/${encodeURIComponent(wave.id)}`}>
                          {wave.name}
                        </Link>
                        <div className="text-xs text-base-content/55 mt-1">{wave.createdBy ?? "Unknown user"}</div>
                      </td>
                      <td>{formatDate(wave.createdAt)}</td>
                      <td>
                        <div className="font-semibold">
                          {wave.scannedCount} / {wave.itemCount}
                        </div>
                        <progress className="progress progress-success w-32" value={wave.scannedCount} max={Math.max(wave.itemCount, 1)} />
                      </td>
                      <td>{wave.routeCount}</td>
                      <td className="max-w-52 truncate" title={wave.sourceFilename}>
                        {wave.sourceFilename}
                      </td>
                      <td>
                        <div className="flex gap-2 justify-end">
                          <Link className="btn btn-sm btn-primary" href={`/tools/pick-waves/${encodeURIComponent(wave.id)}`}>
                            Open
                          </Link>
                          <button
                            className="btn btn-sm btn-outline"
                            disabled={isPending}
                            onClick={() => handleArchive(wave, !showArchived)}
                          >
                            {showArchived ? "Restore" : "Archive"}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={6} className="text-center py-10 text-base-content/60">
                      No {showArchived ? "archived" : "active"} pick waves.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <PickWaveLocationsEditor locations={locations} onChange={updateLocations} />
    </div>
  );
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}
