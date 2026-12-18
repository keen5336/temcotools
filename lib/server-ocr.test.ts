import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { OCR_FRAME_BYTES, OCR_FRAME_EDGE } from "./ocr-frame";
import { grayFrame, jpegBody, withOcrSlot } from "./server-ocr";

function upload(data: Buffer, type = "image/jpeg") {
  return new Request("https://test.local/api/scanner/ocr", {
    method: "POST", headers: { "Content-Type": type }, body: new Uint8Array(data),
  });
}
const jpeg = (width: number) => sharp({ create: { width, height: 50, channels: 3, background: "white" } })
  .jpeg().toBuffer();

test("camera endpoint caps streamed bytes and decoded dimensions before OCR", async () => {
  const good = await jpeg(320);
  await assert.rejects(jpegBody(upload(good, "image/png")), { status: 415 });
  await assert.rejects(jpegBody(upload(Buffer.alloc(OCR_FRAME_BYTES + 1))), { status: 413 });
  await assert.rejects(jpegBody(upload(Buffer.from("oops"))), { status: 422 });
  await assert.rejects(grayFrame(good.subarray(0, 40)), { status: 422 });
  await assert.rejects(grayFrame(await jpeg(OCR_FRAME_EDGE + 1)), { status: 422 });
  const { bitmap, mode } = await grayFrame(await jpegBody(upload(good)));
  assert.equal(mode, "11");
  const header = "P5\n320 50\n255\n";
  assert.equal(bitmap.subarray(0,header.length).toString(), header);
  assert.equal(bitmap.length, header.length + 320 * 50);
});

test("remote reads run at most once per operator and twice globally, then release capacity", async () => {
  let finish!: () => void;
  const waiting = new Promise<void>(resolve => { finish = resolve; });
  const first = withOcrSlot("first", () => waiting);
  await assert.rejects(withOcrSlot("first", async () => {}), { status: 429 });
  const second = withOcrSlot("second", () => waiting);
  await assert.rejects(withOcrSlot("third", async () => {}), { status: 429 });
  finish();
  await Promise.all([first, second]);
  await assert.rejects(withOcrSlot("third", async () => {throw Error("failure");}), /failure/);
  await assert.rejects(withOcrSlot("third", async () => {}), { status: 429 });
  assert.equal(await withOcrSlot("fourth", async () => "OK"), "OK");
});

test("serial processing uses a bounded single-line grayscale bitmap with a white border", async () => {
  const { bitmap: strip, mode } = await grayFrame(await jpeg(250), true);
  assert.equal(mode, "7");
  const header = "P5\n680 108\n255\n";
  assert.equal(strip.subarray(0, header.length).toString(), header);
  assert.equal(strip.length, header.length + 680 * 108);
  assert.equal(strip[header.length], 255);
  await assert.rejects(grayFrame(await jpeg(50), true), { status: 422 });
  await assert.rejects(grayFrame(await jpeg(OCR_FRAME_EDGE + 1), true), { status: 422 });
});
