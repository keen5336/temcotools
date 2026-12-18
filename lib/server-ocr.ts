import { execFile } from "node:child_process";
import sharp from "sharp";
import { identifierPage } from "./ocr-lines";
import { OCR_FRAME_BYTES, OCR_FRAME_EDGE, checkRead, pageMode } from "./ocr-frame";

export class OcrError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

// Bound the bytes even when a proxy forwards a chunked request.
export async function jpegBody(req: Request) {
  if (req.headers.get("content-type") !== "image/jpeg" || !req.body)
    throw new OcrError("Expected a JPEG camera frame.", 415);
  const tooLarge = new OcrError("Camera frame is too large.", 413);
  if (Number(req.headers.get("content-length")) > OCR_FRAME_BYTES) throw tooLarge;
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > OCR_FRAME_BYTES) {
        await reader.cancel();
        throw tooLarge;
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = Buffer.concat(chunks, size);
  if (bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255)
    throw new OcrError("Invalid camera frame.", 422);
  return bytes;
}

// Decode once, discard metadata, and pass a bounded grayscale bitmap on stdin.
// No user-supplied file names, disk writes, public image URLs or third-party APIs.
export async function grayFrame(jpeg: Buffer, singleLine = false) {
  try {
    const image = sharp(jpeg, { limitInputPixels: OCR_FRAME_EDGE ** 2, failOn: "warning" });
    const { width, height, format } = await image.metadata();
    if (format !== "jpeg" || !width || !height || Math.max(width, height) > OCR_FRAME_EDGE) throw Error();
    if (singleLine && width < 2 * height) throw Error();
    const gray = await image.greyscale().raw().toBuffer();
    const page = identifierPage(gray, width, height, singleLine);
    const raw = { width, height, channels: 1 as const };
    function frame(pixels: Uint8Array, w: number, h: number, aligned = false) {
      const bitmap = Buffer.concat([Buffer.from(`P5\n${w} ${h}\n255\n`), pixels]);
      return { bitmap, mode: pageMode(singleLine, aligned) };
    }
    if (page) return {
      ...frame(page.pixels, page.width, page.height, true),
      counts: page.lines.map(l => l.count),
      retry(original: boolean) {
        const alternate = original ? null : identifierPage(gray, width, height, singleLine, 34);
        return alternate ? frame(alternate.pixels, alternate.width, alternate.height, true) : frame(gray, width, height);
      },
    };
    if (!singleLine) return frame(gray, width, height);
    // Preserve the original one-line fallback for touching or broken letters.
    const { data, info } = await sharp(gray, { raw })
      .resize({ width: 660, height: Math.max(1, Math.round(440 * height / width)), fit: "fill" })
      .normalize().extend({ top: 10, bottom: 10, left: 10, right: 10, background: "white" })
      .greyscale().raw().toBuffer({ resolveWithObject: true });
    return frame(data, info.width, info.height);
  } catch { throw new OcrError("Could not read this camera frame.", 422); }
}

type Bitmap = { bitmap: Buffer; mode: string };

export async function recognizeFrame(input: Bitmap & { counts?: number[]; retry?: (original: boolean) => Bitmap }, signal: AbortSignal) {
  const started = Date.now();
  const text = await readBitmap(input, signal);
  const retry = input.retry;
  if (!retry || !input.counts || Date.now() - started > 2000) return text;
  try {
    return await checkRead(text, input.counts, original => readBitmap(retry(original), signal));
  } catch (error) {
    if (signal.aborted || !text.trim()) throw error;
    return text;
  }
}

function readBitmap({ bitmap, mode }: Bitmap, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = execFile("tesseract", ["stdin", "stdout", "-l", "eng", "--oem", "1",
      "--psm", mode, "--dpi", "200", "-c", "load_system_dawg=0", "-c", "load_freq_dawg=0"], {
      timeout: 8000, killSignal: "SIGKILL", maxBuffer: 64 * 1024, signal,
      env: { NODE_ENV: process.env.NODE_ENV, PATH: process.env.PATH, OMP_THREAD_LIMIT: "1" },
    }, (error, stdout) => {
      if (error) reject(new OcrError("Remote OCR unavailable. Retry or switch to Local.", 503));
      else resolve(stdout.slice(0, 4000));
    });
    // The process can exit or be cancelled before it finishes reading stdin.
    child.stdin?.on("error", () => child.kill("SIGKILL"));
    child.stdin?.end(bitmap);
  });
}

// This worker pool is shared by all scanner screens in the app process.
const active = new Set<string>();
const nextRead = new Map<string, number>();
export async function withOcrSlot<T>(userId: string, read: () => Promise<T>): Promise<T> {
  const now = Date.now();
  for (const [key, until] of nextRead) if (until <= now) nextRead.delete(key);
  if (active.size >= 2 || active.has(userId) || nextRead.has(userId))
    throw new OcrError("Remote OCR is busy. Try again in a moment.", 429);
  active.add(userId);
  nextRead.set(userId, now + 650);
  try { return await read(); }
  finally { active.delete(userId); }
}
