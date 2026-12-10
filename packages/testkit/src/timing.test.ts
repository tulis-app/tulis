import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bestTime,
  expectFasterThan,
  expectFasterThanAsync,
  expectLinearTime,
  repeatToSize,
  timeOnce,
} from "./timing.js";

/** Busy-waits so the duration does not depend on how fast the machine is. */
function spin(ms: number): void {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    // wait
  }
}

describe("repeatToSize", () => {
  it("repeats the unit and cuts to the exact size", () => {
    expect(repeatToSize("abc", 7)).toBe("abcabca");
    expect(repeatToSize("abc", 6)).toBe("abcabc");
    expect(repeatToSize("abc", 2)).toBe("ab");
    expect(repeatToSize("abc", 0)).toBe("");
  });

  it("returns exactly the requested length for a long unit", () => {
    expect(repeatToSize("x".repeat(999), 5000)).toHaveLength(5000);
  });
});

describe("timeOnce and bestTime", () => {
  it("measures one call in milliseconds", () => {
    const took = timeOnce(() => {
      spin(5);
    });
    expect(took).toBeGreaterThanOrEqual(5);
    expect(took).toBeLessThan(200);
  });

  it("takes the best of the runs", () => {
    const durations = [20, 2, 10];
    let calls = 0;
    const best = bestTime(() => {
      spin(durations[calls] ?? 0);
      calls += 1;
    });
    expect(calls).toBe(3);
    expect(best).toBeGreaterThanOrEqual(2);
    expect(best).toBeLessThan(10);
  });

  it("stops early once a run is over stopAfterMs", () => {
    let calls = 0;
    const best = bestTime(
      () => {
        calls += 1;
        spin(15);
      },
      { stopAfterMs: 10 },
    );
    expect(calls).toBe(1);
    expect(best).toBeGreaterThanOrEqual(15);
  });

  it("honours the runs option", () => {
    let calls = 0;
    bestTime(
      () => {
        calls += 1;
      },
      { runs: 2 },
    );
    expect(calls).toBe(2);
  });
});

describe("expectLinearTime", () => {
  const base = {
    probe: { size: 100, limitMs: 50 },
    sizes: [200, 400, 800],
    smallLimitMs: 100,
    largeLimitMs: 500,
    slack: 1.5,
    floorMs: 1,
  } as const;

  it("passes for a linear function", () => {
    expectLinearTime({
      ...base,
      prepare: (size) => () => {
        spin(size / 50);
      },
    });
  });

  it("fails for a quadratic function and names the size", () => {
    const quadratic = {
      ...base,
      prepare: (size: number) => () => {
        spin((size * size) / 20000);
      },
    };
    expect(() => {
      expectLinearTime(quadratic);
    }).toThrow(/size (400|800): measured/);
  });

  it("fails at the probe for a very slow function", () => {
    const preparedSizes: number[] = [];
    const slow = {
      ...base,
      probe: { size: 100, limitMs: 5 },
      prepare: (size: number) => {
        preparedSizes.push(size);
        return () => {
          spin(20);
        };
      },
    };
    expect(() => {
      expectLinearTime(slow);
    }).toThrow(/probe, size 100: measured/);
    // Every attempt stops at the probe, so only the probe is prepared.
    expect(preparedSizes).toEqual([100, 100, 100]);
  });

  it("builds the input outside the timer", () => {
    expectLinearTime({
      ...base,
      prepare: (size) => {
        spin(30);
        return () => {
          spin(size / 100);
        };
      },
    });
  });
});

