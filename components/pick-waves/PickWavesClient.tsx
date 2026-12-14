"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import { useExperience } from "@/components/ExperienceProvider";
import { singleOpenWave } from "@/lib/experience";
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

export default function PickWavesClient({
  initialWaves,
  initialLocations,
  chooseWave,
}: {
  chooseWave: boolean;
  initialWaves: PickWaveSummary[];
  initialLocations: string[];
}) {
  const router = useRouter();
  const { mobile } = useExperience();
  const [waves, setWaves] = useState(initialWaves);
  const [locations, setLocations] = useState(initialLocations);
  const [showArchived, setShowArchived] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const visibleWaves = useMemo(
    () => waves.filter((wave) => Boolean(wave.archivedAt) === showArchived),
    [waves, showArchived],
  );
  const openId = mobile && !chooseWave ? singleOpenWave(waves) : null;
  useEffect(() => {
    if (openId) router.replace("/tools/pick-waves/" + encodeURIComponent(openId));
  }, [openId, router]);

  if (mobile) {
    if (openId) return <p role="status">Opening pick wave…</p>;
    const active = waves.filter(wave => !wave.archivedAt);
    return <section className="space-y-3">
      <h1 className="text-2xl font-bold">Pick Waves</h1>
      {!active.length && <p>No active waves. Create a wave on Desktop to start picking.</p>}
      {active.map(wave => <Link key={wave.id} href={"/tools/pick-waves/" + encodeURIComponent(wave.id)}
        className="block p-4 bg-base-100 rounded-xl border border-base-300">
        <span className="block font-bold break-words">{wave.name}</span>
        <span className="text-sm">{formatDate(wave.createdAt)}</span>
        <progress className="progress progress-primary" value={wave.scannedCount} max={wave.itemCount || 1} />
        <span className="flex justify-between gap-2 text-sm">{wave.scannedCount} / {wave.itemCount} picked
          <strong className="text-primary">{wave.scannedCount < wave.itemCount ? "Scan" : "Review"} →</strong>
        </span>
      </Link>)}
    </section>;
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

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold mb-1">Pick Waves</h1>
          <p className="text-base-content/70">Build a wave from the route manifest and WMS inventory, then manage staging and review picking progress.</p>
        </div>
        <Link className="btn btn-primary" href="/tools/pick-waves/create">Create Pick Wave →</Link>
      </div>
      {error && <p role="alert" className="alert alert-error">{error}</p>}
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

      <PickWaveLocationsEditor locations={locations} onChange={next => { setLocations(next); router.refresh(); }} />
    </div>
  );
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}
