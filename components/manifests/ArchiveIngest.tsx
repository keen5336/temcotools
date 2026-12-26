"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

export default function ArchiveIngest({ origin, nonce, allowed }: { origin: string; nonce: string; allowed: boolean }) {
  const [message, setMessage] = useState("Waiting for Route Planner…");
  const [path, setPath] = useState("/tools/manifests/history");
  const [done, setDone] = useState(false);
  useEffect(() => {
    const parent = window.opener;
    if (!parent) return;
    let next = 1, running = false, stopped = false;
    const reply = (id: number, result: object) => parent.postMessage({ ...result, type: "temco-archive-result", nonce, id }, origin);
    async function receive(event: MessageEvent) {
      const data = event.data;
      if (!allowed || stopped || event.origin !== origin || event.source !== parent || data?.nonce !== nonce) return;
      if (data.type === "temco-archive-pause") {
        stopped = true;
        setMessage("Sync stopped. Completed batches are saved. Resume from Route Planner.");
        return;
      }
      if (running || data.type !== "temco-archive" || data.id !== next ||
          !["start", "page", "details"].includes(data.payload?.action)) return;
      const id = next++;
      running = true;
      try {
        const res = await fetch("/api/manifests/archive", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data.payload) });
        const result = await res.json();
        if (!res.ok || !result.ok) throw new Error(result.error || "Unable to save Archive.");
        if (data.payload.action === "start") {
          setPath("/tools/manifests/history?from=" + data.payload.fromDay + "&to=" + data.payload.toDay);
          setMessage("Reading routes…");
        } else if (!stopped) {
          setMessage(result.saved + " of " + result.total + " routes saved · " + result.changed + " new or updated" +
            (result.remaining ? " · " + result.remaining + " awaiting stop details" : ""));
        }
        if (result.complete) { setDone(true); stopped = true; }
        reply(id, result);
      } catch (err) {
        const error = err instanceof Error ? err.message : "Sync interrupted.";
        setMessage(error);
        stopped = true;
        reply(id, { error });
      } finally { running = false; }
    }
    window.addEventListener("message", receive);
    reply(0, { ok: allowed, error: allowed ? null : "Sign in to TemcoTools as a manager or administrator, then retry." });
    return () => window.removeEventListener("message", receive);
  }, [origin, nonce, allowed]);
  return <main className="max-w-lg mx-auto p-6 space-y-4">
    <p className="text-sm opacity-65">Manifest Manager / Route History</p>
    <h1 className="text-2xl font-bold">{done ? "Archive saved" : "Archive Sync"}</h1>
    {allowed ? <>
      <p role="status">{message}</p>
      {!done && <p>Keep this window and Route Planner open during sync.</p>}
      <Link className="btn btn-primary" href={path} target="_blank">Open Route History ↗</Link>
    </> : <Link className="link" href="/signin">Sign in as a manager or administrator and retry from Route Planner.</Link>}
  </main>;
}
