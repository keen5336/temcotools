"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { StagingPlanResult } from "@/lib/staging-lanes";

type PlanState = {
  dispatchDate: string;
  manifest: { revision: number; routeCount: number } | null;
  wmsRouteCount: number;
  plan: StagingPlanResult;
};

export default function StagingLanesApplyClient({
  initialDate,
  nonce,
  openerOrigin,
  displayName,
}: {
  initialDate: string;
  nonce: string;
  openerOrigin: string;
  displayName: string | null;
}) {
  const [dispatchDate, setDispatchDate] = useState(initialDate);
  const [planState, setPlanState] = useState<PlanState | null>(null);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState("");
  const [doneMsg, setDoneMsg] = useState("");

  const loadPlan = useCallback(async (targetDate: string) => {
    if (!displayName || !targetDate) return;
    setLoading(true);
    setError("");
    setDoneMsg("");
    try {
      const res = await fetch("/api/staging-lanes/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dispatchDate: targetDate }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string } & Partial<PlanState>;
      if (!res.ok || !json.ok || !json.plan) throw new Error(json.error || "Unable to compute staging lane plan.");
      setPlanState({
        dispatchDate: json.dispatchDate || targetDate,
        manifest: json.manifest ?? null,
        wmsRouteCount: json.wmsRouteCount ?? 0,
        plan: json.plan,
      });
    } catch (err) {
      setPlanState(null);
      setError(err instanceof Error ? err.message : "Unable to load staging plan.");
    } finally {
      setLoading(false);
    }
  }, [displayName]);

  useEffect(() => {
    if (!displayName) return;
    const t = window.setTimeout(() => void loadPlan(initialDate), 0);
    return () => window.clearTimeout(t);
  }, [displayName, initialDate, loadPlan]);

  async function handleApply() {
    if (!planState || applying) return;
    setApplying(true);
    setError("");
    setDoneMsg("");
    try {
      const res = await fetch("/api/staging-lanes/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dispatchDate }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        appliedCount?: number;
        failedCount?: number;
        totalOperations?: number;
        results?: { routeNumber: string; ok: boolean; error?: string }[];
        error?: string;
      };
      if (!res.ok || !json.ok) throw new Error(json.error || "Failed to apply staging lanes.");
      const failed = (json.results || []).filter((r) => !r.ok);
      const summary =
        failed.length > 0
          ? `Applied ${json.appliedCount}/${json.totalOperations} updates (${failed.length} failed).`
          : `Applied ${json.appliedCount} staging lane update(s) to WMS for ${dispatchDate}!`;
      setDoneMsg(summary);
      if (window.opener && openerOrigin && nonce) {
        try {
          window.opener.postMessage(
            {
              type: "temco-staging-lanes-applied",
              nonce,
              ok: failed.length === 0,
              summary,
              appliedCount: json.appliedCount ?? 0,
              failedCount: failed.length,
            },
            openerOrigin,
          );
        } catch {
          // Ignore cross-origin/COOP postMessage errors
        }
      }
      await loadPlan(dispatchDate);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to apply staging lanes.");
    } finally {
      setApplying(false);
    }
  }

  return (
    <main className="max-w-2xl mx-auto p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">Set Staging Lanes in WMS</h1>
        <Link href="/tools/staging-lanes" target="_blank" rel="noopener noreferrer" className="link link-primary text-xs">
          Configure Locks &amp; Rules ↗
        </Link>
      </div>

      {!displayName ? (
        <div className="space-y-3">
          <p>Sign into Temco Tools to set staging lanes, then reload this window.</p>
          <div className="flex gap-2">
            <a className="btn btn-primary btn-sm" href="/signin" target="_blank" rel="noopener noreferrer">
              Sign into Temco
            </a>
            <button className="btn btn-sm" onClick={() => location.reload()}>
              Reload
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-2">
            <label className="form-control">
              <span className="label-text text-xs mb-1">Manifest Date</span>
              <input
                type="date"
                className="input input-bordered input-sm"
                value={dispatchDate}
                disabled={loading || applying}
                onChange={(e) => setDispatchDate(e.target.value)}
              />
            </label>
            <button
              type="button"
              className="btn btn-sm btn-outline"
              disabled={loading || applying}
              onClick={() => void loadPlan(dispatchDate)}
            >
              {loading ? <span className="loading loading-spinner loading-xs" /> : "Re-scan Plan"}
            </button>
          </div>

          {error && (
            <div role="alert" className="alert alert-error text-sm">
              <span>{error}</span>
            </div>
          )}
          {doneMsg && (
            <div role="status" className="alert alert-success text-sm">
              <span>{doneMsg}</span>
            </div>
          )}

          {planState && (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-2 text-xs">
                {planState.manifest && <span className="badge badge-neutral">Manifest Rev #{planState.manifest.revision}</span>}
                <span className="badge badge-warning">{planState.plan.summary.changedCount} routes changing</span>
                <span className="badge badge-error badge-outline">{planState.plan.summary.clearedCount} clearing</span>
                <span className="badge badge-ghost">{planState.plan.summary.unchangedCount} already set</span>
              </div>

              {planState.plan.warnings.length > 0 && (
                <div className="alert alert-warning text-xs">
                  <ul className="list-disc pl-4">
                    {planState.plan.warnings.map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="overflow-x-auto max-h-72 border border-base-300 rounded-lg">
                <table className="table table-xs table-pin-rows">
                  <thead>
                    <tr>
                      <th>Route</th>
                      <th>Current</th>
                      <th>Target</th>
                      <th className="text-right">Dist (km)</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {planState.plan.assignments.map((row) => (
                      <tr key={row.routeCode} className={row.status === "unchanged" ? "opacity-60" : ""}>
                        <td className="font-mono font-semibold">
                          {row.routeCode} {row.locked ? "🔒" : ""}
                        </td>
                        <td className="font-mono">{row.currentLane || "—"}</td>
                        <td className="font-mono font-semibold">{row.targetLane || "(Clear)"}</td>
                        <td className="text-right font-mono">{row.distanceKm !== null ? row.distanceKm.toFixed(1) : "—"}</td>
                        <td>
                          <span
                            className={`badge badge-xs ${
                              row.status === "unchanged"
                                ? "badge-ghost"
                                : row.status === "clear"
                                  ? "badge-error"
                                  : "badge-success"
                            }`}
                          >
                            {row.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={applying || planState.plan.wmsOperations.length === 0}
                  onClick={() => void handleApply()}
                >
                  {applying ? (
                    <>
                      <span className="loading loading-spinner loading-xs" />
                      Applying to WMS…
                    </>
                  ) : planState.plan.wmsOperations.length === 0 ? (
                    "All Lanes Already Match"
                  ) : (
                    `Confirm & Set Staging Lanes (${planState.plan.wmsOperations.length} calls)`
                  )}
                </button>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => window.close()}>
                  Close
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </main>
  );
}
