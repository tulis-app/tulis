import { expect } from "vitest";

/** Repeats `unit` and cuts the result to exactly `size` characters. */
export function repeatToSize(unit: string, size: number): string {
  return unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
}

/** Milliseconds for one call. */
export function timeOnce(run: () => unknown): number {
  const started = performance.now();
  run();
  return performance.now() - started;
}

export interface BestTimeOptions {
  /** How many runs to take the best of. Default 3. */
  readonly runs?: number;
  /** Stop early once a run takes longer than this many ms. Default 1000. */
  readonly stopAfterMs?: number;
}

/**
 * Best (smallest) time of several runs, to damp noise. A run that is already
 * over `stopAfterMs` is a failure anyway, so a slow regression is not repeated.
 */
export function bestTime(
  run: () => unknown,
  options: BestTimeOptions = {},
): number {
  const runs = options.runs ?? 3;
  const stopAfterMs = options.stopAfterMs ?? 1000;
  let fastest = timeOnce(run);
  for (let count = 1; count < runs && fastest <= stopAfterMs; count += 1) {
    fastest = Math.min(fastest, timeOnce(run));
  }
  return fastest;
}

export interface LinearTimeCheck {
  /** Builds the input for a size outside the timer and returns the call to time. */
  readonly prepare: (size: number) => () => unknown;
  /** A small first run with a tight limit, so a quadratic regression fails fast. */
  readonly probe: { readonly size: number; readonly limitMs: number };
  /** Increasing sizes: the smallest, any middle ones, then the largest. */
  readonly sizes: readonly [small: number, ...rest: number[], large: number];
  /** Absolute limit for the smallest size. */
  readonly smallLimitMs: number;
  /** Absolute limit for the largest size. */
  readonly largeLimitMs: number;
  /** Allowed time growth over linear between the smallest size and each larger one. */
  readonly slack: number;
  /** Floor for growth limits, so tiny timings do not fail on noise. */
  readonly floorMs: number;
  /** Attempts, an integer from 1 to 5. Default 3. The check passes if one passes. */
  readonly attempts?: number;
}

const DEFAULT_ATTEMPTS = 3;

/** Checks an `attempts` option: an integer from 1 to 5, default 3. */
function resolveAttempts(attempts: number | undefined): number {
  const value = attempts ?? DEFAULT_ATTEMPTS;
  if (!Number.isInteger(value) || value < 1 || value > 5) {
    throw new Error(
      "attempts must be an integer from 1 to 5, got " + String(value),
    );
  }
  return value;
}

function describeTime(label: string, measured: number): string {
  return label + ": measured " + measured.toFixed(1) + " ms";
}

function describeFailure(
  label: string,
  measured: number,
  allowedMs: number,
): string {
  return (
    describeTime(label, measured) +
    ", allowed under " +
    allowedMs.toFixed(1) +
    " ms"
  );
}

/** Joins each attempt's failure into one message. */
function describeAllFailed(
  failures: readonly string[],
  header: string,
): string {
  const lines = failures.map(
    (text, index) => "  attempt " + String(index + 1) + ": " + text,
  );
  return header + ":\n" + lines.join("\n");
}

interface Measurement {
  readonly label: string;
  readonly measured: number;
  readonly allowed: number;
}

function isWithin(item: Measurement): boolean {
  return item.measured < item.allowed;
}

function describeMeasurement(item: Measurement): string {
  return describeFailure(item.label, item.measured, item.allowed);
}

/**
 * Asserts each measurement of the passing attempt against its limit, so a
 * pass is a real assertion (Vitest's `requireAssertions` counts it).
 */
function assertWithin(items: readonly Measurement[]): void {
  for (const item of items) {
    expect(item.measured, describeMeasurement(item)).toBeLessThan(item.allowed);
  }
}

/**
 * Measures one attempt: the probe, then every size. Stops at the first limit
 * that fails, so a failing attempt ends with its failing measurement.
 */
