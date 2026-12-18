"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { compressFrame } from "./label-reader";

type Sample = {
  image: HTMLCanvasElement;
  jpeg?: Blob;
  focus: string;
  mode: string;
  capture: string;
  result: string;
  source: string;
  elapsedMs: number;
};
export type SaveSample = (sample: Sample) => Promise<void>;
const endpoint = "/api/scanner/debug";

export function useCaptureDebug() {
  const [active, setActive] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const until = useRef(0);
  const stop = useCallback(() => { until.current = 0; setActive(false); }, []);
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(stop, Math.max(0, until.current - Date.now()));
    return () => clearTimeout(timer);
  }, [active, stop]);

  const save = useCallback(async ({ image, jpeg, ...metadata }: Sample) => {
    if (Date.now() >= until.current) return;
    setBusy(true);
    setMessage("Saving…");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    try {
      const png = await new Promise<Blob | null>(resolve => image.toBlob(resolve, "image/png"));
      if (!png) throw Error();
      const body = new FormData();
      body.set("frame", png, "frame.png");
      body.set("jpeg", jpeg ?? await compressFrame(image, controller.signal, metadata.focus === "line"), "compressed.jpg");
      for (const [key, value] of Object.entries(metadata)) body.set(key, String(value));
      const response = await fetch(endpoint, { method: "POST", body, signal: controller.signal, redirect: "error" });
      const data = await response.json();
      if (response.ok && data.id) {
        setMessage(`Saved ${data.count}/30 · ${data.id}`);
        if (data.count >= 30) stop();
      } else {
        stop();
        setMessage(data.error || "Upload failed");
      }
    } catch {
      stop();
      setMessage("Upload failed");
    } finally { clearTimeout(timeout); setBusy(false); }
  }, [stop]);

  async function remove() {
    if (!window.confirm("Delete all scanner debug images saved by your account on dev?")) return;
    stop();
    setBusy(true);
    try {
      const response = await fetch(endpoint, { method: "DELETE", redirect: "error" });
      setMessage(response.ok ? "Captures deleted" : "Delete failed");
    } catch { setMessage("Delete failed"); }
    finally { setBusy(false); }
  }

  const enabled = typeof document !== "undefined" && document.documentElement.dataset.ocrDebug === "true";
  const controls = enabled && <div className="rounded-xl border border-amber-500/60 p-3 space-y-2">
    <label className="flex gap-2 items-center font-semibold">
      <input type="checkbox" className="size-5" checked={active} disabled={busy}
        onChange={e => {
          if (!e.target.checked) return stop();
          until.current = Date.now() + 15 * 60 * 1000;
          setActive(true); setMessage("");
        }} />
      Save debug captures on dev
    </label>
    <p className="text-sm">Uploads the visible scan area as PNG and JPEG, plus results, even with Local OCR.
      Keep customer details out of view. Stops on exit, after 15 minutes or at 30 captures.
      Dev deletes images within 24 hours.</p>
    <button type="button" className="btn btn-sm" disabled={busy} onClick={remove}>Delete my captures</button>
    {message && <p role="status" className="text-sm">{message}</p>}
  </div>;
  const banner = enabled && (active || busy || message.includes("failed")) &&
    <button type="button" className="bg-amber-300 text-slate-950 rounded-lg text-sm font-semibold min-h-8"
      onClick={active ? stop : () => setMessage("")}>
      Debug {active ? "on" : "off"} · {message || "Ready"} · {active ? "Stop" : "Dismiss"}
    </button>;
  return { controls, banner, stop, save: enabled && active ? save : undefined, busy };
}
