import { describe, expect, it } from "vitest";
import {
  runMeasurement,
  summariseTimings,
  type Measurement,
} from "./harness.ts";

function measurement(overrides: Partial<Measurement> = {}): Measurement {
  return {
    name: "placeholder-sort",
    description: "Sorts placeholders.",
    warmups: 0,
    iterations: 1,
    run: () => undefined,
    ...overrides,
  };
}

describe("summariseTimings", () => {
  it("uses the middle value for an odd count", () => {
    expect(summariseTimings([5, 1, 3])).toEqual({
      runs: 3,
      minMs: 1,
      medianMs: 3,
      maxMs: 5,
    });
  });

  it("averages the two middle values for an even count", () => {
    expect(summariseTimings([4, 1, 2, 10])).toEqual({
      runs: 4,
      minMs: 1,
      medianMs: 3,
      maxMs: 10,
    });
  });

  it("handles a single sample", () => {
    expect(summariseTimings([7])).toEqual({
      runs: 1,
      minMs: 7,
      medianMs: 7,
      maxMs: 7,
    });
  });

  it("does not mutate the input", () => {
    const samples = [3, 1, 2];
    summariseTimings(samples);
    expect(samples).toEqual([3, 1, 2]);
  });

  it("throws on empty input", () => {
    expect(() => summariseTimings([])).toThrow(Error);
  });
});

describe("runMeasurement", () => {
  it("does not time warmups and counts timed runs exactly", async () => {
    let calls = 0;
    let clock = 0;
    const result = await runMeasurement(
      measurement({
        warmups: 2,
        iterations: 3,
        run: () => {
          calls++;
        },
      }),
      () => {
        clock += 10;
        return clock;
      },
      () => 1,
    );
    expect(calls).toBe(5);
    expect(result.timing.runs).toBe(3);
    // Two clock reads per timed run, 10 apart.
    expect(result.timing).toEqual({
      runs: 3,
      minMs: 10,
      medianMs: 10,
      maxMs: 10,
    });
  });

  it("awaits an async run before starting the next", async () => {
    const events: string[] = [];
    await runMeasurement(
      measurement({
        warmups: 1,
        iterations: 2,
        run: async () => {
          events.push("start");
          await new Promise<void>((resolve) => setTimeout(resolve, 5));
          events.push("end");
        },
      }),
    );
    expect(events).toEqual(["start", "end", "start", "end", "start", "end"]);
  });

  it("passes the injected peak memory through", async () => {
    const result = await runMeasurement(
      measurement(),
      () => 0,
      () => 123456,
    );
    expect(result.peakMemoryBytes).toBe(123456);
    expect(result.name).toBe("placeholder-sort");
    expect(result.description).toBe("Sorts placeholders.");
  });

  it.each([
    ["Bad Name", "name"],
    ["", "name"],
    ["-x", "name"],
  ])("rejects name %j", async (name) => {
    await expect(runMeasurement(measurement({ name }))).rejects.toThrow(/name/);
  });

  it.each<[string, Partial<Measurement>, RegExp]>([
    ["iterations of 0", { iterations: 0 }, /iterations/],
    ["fractional iterations", { iterations: 1.5 }, /iterations/],
    ["negative warmups", { warmups: -1 }, /warmups/],
  ])("rejects %s", async (_label, overrides, message) => {
    await expect(runMeasurement(measurement(overrides))).rejects.toThrow(
      message,
    );
  });

  it("works with the real clock and memory reader", async () => {
    const result = await runMeasurement(measurement({ iterations: 2 }));
    expect(result.peakMemoryBytes).toBeGreaterThan(0);
    expect(result.timing.minMs).toBeGreaterThanOrEqual(0);
    expect(result.timing.runs).toBe(2);
  });

  it("calls hooks in order: setup, beforeEach before every run, teardown", async () => {
    const events: string[] = [];
    await runMeasurement(
      measurement({
        warmups: 1,
        iterations: 2,
        setup: () => {
          events.push("setup");
        },
        beforeEach: () => {
          events.push("before");
        },
        run: () => {
          events.push("run");
        },
        teardown: () => {
          events.push("teardown");
        },
      }),
    );
    expect(events).toEqual([
      "setup",
      "before",
      "run",
      "before",
      "run",
      "before",
      "run",
      "teardown",
    ]);
  });

  it("awaits async hooks", async () => {
    const events: string[] = [];
    const slow = (name: string) => async (): Promise<void> => {
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
      events.push(name);
    };
    await runMeasurement(
      measurement({
        setup: slow("setup"),
        beforeEach: slow("before"),
        teardown: slow("teardown"),
        run: () => {
          events.push("run");
        },
      }),
    );
    expect(events).toEqual(["setup", "before", "run", "teardown"]);
  });

  it("does not time the hooks", async () => {
    let clock = 0;
    const result = await runMeasurement(
      measurement({
        warmups: 1,
        iterations: 2,
        setup: () => {
          clock += 1000;
        },
        beforeEach: () => {
          clock += 500;
        },
        run: () => {
          clock += 7;
        },
        teardown: () => {
          clock += 1000;
        },
      }),
      () => clock,
      () => 1,
    );
    expect(result.timing).toEqual({
      runs: 2,
      minMs: 7,
      medianMs: 7,
      maxMs: 7,
    });
  });

  it("runs teardown when a run throws, and the run's error rejects", async () => {
    let tornDown = 0;
    await expect(
      runMeasurement(
        measurement({
          run: () => {
            throw new Error("run failed");
          },
          teardown: () => {
            tornDown++;
          },
        }),
      ),
    ).rejects.toThrow("run failed");
    expect(tornDown).toBe(1);
  });

  it("rejects with the run's error when teardown also throws", async () => {
    await expect(
      runMeasurement(
        measurement({
          run: () => {
            throw new Error("run failed");
          },
          teardown: () => {
            throw new Error("teardown failed");
          },
        }),
      ),
    ).rejects.toThrow("run failed");
  });

  it("rejects with the teardown error when only teardown throws", async () => {
    await expect(
      runMeasurement(
        measurement({
          teardown: () => {
            throw new Error("teardown failed");
          },
        }),
      ),
    ).rejects.toThrow("teardown failed");
  });

  it("runs teardown when beforeEach throws", async () => {
    let tornDown = 0;
    await expect(
      runMeasurement(
        measurement({
          beforeEach: () => {
            throw new Error("reset failed");
          },
          teardown: () => {
            tornDown++;
          },
        }),
      ),
    ).rejects.toThrow("reset failed");
    expect(tornDown).toBe(1);
  });

  it("does not run teardown or runs when setup throws", async () => {
    let tornDown = 0;
    let runs = 0;
    await expect(
      runMeasurement(
        measurement({
          setup: () => {
            throw new Error("setup failed");
          },
          run: () => {
            runs++;
          },
          teardown: () => {
            tornDown++;
          },
        }),
      ),
    ).rejects.toThrow("setup failed");
    expect(tornDown).toBe(0);
    expect(runs).toBe(0);
  });

  it("does not run setup when the measurement is invalid", async () => {
    let setups = 0;
    await expect(
      runMeasurement(
        measurement({
          iterations: 0,
          setup: () => {
            setups++;
          },
        }),
      ),
    ).rejects.toThrow(/iterations/);
    expect(setups).toBe(0);
  });
});
