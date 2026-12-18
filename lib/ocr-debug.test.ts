import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";

test("debug is restricted to dev copy, stores exact pairs and deletes only the owner's captures", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ocr-test-"));
  const overrides = { TMPDIR: dir, TEMCO_DEV_MODE: "copy", API_RELAY_PUBLIC_ORIGIN: "https://test.local" };
  const original = { ...process.env };
  Object.assign(process.env, overrides);
  try {
    const { debugCapture, debugEnabled } = await import("./ocr-debug");
    assert.equal(debugEnabled(), false);
    process.env.API_RELAY_PUBLIC_ORIGIN = "https://temco.dev.chronchive.com";
    assert.equal(debugEnabled(), true);
    process.env.TEMCO_DEV_MODE = "live";
    assert.equal(debugEnabled(), false);
    process.env.TEMCO_DEV_MODE = "copy";
    const image = sharp({ create: { width: 200, height: 50, channels: 3, background: "white" } });
    const png = await image.png().toBuffer(), jpg = await image.jpeg().toBuffer();
    const form = new FormData();
    const post = () => new Request("https://test.local", { method: "POST", body: form });
    const clear = new Request("https://test.local", { method: "DELETE" });
    await assert.rejects(debugCapture(post(), "one"), { status: 422 });
    form.set("frame", new Blob([new Uint8Array(png)], { type: "image/png" }), "frame");
    form.set("jpeg", new Blob([new Uint8Array(jpg)], { type: "image/jpeg" }), "jpeg");
    assert.equal((await debugCapture(post(), "one")).count, 1);
    const root = join(dir, "temco-ocr-debug");
    const [name] = await readdir(root);
    assert.deepEqual(await readFile(join(root, name, "frame.png")), png);
    assert.deepEqual(await readFile(join(root, name, "compressed.jpg")), jpg);
    await debugCapture(clear, "other");
    assert.equal((await readdir(root)).length, 1);
    await debugCapture(clear, "one");
    assert.equal((await readdir(root)).length, 0);
  } finally {
    for (const key of Object.keys(overrides)) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
    await rm(dir, { recursive: true, force: true });
  }
});
