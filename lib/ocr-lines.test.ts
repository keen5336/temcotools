import assert from "node:assert/strict";
import { test } from "node:test";
import { checkRead } from "./ocr-frame";
import { identifierLines, identifierPage, straighten } from "./ocr-lines";

function plate(tilt = 0) {
  const pixels = new Uint8Array(500 * 180).fill(170);
  function draw(left: number, top: number, height: number, count: number, rise = 0) {
    for (let i = 0; i < count; i++) {
      const x = left + i * height;
      for (let y = top + rise * i; y < top + rise * i + height; y++)
        pixels.fill(22, y * 500 + x, y * 500 + x + Math.floor(height * 0.64));
    }
  }
  draw(10, 56, 12, 6);
  draw(10, 122, 12, 6);
  draw(100, 30, 30, 12);
  draw(100, 100, 30, 9, tilt);
  return pixels;
}

test("isolate large printed identifiers from smaller captions and normalize the background", () => {
  const page = identifierPage(plate(), 500, 180, false)!;
  assert.equal(page.lines.length, 2);
  assert.ok(page.lines.every(b => b.x > 85 && b.h < 45));
  assert.equal(page.height, 160);
  assert.equal(page.pixels.length, page.width * page.height);
  assert.equal(page.pixels[0], 255);
  assert.ok(page.pixels.includes(0));
  assert.equal(page.sideways, false);
  assert.equal(identifierPage(plate(), 500, 180, true), null);
  assert.equal(identifierPage(new Uint8Array(90000), 500, 180, false), null);
});

test("straighten sloping serial rows in either direction", () => {
  for (const slope of [-2, 2]) {
    const pixels = plate(slope);
    const row = identifierLines(pixels, 500, 180).find(b => b.count === 9)!;
    assert.equal(Math.sign(row.rise), Math.sign(slope));
    const { data, height } = straighten(pixels, 500, row);
    assert.equal(data.length, row.w * height);
    for (let i = 0; i < 9; i++)
      assert.equal(data[Math.floor(height / 2) * row.w + 110 - row.x + i * 30], 22);
  }
});

test("both quarter turns expose the upright rows, including faint print", () => {
  const frame = plate().map(v => v === 22 ? 138 : 170);
  const page = identifierPage(frame, 500, 180, false)!;
  assert.ok(page.lines.some(row => row.count === 9));
  const turned = new Uint8Array(frame.length);
  for (let y = 0; y < 180; y++)
    for (let x = 0; x < 500; x++) turned[x * 180 + 179 - y] = frame[y * 500 + x];
  for (const pixels of [turned, turned.slice().reverse()]) {
    const rotated = identifierPage(pixels, 180, 500, false)!;
    assert.ok(rotated.sideways);
    assert.equal(rotated.height, 2 * page.height);
    assert.ok(rotated.lines.some(row => row.count === 9));
    assert.ok(rotated.pixels.includes(0));
  }
});

test("retry at most once on unexpected character counts, without inventing a correction", async () => {
  const calls: boolean[] = [];
  const read = async (original: boolean) => { calls.push(original); return "XT035701Z"; };
  assert.equal(await checkRead("XT035701Z", [9], read), "XT035701Z");
  assert.equal(await checkRead("XT0357016Z", [9], read), "XT035701Z\nXT0357016Z");
  assert.equal(await checkRead("XT0357016Z", [9], async () => ""), "XT0357016Z");
  assert.equal(await checkRead("APPLIANCES", [9], read), "XT035701Z");
  assert.deepEqual(calls, [false, true]);
});
