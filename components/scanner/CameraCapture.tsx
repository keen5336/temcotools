"use client";

import { useEffect, useRef, useState } from "react";
import type { OcrMode } from "@/lib/ocr-frame";
import { frame, type labelReader, readBarcodes } from "./label-reader";
import ScannerMenu from "./ScannerMenu";
import type { SaveSample } from "./useCaptureDebug";

type Props = {
  saveSample?: SaveSample;
  ocr: OcrMode;
  singleLine: boolean;
  chooseOcr: (mode: OcrMode) => void;
  chooseArea: (singleLine: boolean) => void;
  stored: boolean;
  acquire: () => ReturnType<typeof labelReader>;
  release: (reader: ReturnType<typeof labelReader>) => void;
  lookup: boolean;
  onRead: (text: string, codes: string[], signal: AbortSignal, photo: HTMLCanvasElement, barcodeOnly?: boolean) => Promise<boolean>;
};

const option = "min-h-11 flex-1 rounded-lg text-sm font-semibold aria-pressed:bg-sky-300 aria-pressed:text-slate-950";
const gear = <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none"
  stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
  <path d="M10 2h4l.6 2.6 1.9 1.1 2.6-.8 2 3.5-2 1.9v3.4l2 1.9-2 3.5-2.6-.8-1.9 1.1L14 22h-4l-.6-2.6-1.9-1.1-2.6.8-2-3.5 2-1.9v-3.4l-2-1.9 2-3.5 2.6.8 1.9-1.1Z"/>
  <circle cx="12" cy="12" r="3.4"/>
</svg>;

