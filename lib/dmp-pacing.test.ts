import test from "node:test";
import assert from "node:assert/strict";
import { currentPace, pacingStats, tune, type Pace } from "./dmp-pacing";

const initial = currentPace(undefined, 0);
const fast = (p: Pace, dates = false) =>
  tune(
    p,
    Array.from({ length: p.limit }, () => ({ outcome: "ok" as const, elapsed: 400 })),
    p.lastAt,
    p.lastAt + 500,
    dates,
  );

test("ramps gradually to four with bounded history and resets after a pause", () => {
  let p = initial;
  const seen = new Map<number, number>();
  for (let i = 0; i < 25; i++) {
    seen.set(p.limit, p.delayMs);
    p = fast(p);
  }
  assert.deepEqual(
    [...seen],
    [
      [1, 200],
      [2, 100],
      [3, 50],
      [4, 0],
    ],
  );
  assert.equal(p.samples.length, 10);
  assert.equal(p.rates.length, 10);
  assert.deepEqual(pacingStats(p, p.lastAt), { limit: 4, delayMs: 0, responseMs: 400, perMinute: 480, retryMs: 0 });
  const reject = tune(p, [{ outcome: "rejected", elapsed: 5000 }], 13000, 18000, false);
  assert.equal(reject.limit, 4);
  assert.deepEqual(reject.samples, p.samples);
  const slow = tune(
    p,
    [
      { outcome: "ok", elapsed: 2200 },
      { outcome: "ok", elapsed: 300 },
    ],
    13000,
    15200,
    false,
  );
  assert.deepEqual([slow.limit, slow.delayMs], [2, 300]);
  assert.deepEqual(currentPace(p, 60000), initial);
});

test("dates stay serial and transient errors reduce concurrency and respect longer cooldowns", () => {
  let p = initial;
  for (let i = 0; i < 10; i++) p = fast(p, true);
  assert.equal(p.limit, 1);
  p = tune({ ...p, limit: 4 }, [{ outcome: "busy", elapsed: 100 }], 5000, 5100, false);
  assert.deepEqual([p.limit, p.retryAt], [1, 7100]);
  p = tune(p, [{ outcome: "busy", elapsed: 100 }], 7100, 7200, false);
  assert.equal(p.retryAt, 11200);
  p = tune(p, [{ outcome: "busy", elapsed: 100, retryAfter: 60000 }], 11200, 11300, false);
  assert.equal(p.retryAt, 71300);
  assert.equal(pacingStats(currentPace(p, 61300), 61300).retryMs, 10000);
  assert.equal(currentPace(p, 71301).failures, 3);
  assert.equal(fast(p).failures, 0);
});
