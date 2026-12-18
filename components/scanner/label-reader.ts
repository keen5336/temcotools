import { identifierPage } from "@/lib/ocr-lines";
import { OCR_FRAME_BYTES, OCR_FRAME_EDGE, checkRead, pageMode, type OcrMode } from "@/lib/ocr-frame";

// Only the pinned local modules are loaded, and only on the camera path.
type OCRWorker = {
  setParameters: (p: Record<string, string>) => Promise<void>;
  recognize: (canvas: HTMLCanvasElement) => Promise<{ data: { text: string } }>;
  terminate: () => Promise<void>;
};
type Reader = {
  createWorker: (language: string, engine: number, options: object) => Promise<OCRWorker>;
  decode: (image: HTMLCanvasElement) => { rawText: string }[];
};
function load(file: string): Promise<Reader> {
  const path = "/label-reader/" + file + ".mjs";
  return import(/* webpackIgnore: true */ /* turbopackIgnore: true */ path);
}

// Try the entire visible frame first. A label at the bottom of a box can
// be missed if the decoder samples the center or finds a different code.
export async function readBarcodes(canvas: HTMLCanvasElement, singleLine = false) {
  try {
    const { decode } = await load("zxing");
    const codes = decode(canvas).map(r => r.rawText.trim()).filter(Boolean);
    if (codes.length) return codes;
    const strip = document.createElement("canvas");
    strip.width = canvas.width;
    strip.height = Math.ceil(canvas.height / 3);
    const ctx = strip.getContext("2d");
    if (ctx) {
      ctx.drawImage(canvas, 0, singleLine ? -strip.height : strip.height - canvas.height);
      if (singleLine) {
        // Narrow white margins on a dark carton can disrupt adaptive thresholding.
        // Retry the middle band in black and white, leaving the OCR frame intact.
        const pixels = ctx.getImageData(0, 0, strip.width, strip.height);
        const rgba = pixels.data;
        for (let i = 0; i < rgba.length; i += 4) {
          const gray = (rgba[i] + 2 * rgba[i + 1] + rgba[i + 2]) / 4;
          rgba[i] = rgba[i + 1] = rgba[i + 2] = gray < 128 ? 0 : 255;
        }
        ctx.putImageData(pixels, 0, 0);
      }
      return decode(strip).map(r => r.rawText.trim()).filter(Boolean);
    }
  } catch { /* Printed text is still available. */ }
  return [];
}

// Only Local OCR touches the pixels here. Remote runs the same row detector
// on the server to keep this work off slower handhelds.
function localPage(canvas: HTMLCanvasElement, singleLine: boolean, pitch = 38) {
  const { width, height } = canvas;
  const rgba = canvas.getContext("2d")?.getImageData(0, 0, width, height).data;
  if (!rgba) return null;
  const gray = new Uint8Array(width * height);
  for (let i = 0; i < gray.length; i++)
    gray[i] = (rgba[4 * i] + 2 * rgba[4 * i + 1] + rgba[4 * i + 2]) >> 2;
  const page = identifierPage(gray, width, height, singleLine, pitch);
  if (!page) return null;
  const output = document.createElement("canvas");
  output.width = page.width;
  output.height = page.height;
  const ctx = output.getContext("2d");
  if (!ctx) return null;
  const aligned = ctx.createImageData(page.width, page.height);
  for (let i = 0; i < page.pixels.length; i++) {
    aligned.data[4 * i] = aligned.data[4 * i + 1] = aligned.data[4 * i + 2] = page.pixels[i];
    aligned.data[4 * i + 3] = 255;
  }
  ctx.putImageData(aligned, 0, 0);
  return { output, counts: page.lines.map(l => l.count) };
}