export default function CameraCapture({ ocr, singleLine, chooseOcr, chooseArea, stored, acquire, release, lookup, onRead, saveSample }: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const guide = useRef<HTMLDivElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [retry, setRetry] = useState(0);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [settings, setSettings] = useState(false);

  // Changing read area, OCR engine or orientation leaves the preview running.
  useEffect(() => {
    const el = video.current;
    if (!el) return;
    let active = true;
    let stream: MediaStream | undefined;
    function stop() {
      active = false;
      pending.current?.abort();
      stream?.getTracks().forEach(t => t.stop());
      if (el) el.srcObject = null;
    }
    function fail(message: string) {
      if (!active) return;
      stop();
      setReady(false);
      setStatus("");
      setError(message);
    }
    async function open() {
      if (!el) return;
      if (!navigator.mediaDevices?.getUserMedia) return fail("Camera unavailable. Try Manual or Scanner.");
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: {
          facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 },
        } });
        if (!active) { stream.getTracks().forEach(t => t.stop()); return; }
        stream.getVideoTracks()[0].addEventListener("ended", () => fail("Camera disconnected."), { once: true });
        el.srcObject = stream;
        await el.play();
        if (active) setReady(true);
      } catch (err) {
        fail(err instanceof DOMException && err.name === "NotAllowedError" ?
          "Allow camera access in your browser, or switch to Manual." : "Camera unavailable. Close other camera apps and retry.");
      }
    }
    void open();
    return stop;
  }, [retry]);

  async function capture() {
    const el = video.current;
    const stream = el?.srcObject;
    if (!el || !stream || !ready || pending.current || settings || !el.videoWidth || el.readyState < 2) return;
    const controller = new AbortController();
    pending.current = controller;
    const current = () => el.srcObject === stream;
    const started = Date.now();
    const source = el.videoWidth + "x" + el.videoHeight;
    let image: HTMLCanvasElement | undefined, jpeg: Blob | undefined;
    const record = (result: string, mode: string) => image && saveSample?.({
      image, jpeg, mode, source, result, capture: "tap",
      focus: singleLine ? "line" : "whole", elapsedMs: Date.now() - started,
    });
    const reader = acquire();
    try {
      image = frame(el, guide.current);
      el.pause();
      setStatus("Checking barcode…");
      const codes = await readBarcodes(image, singleLine);
      if (!current()) return;
      if (lookup && codes.length) setStatus("Checking inventory…");
      if (codes.length && await onRead("", codes, controller.signal, image, true)) {
        void record(codes.join("\n"), "barcode");
        return;
      }
      if (!current()) return;
      setStatus(ocr === "remote" ? "Reading on TemcoTools…" : "Reading on this device…");
      const text = await reader.readText(image, singleLine, blob => { jpeg = blob; }).catch(err => {
        // A readable barcode can still identify the unit if OCR is offline.
        if (!lookup || !codes.length) throw err;
        release(reader);
        return "";
      });
      if (!current()) return;
      if (saveSample) {
        setStatus("Saving debug capture…");
        await record(text, ocr);
      }
      if (!current()) return;
      if (lookup) setStatus("Checking inventory…");
      await onRead(text, codes, controller.signal, image);
    } catch (err) {
      if (current() && saveSample) await record("Read failed", ocr);
      if (!current()) return;
      release(reader);
      setStatus("");
      setReady(false);
      setError(err instanceof Error ? err.message : "Unable to read this label.");
      (stream as MediaStream).getTracks().forEach(t => t.stop());
      el.srcObject = null;
    } finally { pending.current = null; }
  }

  return <div className="relative flex min-h-0 flex-1 flex-col landscape:flex-row">
    <div className="relative min-h-0 min-w-0 flex-1">
      <div className="absolute inset-0 overflow-hidden rounded-2xl bg-black">
        <video ref={video} muted autoPlay playsInline className="absolute inset-0 h-full w-full object-cover" />
        {singleLine && <div ref={guide} className="pointer-events-none absolute top-1/2 left-[4%] w-[92%] aspect-[5/1] max-h-[65%] -translate-y-1/2 rounded-md ring-2 ring-sky-300 shadow-[0_0_0_100vmax_#020617a6]" />}
        {error ? <div className="absolute inset-0 grid place-content-center gap-3 text-center p-4 bg-slate-900">
          <p role="alert">{error}</p>
          <button type="button" className="btn justify-self-center" onClick={() => { setError(""); setRetry(n => n + 1); }}>Retry camera</button>
        </div> : (status || !ready) && <div role="status" className="absolute inset-0 grid place-items-center bg-black/35">
          <span className="rounded-full bg-slate-950/85 px-4 py-2 text-sm">{status || "Opening camera…"}</span>
        </div>}
      </div>
      <ScannerMenu label="Camera settings" icon={gear} open={settings} setOpen={setSettings} camera disabled={!!status}>
        <div role="group" aria-label="OCR processing" className="flex rounded-xl bg-slate-800 p-1">
          {(["remote", "local"] as const).map(m => <button key={m} type="button" aria-pressed={ocr === m}
            className={option} onClick={() => chooseOcr(m)}>{m === "remote" ? "Remote" : "Local"}</button>)}
        </div>
        <div role="group" aria-label="Read area" className="mt-2 flex rounded-xl bg-slate-800 p-1">
          {["Whole label", "Single line"].map((name, i) => <button key={name} type="button" aria-pressed={singleLine === !!i}
            className={option} onClick={() => chooseArea(!!i)}>{name}</button>)}
        </div>
        <p className="px-1 pt-2 text-xs text-slate-300">{ocr === "remote" ? "Sends a compressed image to TemcoTools for OCR." : "Reads text on this device."}
          {!stored && " Settings apply only to this session."}</p>
      </ScannerMenu>
    </div>
    <div className="grid h-20 shrink-0 place-items-center landscape:h-auto landscape:w-20">
      <button type="button" aria-label="Take photo" disabled={!ready || !!status || !!error} onClick={capture}
        className="grid size-16 place-items-center rounded-full border-[3px] border-white p-1 disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-sky-300">
        <span className="size-full rounded-full bg-white transition-transform active:scale-90"/>
      </button>
    </div>
  </div>;
}
