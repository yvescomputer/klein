import { performance } from "node:perf_hooks";

/** For tests that compare two speeds: a real slowdown fails every try, a busy machine only some. */
export const SPEED = { retry: 2 };

/**
 * Process CPU time (user + system, in ms) consumed by `run`.
 * Unlike wall-clock `performance.now()`, this excludes time the OS spent
 * descheduling the worker while other CI shards ran, so regressions still fail
 * the exact same budget without flaking under CPU contention.
 *
 * Windows counts CPU time in steps of about 16 ms, too coarse for these budgets
 * (a 2 ms run reads as 0 or 16), so it gets the wall clock.
 */
export function cpuMs(run: () => void): number {
  if (process.platform === "win32") {
    const start = performance.now();
    run();
    return performance.now() - start;
  }
  const before = process.cpuUsage();
  run();
  const delta = process.cpuUsage(before);
  return (delta.user + delta.system) / 1_000;
}

/** Warm up once, then return the median CPU time (ms) across `samples` runs. */
export function medianCpuMs(run: () => void, samples = 5): number {
  run();
  const times = Array.from({ length: samples }, () => cpuMs(run));
  times.sort((a, b) => a - b);
  return times[Math.floor(times.length / 2)]!;
}

/**
 * Interleave `baseline` and `optimized` after one warmup each and return the
 * CPU time of each one's best run and their ratio. A busy machine can only make
 * a run slower (shared caches, GC), so the best ones compare the code itself.
 */
export function compareCpuMs(
  baseline: () => void,
  optimized: () => void,
  samples = 5,
): { baselineMs: number; optimizedMs: number; speedup: number } {
  baseline();
  optimized();
  let baselineMs = Infinity;
  let optimizedMs = Infinity;
  for (let i = 0; i < samples; i += 1) {
    baselineMs = Math.min(baselineMs, cpuMs(baseline));
    optimizedMs = Math.min(optimizedMs, cpuMs(optimized));
  }
  return { baselineMs, optimizedMs, speedup: baselineMs / Math.max(optimizedMs, 0.01) };
}

/** Warm up once, then return the median wall-clock time (ms) for an async task. */
export async function medianWallMs(run: () => Promise<void>, samples = 5): Promise<number> {
  await run();
  const times: number[] = [];
  for (let i = 0; i < samples; i += 1) {
    const start = performance.now();
    await run();
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  return times[Math.floor(times.length / 2)]!;
}
