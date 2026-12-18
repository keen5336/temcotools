// Server-owned, bounded rolling state on the run. Older plans have no samples.
export type Pace = {
  limit: number;
  delayMs: number;
  samples: number[];
  steady: number;
  failures: number;
  retryAt: number;
  lastAt: number;
  rates: { count: number; elapsed: number }[];
};
export type PacingStats = Pick<Pace, "limit" | "delayMs"> & {
  responseMs: number | null;
  perMinute: number | null;
  retryMs: number;
};
export type Timing = { elapsed: number; outcome: "ok" | "rejected" | "busy" | "error"; retryAfter?: number };

const initial = (): Pace => ({
  limit: 1,
  delayMs: 200,
  samples: [],
  steady: 0,
  failures: 0,
  retryAt: 0,
  lastAt: 0,
  rates: [],
});
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;

export function currentPace(saved: Pace | undefined, now: number): Pace {
  if (!saved) return initial();
  // Don't inherit a fast setting after a long pause or count operator idle time.
  if (now - Math.max(saved.lastAt, saved.retryAt) > 30000) return initial();
  return saved;
}
export function pacingStats(p: Pace, now: number): PacingStats {
  const count = p.rates.reduce((n, x) => n + x.count, 0);
  const elapsed = p.rates.reduce((n, x) => n + x.elapsed, 0);
  return {
    limit: p.limit,
    delayMs: p.delayMs,
    responseMs: p.samples.length ? Math.round(mean(p.samples)) : null,
    perMinute: count >= 3 && elapsed > 0 ? Math.max(1, Math.round((60000 * count) / elapsed)) : null,
    retryMs: Math.max(0, p.retryAt - now),
  };
}

// Observe a group only after its requests settle, so fast replies cannot mask a slow peer.
export function tune(previous: Pace, timings: Timing[], started: number, now: number, dates: boolean): Pace {
  const p = { ...previous, lastAt: now, retryAt: 0 };
  const count = timings.filter((t) => t.outcome === "ok" || t.outcome === "rejected").length;
  const from = previous.lastAt && started - previous.lastAt < 10000 ? previous.lastAt : started;
  p.rates = [...previous.rates, { count, elapsed: Math.max(1, now - from) }].slice(-10);
  const busy = timings.filter((t) => t.outcome === "busy");
  if (busy.length) {
    p.failures++;
    p.retryAt =
      now + Math.max(Math.min(60000, 2000 * 2 ** (p.failures - 1)), ...busy.map((t) => t.retryAfter ?? 0));
    p.limit = 1;
    p.delayMs = 200;
    p.steady = 0;
    p.samples = [];
    return p;
  }
  if (timings.some((t) => t.outcome === "error")) {
    return { ...initial(), lastAt: now };
  }
  p.failures = 0;
  // Date reports are much larger and have a separate, serial phase.
  const clean = timings.filter((t) => t.outcome === "ok").map((t) => t.elapsed);
  if (!clean.length) return p;
  p.samples = [...previous.samples, ...clean].slice(-10);
  if (dates) return p;

  const average = mean(p.samples);
  const spike = previous.samples.length >= 3 && mean(clean) > Math.max(900, mean(previous.samples) * 1.7);
  if (spike || Math.max(...clean) >= 2000 || average > 1500) {
    p.limit = Math.min(2, Math.max(1, p.limit - 1));
    p.delayMs = 300;
    p.steady = 0;
    return p;
  }
  p.steady += clean.length;
  if (p.steady >= 3) {
    const target = average <= 850 ? 4 : average <= 1050 ? 3 : average <= 1300 ? 2 : 1;
    if (p.limit < target) {
      p.limit++;
      p.steady = 0;
    } else if (p.limit > target) {
      p.limit = target;
      p.steady = 0;
    }
    p.delayMs = [0, 200, 100, 50, 0][p.limit];
  }
  return p;
}