function measureLinearAttempt(check: LinearTimeCheck): Measurement[] {
  const { probe, sizes } = check;
  const items: Measurement[] = [];
  const add = (label: string, measured: number, allowed: number): boolean => {
    const item = { label, measured, allowed };
    items.push(item);
    return isWithin(item);
  };

  const probeTime = bestTime(check.prepare(probe.size), { runs: 2 });
  if (!add("probe, size " + String(probe.size), probeTime, probe.limitMs)) {
    return items;
  }

  const smallSize = sizes[0];
  const largeSize = sizes[sizes.length - 1];
  const smallTime = bestTime(check.prepare(smallSize));
  if (!add("size " + String(smallSize), smallTime, check.smallLimitMs)) {
    return items;
  }

  for (const size of sizes.slice(1)) {
    const measured = bestTime(check.prepare(size));
    const growthLimit = Math.max(
      smallTime * (size / smallSize) * check.slack,
      check.floorMs,
    );
    const allowed =
      size === largeSize
        ? Math.min(check.largeLimitMs, growthLimit)
        : growthLimit;
    if (!add("size " + String(size), measured, allowed)) {
      return items;
    }
  }
  return items;
}

/**
 * Probe first (best of two), then every size (best of three). Each size must
 * stay under its limit and grow no faster than linear times `slack`. The whole
 * sequence is one attempt; the check passes as soon as one of up to
 * `attempts` attempts passes, so a one-off stall does not fail it but a real
 * slowdown (slow every time) does.
 */
export function expectLinearTime(check: LinearTimeCheck): void {
  const attempts = resolveAttempts(check.attempts);
  const failures: string[] = [];
  for (let count = 0; count < attempts; count += 1) {
    const items = measureLinearAttempt(check);
    const failed = items.find((item) => !isWithin(item));
    if (failed === undefined) {
      assertWithin(items);
      return;
    }
    failures.push(describeMeasurement(failed));
  }
  expect.fail(
    describeAllFailed(
      failures,
      "timing failed on all " + String(attempts) + " attempts",
    ),
  );
}

export interface FasterThanOptions {
  /** Shown in the failure message. Default "call". */
  readonly label?: string;
  /** Timed calls per attempt; the best counts. Default 1. */
  readonly runs?: number;
  /** Attempts, an integer from 1 to 5. Default 3. */
  readonly attempts?: number;
}

function resolveRuns(runs: number | undefined): number {
  const value = runs ?? 1;
  if (!Number.isInteger(value) || value < 1) {
    throw new Error("runs must be a positive integer, got " + String(value));
  }
  return value;
}

function fasterThanMessage(
  label: string,
  failures: readonly number[],
  limitMs: number,
): string {
  const texts = failures.map((measured) =>
    describeFailure(label, measured, limitMs),
  );
  return describeAllFailed(
    texts,
    "timing failed on all " + String(texts.length) + " attempts",
  );
}

/**
 * Passes when one of up to `attempts` attempts finishes under `limitMs`. An
 * attempt is the best of `runs` calls; it stops early once a call is over the
 * limit.
 */
export function expectFasterThan(
  run: () => unknown,
  limitMs: number,
  options: FasterThanOptions = {},
): void {
  const attempts = resolveAttempts(options.attempts);
  const runs = resolveRuns(options.runs);
  const label = options.label ?? "call";
  const failures: number[] = [];
  for (let count = 0; count < attempts; count += 1) {
    const best = bestTime(run, { runs, stopAfterMs: limitMs });
    if (best < limitMs) {
      assertWithin([{ label, measured: best, allowed: limitMs }]);
      return;
    }
    failures.push(best);
  }
  expect.fail(fasterThanMessage(label, failures, limitMs));
}

async function timeOnceAsync(run: () => Promise<unknown>): Promise<number> {
  const started = performance.now();
  await run();
  return performance.now() - started;
}

/** Same as `expectFasterThan`, for a call that returns a promise. */
export async function expectFasterThanAsync(
  run: () => Promise<unknown>,
  limitMs: number,
  options: FasterThanOptions = {},
): Promise<void> {
  const attempts = resolveAttempts(options.attempts);
  const runs = resolveRuns(options.runs);
  const label = options.label ?? "call";
  const failures: number[] = [];
  for (let count = 0; count < attempts; count += 1) {
    let best = await timeOnceAsync(run);
    for (let done = 1; done < runs && best <= limitMs; done += 1) {
      best = Math.min(best, await timeOnceAsync(run));
    }
    if (best < limitMs) {
      assertWithin([{ label, measured: best, allowed: limitMs }]);
      return;
    }
    failures.push(best);
  }
  expect.fail(fasterThanMessage(label, failures, limitMs));
}