/** A virtual clock: work moves it forward, so no test depends on real speed. */
let virtualNow = 0;
function useVirtualClock(): void {
  virtualNow = 0;
  vi.spyOn(performance, "now").mockImplementation(() => virtualNow);
}
function work(ms: number): void {
  virtualNow += ms;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("expectLinearTime attempts", () => {
  const base = {
    probe: { size: 100, limitMs: 50 },
    sizes: [200, 400, 800],
    smallLimitMs: 100,
    largeLimitMs: 500,
    slack: 1.5,
    floorMs: 1,
  } as const;

  /** Linear work, except attempts listed in `slow` take 2000 ms per call. */
  function withSlowAttempts(slow: readonly number[]) {
    let attempt = 0;
    const calls: number[] = [];
    const prepare = (size: number): (() => void) => {
      if (size === base.probe.size) {
        attempt += 1;
      }
      const current = attempt;
      return () => {
        calls.push(size);
        work(slow.includes(current) ? 2000 : size / 50);
      };
    };
    return { prepare, calls };
  }

  it("passes when only the first attempt is slow", () => {
    useVirtualClock();
    const { prepare } = withSlowAttempts([1]);
    expectLinearTime({ ...base, prepare });
  });

  it("passes when the first two attempts are slow and the third is fast", () => {
    useVirtualClock();
    const { prepare } = withSlowAttempts([1, 2]);
    expectLinearTime({ ...base, prepare });
  });

  it("fails when every attempt is slow and names every attempt", () => {
    useVirtualClock();
    const { prepare } = withSlowAttempts([1, 2, 3]);
    let message = "";
    try {
      expectLinearTime({ ...base, prepare });
    } catch (error) {
      message = error instanceof Error ? error.message : "";
    }
    expect(message).toContain("timing failed on all 3 attempts:");
    expect(message).toMatch(/\n {2}attempt 1: probe, size 100: measured/);
    expect(message).toMatch(/\n {2}attempt 2: probe, size 100: measured/);
    expect(message).toMatch(/\n {2}attempt 3: probe, size 100: measured/);
    expect(message).toContain("allowed under 50.0 ms");
  });

  it("with attempts 1 fails on the first slow attempt", () => {
    useVirtualClock();
    const { prepare } = withSlowAttempts([1]);
    expect(() => {
      expectLinearTime({ ...base, prepare, attempts: 1 });
    }).toThrow(/timing failed on all 1 attempts:\n {2}attempt 1: probe/);
  });

  it("honours a larger attempts value", () => {
    useVirtualClock();
    const { prepare } = withSlowAttempts([1, 2, 3, 4]);
    expectLinearTime({ ...base, prepare, attempts: 5 });
  });

  it("stops an attempt at its first failing measurement", () => {
    useVirtualClock();
    const { prepare, calls } = withSlowAttempts([1, 2]);
    expectLinearTime({ ...base, prepare });
    // Each failed attempt stops after one probe call (2000 ms is over the
    // limit). The third attempt runs the probe twice, then three calls for
    // each of the three sizes.
    expect(calls.slice(0, 2)).toEqual([100, 100]);
    expect(calls).toHaveLength(2 + 2 + 3 * 3);
  });

  it("reports a later measurement when the probe passes", () => {
    useVirtualClock();
    const prepare = (size: number): (() => void) => {
      return () => {
        work(size === 800 ? 200 : size / 50);
      };
    };
    expect(() => {
      expectLinearTime({ ...base, prepare, attempts: 2 });
    }).toThrow(
      /attempt 1: size 800: measured 200\.0 ms, allowed under 24\.0 ms\n {2}attempt 2: size 800/,
    );
  });

  it("measures the smallest size again in every attempt", () => {
    useVirtualClock();
    // Attempt 1 has a slow small size (90 ms), so its growth limit for size
    // 400 is 270 ms and 600 ms fails. Attempt 2 has a fast small size (4 ms),
    // so its limit is 12 ms and 100 ms must fail too. A stale 90 ms from
    // attempt 1 would let attempt 2 pass.
    let attempt = 0;
    const prepare = (size: number): (() => void) => {
      if (size === base.probe.size) {
        attempt += 1;
      }
      const current = attempt;
      return () => {
        if (size === 200) {
          work(current === 1 ? 90 : 4);
        } else if (size === 400) {
          work(current === 1 ? 600 : 100);
        } else {
          work(1);
        }
      };
    };
    expect(() => {
      expectLinearTime({ ...base, prepare, attempts: 2 });
    }).toThrow(
      /attempt 2: size 400: measured 100\.0 ms, allowed under 12\.0 ms/,
    );
  });

  it("rejects an attempts value that is not an integer from 1 to 5", () => {
    const prepare = (): (() => void) => () => undefined;
    for (const attempts of [0, 6, 1.5, -1, Number.NaN]) {
      expect(() => {
        expectLinearTime({ ...base, prepare, attempts });
      }).toThrow(/attempts must be an integer from 1 to 5/);
    }
  });
});

describe("expectFasterThan", () => {
  /** Calls take the listed durations in order, then 1 ms. */
  function scripted(durations: readonly number[]) {
    let calls = 0;
    const run = (): void => {
      work(durations[calls] ?? 1);
      calls += 1;
    };
    return { run, count: () => calls };
  }

  it("passes when only the first attempt is slow", () => {
    useVirtualClock();
    const { run, count } = scripted([500]);
    expectFasterThan(run, 100);
    expect(count()).toBe(2);
  });

  it("passes when the first two attempts are slow", () => {
    useVirtualClock();
    const { run, count } = scripted([500, 500]);
    expectFasterThan(run, 100);
    expect(count()).toBe(3);
  });

  it("fails when every attempt is slow and names every attempt", () => {
    useVirtualClock();
    const { run, count } = scripted([500, 600, 700]);
    expect(() => {
      expectFasterThan(run, 100, { label: "parse" });
    }).toThrow(
      "timing failed on all 3 attempts:\n" +
        "  attempt 1: parse: measured 500.0 ms, allowed under 100.0 ms\n" +
        "  attempt 2: parse: measured 600.0 ms, allowed under 100.0 ms\n" +
        "  attempt 3: parse: measured 700.0 ms, allowed under 100.0 ms",
    );
    expect(count()).toBe(3);
  });

  it("uses the label call when none is given", () => {
    useVirtualClock();
    const { run } = scripted([500]);
    expect(() => {
      expectFasterThan(run, 100, { attempts: 1 });
    }).toThrow(/attempt 1: call: measured 500\.0 ms/);
  });

  it("with attempts 1 fails on the first slow attempt", () => {
    useVirtualClock();
    const { run, count } = scripted([500]);
    expect(() => {
      expectFasterThan(run, 100, { attempts: 1 });
    }).toThrow(/all 1 attempts/);
    expect(count()).toBe(1);
  });

  it("takes the best of runs and stops early once over the limit", () => {
    useVirtualClock();
    const best = scripted([300, 20, 400]);
    expectFasterThan(best.run, 100, { runs: 3 });
    // 300 is over the limit, so attempt 1 stops after one call; attempt 2
    // makes the other three.
    expect(best.count()).toBe(4);
    useVirtualClock();
    const fine = scripted([50, 20, 40]);
    expectFasterThan(fine.run, 100, { runs: 3 });
    expect(fine.count()).toBe(3);
  });

  it("counts the best of runs, not the first", () => {
    useVirtualClock();
    const { run, count } = scripted([10, 12, 11]);
    expect(() => {
      expectFasterThan(run, 10, { runs: 3, attempts: 1 });
    }).toThrow(/measured 10\.0 ms, allowed under 10\.0 ms/);
    expect(count()).toBe(3);
  });

  it("rejects bad attempts values", () => {
    for (const attempts of [0, 6, 1.5]) {
      expect(() => {
        expectFasterThan(() => undefined, 100, { attempts });
      }).toThrow(/attempts must be an integer from 1 to 5/);
    }
  });
});

describe("expectFasterThanAsync", () => {
  function scripted(durations: readonly number[]) {
    let calls = 0;
    const run = async (): Promise<void> => {
      await Promise.resolve();
      work(durations[calls] ?? 1);
      calls += 1;
    };
    return { run, count: () => calls };
  }

  it("passes when the first two attempts are slow", async () => {
    useVirtualClock();
    const { run, count } = scripted([500, 500]);
    await expectFasterThanAsync(run, 100);
    expect(count()).toBe(3);
  });

  it("fails when every attempt is slow and names every attempt", async () => {
    useVirtualClock();
    const { run, count } = scripted([500, 600, 700]);
    await expect(
      expectFasterThanAsync(run, 100, { label: "scan" }),
    ).rejects.toThrow(
      "timing failed on all 3 attempts:\n" +
        "  attempt 1: scan: measured 500.0 ms, allowed under 100.0 ms\n" +
        "  attempt 2: scan: measured 600.0 ms, allowed under 100.0 ms\n" +
        "  attempt 3: scan: measured 700.0 ms, allowed under 100.0 ms",
    );
    expect(count()).toBe(3);
  });

  it("with attempts 1 fails on the first slow attempt", async () => {
    useVirtualClock();
    const { run, count } = scripted([500]);
    await expect(
      expectFasterThanAsync(run, 100, { attempts: 1 }),
    ).rejects.toThrow(/all 1 attempts/);
    expect(count()).toBe(1);
  });

  it("takes the best of runs and stops early once over the limit", async () => {
    useVirtualClock();
    const slowFirst = scripted([300, 20, 400]);
    await expectFasterThanAsync(slowFirst.run, 100, { runs: 3 });
    expect(slowFirst.count()).toBe(4);
    useVirtualClock();
    const fine = scripted([50, 20, 40]);
    await expectFasterThanAsync(fine.run, 100, { runs: 3 });
    expect(fine.count()).toBe(3);
  });

  it("counts the best of runs, not the first", async () => {
    useVirtualClock();
    const { run, count } = scripted([10, 12, 11]);
    await expect(
      expectFasterThanAsync(run, 10, { runs: 3, attempts: 1 }),
    ).rejects.toThrow(/measured 10\.0 ms, allowed under 10\.0 ms/);
    expect(count()).toBe(3);
  });

  it("rejects bad attempts values", async () => {
    for (const attempts of [0, 6, 1.5]) {
      await expect(
        expectFasterThanAsync(() => Promise.resolve(), 100, { attempts }),
      ).rejects.toThrow(/attempts must be an integer from 1 to 5/);
    }
  });
});

describe("a passing check records an assertion", () => {
  it("expectLinearTime asserts each measurement of the passing attempt", () => {
    useVirtualClock();
    // The probe and the three sizes: four assertions.
    expect.assertions(4);
    expectLinearTime({
      probe: { size: 100, limitMs: 50 },
      sizes: [200, 400, 800],
      smallLimitMs: 100,
      largeLimitMs: 500,
      slack: 1.5,
      floorMs: 1,
      prepare: (size) => () => {
        work(size / 50);
      },
    });
  });

  it("expectFasterThan asserts the passing attempt", () => {
    useVirtualClock();
    expect.assertions(1);
    expectFasterThan(() => {
      work(1);
    }, 100);
  });

  it("expectFasterThanAsync asserts the passing attempt", async () => {
    useVirtualClock();
    expect.assertions(1);
    await expectFasterThanAsync(() => {
      work(1);
      return Promise.resolve();
    }, 100);
  });
});
