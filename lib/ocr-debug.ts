import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { OCR_FRAME_BYTES, OCR_FRAME_EDGE } from "./ocr-frame";

const limit = 9 * 1024 * 1024;
const lifetime = 24 * 60 * 60 * 1000;
const root = join(tmpdir(), "temco-ocr-debug");
const ownerKey = (user: string) => createHash("sha256").update(user).digest("hex").slice(0, 24);

export class DebugError extends Error {
  constructor(message: string, public status = 422) { super(message); }
}

export function debugEnabled() {
  return process.env.TEMCO_DEV_MODE === "copy" &&
    process.env.API_RELAY_PUBLIC_ORIGIN === "https://temco.dev.chronchive.com";
}

// Bound chunked uploads before parsing multipart data. Never trust client filenames.
async function readForm(req: Request) {
  const type = req.headers.get("content-type") || "";
  if (!type.startsWith("multipart/form-data;") || !req.body) throw new DebugError("Expected a capture pair.");
  const tooBig = new DebugError("Debug capture too large.", 413);
  if (Number(req.headers.get("content-length")) > limit) throw tooBig;
  const stream = req.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await stream.read();
      if (done) break;
      size += value.length;
      if (size > limit) { await stream.cancel(); throw tooBig; }
      parts.push(value);
    }
  } finally { stream.releaseLock(); }
  return new Response(new Uint8Array(Buffer.concat(parts, size)), { headers: { "content-type": type } })
    .formData().catch(() => { throw new DebugError("Invalid capture pair."); });
}

async function image(file: FormDataEntryValue | null, format: "jpeg" | "png") {
  const edge = format === "jpeg" ? OCR_FRAME_EDGE : 1600;
  if (!file || typeof file === "string" || file.type !== "image/" + format ||
      (format === "jpeg" && file.size > OCR_FRAME_BYTES)) throw new DebugError("Invalid image.");
  const bytes = Buffer.from(await file.arrayBuffer());
  const info = await sharp(bytes, { limitInputPixels: edge ** 2 }).metadata().catch(() => null);
  if (info?.format !== format || !info.width || !info.height || Math.max(info.width, info.height) > edge)
    throw new DebugError("Invalid image dimensions.");
  return { bytes, details: { width: info.width, height: info.height, bytes: bytes.length } };
}

async function entries(clearOwner?: string) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const keep: string[] = [];
  for (const name of await readdir(root)) {
    const [owner, timestamp] = name.split("-");
    if (owner === clearOwner || Number(timestamp) <= Date.now() - lifetime)
      await rm(join(root, name), { recursive: true, force: true });
    else keep.push(name);
  }
  return keep;
}

// Files live only in the isolated app container, outside the web root and
// database. Serialize writes and deletes to avoid races with in-flight scans.
let busy = false;
export async function debugCapture(req: Request, userId: string) {
  if (busy) throw new DebugError("Debug storage busy. Retry.", 429);
  busy = true;
  try {
    const owner = ownerKey(userId);
    if (req.method === "DELETE") { await entries(owner); return { count: 0 }; }
    const names = await entries();
    const count = names.filter(name => name.startsWith(owner + "-")).length;
    if (count >= 30 || names.length >= 60) throw new DebugError("Capture limit reached. Delete old captures.", 429);
    const form = await readForm(req);
    const png = await image(form.get("frame"), "png");
    const jpeg = await image(form.get("jpeg"), "jpeg");
    const field = (key: string, max = 80) => String(form.get(key) ?? "").slice(0, max);
    const now = Date.now(), id = randomUUID().slice(0, 8);
    const dir = join(root, owner + "-" + now + "-" + id);
    await mkdir(dir, { mode: 0o700 });
    try {
      await writeFile(join(dir, "frame.png"), png.bytes, { mode: 0o600 });
      await writeFile(join(dir, "compressed.jpg"), jpeg.bytes, { mode: 0o600 });
      await writeFile(join(dir, "result.json"), JSON.stringify({
        id, at: new Date(now).toISOString(), mode: field("mode"), focus: field("focus"),
        capture: field("capture"), source: field("source"), result: field("result", 4000),
        frame: png.details, jpeg: jpeg.details, elapsedMs: Number(field("elapsedMs")),
      }), { mode: 0o600 });
    } catch (err) {
      await rm(dir, { recursive: true, force: true });
      throw err;
    }
    setTimeout(() => { void rm(dir, { recursive: true, force: true }).catch(() => {}); }, lifetime).unref();
    return { id, count: count + 1 };
  } finally { busy = false; }
}
