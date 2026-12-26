"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";

type IngestResult = {
  unchanged: boolean;
  snapshot: {
    id: string;
    manifestDate: string;
    revision: number;
    routeCount: number;
    stopCount: number;
    itemCount: number;
    physicalCount: number;
    serviceCount: number;
  };
  diffSummary: {
    added: number;
    removed: number;
    moved: number;
    changed: number;
    physicalAdded: number;
    physicalRemoved: number;
    physicalMoved: number;
    physicalChanged: number;
  };
};

export default function ManifestIngestClient({
  origin,
  nonce,
  approvedSite,
  displayName,
}: {
  origin: string;
  nonce: string;
  approvedSite: { relayId: string; name: string } | null;
  displayName: string | null;
}) {
  const [phase, setPhase] = useState<"waiting" | "saving" | "done" | "error">("waiting");
  const [error, setError] = useState("");
  const [result, setResult] = useState<IngestResult | null>(null);
  const handledRef = useRef(false);

  useEffect(() => {
    if (!approvedSite || !displayName) return;
    if (!window.opener) {
      const noOpenerTimer = window.setTimeout(() => {
        setPhase("error");
        setError("Open Connect Temco from the Route Planner dashboard or printed manifest and save from there.");
      }, 0);
      return () => window.clearTimeout(noOpenerTimer);
    }

    const onMessage = async (event: MessageEvent) => {
      if (handledRef.current) return;
      if (event.origin !== origin || event.source !== window.opener) return;
      const data = event.data as { type?: string; nonce?: string; payload?: unknown } | null;
      if (!data || data.type !== "temco-manifest-ingest-payload" || data.nonce !== nonce) return;
      handledRef.current = true;
      setPhase("saving");
      try {
        const res = await fetch("/api/manifests", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data.payload),
        });
        const json = (await res.json()) as { ok?: boolean; error?: string } & Partial<IngestResult>;
        if (!res.ok || !json.ok || !json.snapshot || !json.diffSummary) {
          throw new Error(json.error || `HTTP ${res.status}`);
        }
        const saved: IngestResult = {
          unchanged: Boolean(json.unchanged),
          snapshot: json.snapshot,
          diffSummary: json.diffSummary,
        };
        setResult(saved);
        setPhase("done");
        window.opener?.postMessage({ type: "temco-manifest-ingest-result", nonce, ok: true, result: saved }, origin);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Failed to save manifest.";
        setError(msg);
        setPhase("error");
        window.opener?.postMessage({ type: "temco-manifest-ingest-result", nonce, ok: false, error: msg }, origin);
      }
    };

    window.addEventListener("message", onMessage);
    window.opener.postMessage({ type: "temco-manifest-ingest-ready", nonce }, origin);

    const timer = window.setTimeout(() => {
      if (!handledRef.current) {
        setPhase("error");
        setError("Timed out waiting for manifest data from Route Planner. Close this window and retry from Route Planner.");
      }
    }, 15000);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
    };
  }, [approvedSite, displayName, nonce, origin]);

  return (
    <main className="max-w-lg mx-auto p-6 space-y-5">
      <h1 className="text-2xl font-semibold">Load Route Manifest</h1>

      {!approvedSite ? (
        <div className="alert alert-error">
          <span>This origin is not an approved API relay site. Open Connect Temco in Route Planner.</span>
        </div>
      ) : !displayName ? (
        <div className="space-y-4">
          <p>Sign into Temco Tools to save this manifest, then reload this window.</p>
          <div className="flex gap-2">
            <a className="btn btn-primary" href="/signin" target="_blank" rel="noopener noreferrer">
              Sign into Temco
            </a>
            <button className="btn" onClick={() => location.reload()}>
              I’m signed in — reload
            </button>
          </div>
        </div>
      ) : phase === "waiting" ? (
        <div className="flex items-center gap-3 text-base-content/80">
          <span className="loading loading-spinner loading-sm" />
          <span>Receiving manifest from {approvedSite.name}…</span>
        </div>
      ) : phase === "saving" ? (
        <div className="flex items-center gap-3 text-base-content/80">
          <span className="loading loading-spinner loading-sm" />
          <span>Saving manifest snapshot and computing diff…</span>
        </div>
      ) : phase === "error" ? (
        <div className="space-y-4">
          <div className="alert alert-error">
            <span>{error}</span>
          </div>
          <button className="btn" onClick={() => window.close()}>
            Close
          </button>
        </div>
      ) : result ? (
        <div className="space-y-4">
          <div className={`alert ${result.unchanged ? "alert-info" : "alert-success"}`}>
            <span>
              {result.unchanged
                ? `No changes since Rev #${result.snapshot.revision} for ${result.snapshot.manifestDate}.`
                : `Saved ${result.snapshot.manifestDate} — Rev #${result.snapshot.revision}!`}
            </span>
          </div>

          <div className="stats stats-vertical sm:stats-horizontal shadow w-full bg-base-100">
            <div className="stat py-3">
              <div className="stat-title">Routes</div>
              <div className="stat-value text-xl">{result.snapshot.routeCount}</div>
            </div>
            <div className="stat py-3">
              <div className="stat-title">Stops</div>
              <div className="stat-value text-xl">{result.snapshot.stopCount}</div>
            </div>
            <div className="stat py-3">
              <div className="stat-title">Items</div>
              <div className="stat-value text-xl">{result.snapshot.itemCount}</div>
              <div className="stat-desc">{result.snapshot.physicalCount} physical · {result.snapshot.serviceCount} svc/acc</div>
            </div>
          </div>

          {!result.unchanged && result.snapshot.revision > 1 && (
            <div className="flex flex-wrap gap-2 text-sm">
              <span className="badge badge-success">+{result.diffSummary.added} added ({result.diffSummary.physicalAdded} phys)</span>
              <span className="badge badge-error">-{result.diffSummary.removed} removed ({result.diffSummary.physicalRemoved} phys)</span>
              <span className="badge badge-warning">{result.diffSummary.moved} moved</span>
              <span className="badge badge-info">{result.diffSummary.changed} changed</span>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <Link
              className="btn btn-primary"
              href={`/tools/manifests?date=${encodeURIComponent(result.snapshot.manifestDate)}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open Manifest Manager
            </Link>
            <button className="btn" onClick={() => window.close()}>
              Close Window
            </button>
          </div>
        </div>
      ) : null}
    </main>
  );
}