export function labelReader(mode: OcrMode) {
  const controller = new AbortController();
  let disposed = false;
  let worker: Promise<OCRWorker> | undefined;
  let fail: (error: Error) => void = () => {};
  async function start() {
    const { createWorker } = await load("tesseract");
    if (disposed) throw Error("Stopped");
    const base = location.origin + "/label-reader/tesseract/";
    const engine = await createWorker("eng", 1, {
      workerBlobURL: false, workerPath: base + "worker.min.js",
      corePath: base + "core/", langPath: base + "lang", cacheMethod: "none",
      errorHandler: () => fail(Error("Text recognition failed. Try again or use Manual.")),
    });
    if (disposed) { await engine.terminate(); throw Error("Stopped"); }
    return engine;
  }
  return {
    mode,
    async readText(canvas: HTMLCanvasElement, singleLine = false, onJpeg?: (image: Blob) => void) {
      if (disposed) throw Error("Stopped");
      if (mode === "remote") return remoteText(canvas, controller.signal, singleLine, onJpeg);
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        const unavailable = new Promise<never>((_, reject) => {
          fail = reject;
          timeout = setTimeout(() => reject(Error("Reading took too long. Try again or use Manual.")), 45000);
        });
        worker ??= start();
        const result = await Promise.race([worker.then(async w => {
          const aligned = localPage(canvas, singleLine);
          await w.setParameters({ tessedit_pageseg_mode: pageMode(singleLine, !!aligned) });
          const { data: { text } } = await w.recognize(aligned?.output ?? canvas);
          if (!aligned || disposed) return text;
          return checkRead(text, aligned.counts, async original => {
            const retry = original ? null : localPage(canvas, singleLine, 34);
            await w.setParameters({ tessedit_pageseg_mode: pageMode(singleLine, !!retry) });
            return (await w.recognize(retry?.output ?? canvas)).data.text;
          });
        }), unavailable]);
        return result;
      } finally { clearTimeout(timeout); }
    },
    stop() {
      if (disposed) return;
      disposed = true;
      controller.abort();
      fail(Error("Stopped"));
      void worker?.then(w => w.terminate()).catch(() => {});
    },
  };
}

// Match the visible, centered object-fit:cover preview. Limit pixels on
// high-resolution phones before sending the image to the worker.
export function frame(video: HTMLVideoElement, guide: HTMLElement | null = null) {
  const view = video.getBoundingClientRect();
  const crop = guide?.getBoundingClientRect() ?? view;
  const pixels = Math.min(video.videoWidth / view.width, video.videoHeight / view.height);
  const w = crop.width * pixels, h = crop.height * pixels;
  if (!w || !h) throw Error("Wait for the camera to focus.");
  const scale = Math.min(1, (guide ? OCR_FRAME_EDGE : 1600) / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("Camera capture unavailable.");
  ctx.drawImage(video, (video.videoWidth - view.width * pixels) / 2 + (crop.left - view.left) * pixels,
    (video.videoHeight - view.height * pixels) / 2 + (crop.top - view.top) * pixels,
    w, h, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function jpeg(image: HTMLCanvasElement, quality: number) {
  return new Promise<Blob>((resolve, reject) => image.toBlob(blob => {
    if (blob?.type === "image/jpeg") resolve(blob);
    else reject(Error("Unable to compress the frame. Try Local OCR."));
  }, "image/jpeg", quality));
}

// The video frame is already cropped to the viewfinder. Upload only a
// re-encoded, bounded copy, even if the phone has a very large sensor.
export async function compressFrame(frame: HTMLCanvasElement, signal: AbortSignal, singleLine = false) {
  const output = document.createElement("canvas");
  for (const [edge, quality] of [[OCR_FRAME_EDGE, singleLine ? 0.94 : 0.82], [960, 0.68], [720, 0.6]]) {
    signal.throwIfAborted();
    const scale = Math.min(1, edge / Math.max(frame.width, frame.height));
    output.width = Math.max(1, Math.round(frame.width * scale));
    output.height = Math.max(1, Math.round(frame.height * scale));
    const ctx = output.getContext("2d");
    if (!ctx) break;
    ctx.drawImage(frame, 0, 0, output.width, output.height);
    const blob = await jpeg(output, quality);
    if (blob.size <= OCR_FRAME_BYTES) return blob;
  }
  throw Error("Frame too large. Move closer or use Local OCR.");
}

async function remoteText(canvas: HTMLCanvasElement, signal: AbortSignal, singleLine: boolean, onJpeg?: (image: Blob) => void) {
  const body = await compressFrame(canvas, signal, singleLine);
  signal.throwIfAborted();
  onJpeg?.(body);
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, 12000);
  try {
    const response = await fetch("/api/scanner/ocr" + (singleLine ? "?focus=line" : ""), {
      method: "POST", body, signal: controller.signal, redirect: "error", cache: "no-store",
    }).catch(() => { throw Error("Cannot reach TemcoTools. Retry or choose Local OCR."); });
    const data = await response.json().catch(() => null);
    if (!response.ok || typeof data?.text !== "string")
      throw Error(data?.error || "Remote OCR failed. Retry or choose Local OCR.");
    return data.text as string;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}
