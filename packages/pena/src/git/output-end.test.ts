import { ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLOSE_GRACE_MS,
  MAX_AFTER_EXIT_MS,
  runToWholeOutput,
  STOP_COMMAND_TIMEOUT_MS,
  watchOutputEnd,
  type ExecDone,
  type OutputEnd,
} from "./output-end.js";

/** A pipe of a stand-in child: bytes arrive when a test says so. */
class Pipe extends PassThrough {
  bytesRead = 0;
}

interface FakeChild {
  readonly child: ChildProcess;
  readonly stdout: Pipe;
  readonly stderr: Pipe;
  readonly unrefs: () => number;
  /** The process ends; its pipes stay as they are. */
  readonly exit: (code?: number) => void;
  /** Its pipes have ended too. */
  readonly close: () => void;
}

/** A ChildProcess that started nothing, with the parts that are looked at. */
function fakeChild(): FakeChild {
  const stdout = new Pipe();
  const stderr = new Pipe();
  const child = new ChildProcess();
  let exitCode: number | null = null;
  Object.defineProperties(child, {
    stdout: { value: stdout },
    stderr: { value: stderr },
    stdin: { value: new PassThrough() },
    exitCode: { get: () => exitCode },
    signalCode: { value: null },
  });
  const unref = vi.spyOn(child, "unref").mockImplementation(() => undefined);
  return {
    child,
    stdout,
    stderr,
    unrefs: () => unref.mock.calls.length,
    exit: (code = 0) => {
      exitCode = code;
      child.emit("exit", code, null);
    },
    close: () => {
      child.emit("close", exitCode, null);
    },
  };
}

function fakeTimers(): void {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setImmediate",
      "clearImmediate",
      "performance",
    ],
  });
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("watchOutputEnd with a stand-in child", () => {
  beforeEach(fakeTimers);
  afterEach(() => {
    vi.useRealTimers();
  });

  function watch(graceMs?: number): FakeChild & {
    readonly ends: OutputEnd[];
    readonly hurry: () => void;
  } {
    const fake = fakeChild();
    const ends: OutputEnd[] = [];
    const { hurry } = watchOutputEnd(
      fake.child,
      (end) => ends.push(end),
      graceMs,
    );
    return { ...fake, ends, hurry };
  }

  it("gives output 2 seconds after the exit, and no more", async () => {
    expect(CLOSE_GRACE_MS).toBe(2000);
    const { ends, exit, stdout, stderr } = watch();
    await pass(60_000);
    exit();
    await pass(1999);
    expect(ends).toEqual([]);
    expect(stdout.destroyed).toBe(false);

    await pass(300);
    expect(ends).toEqual(["let-go"]);
    expect(stdout.destroyed).toBe(true);
    expect(stderr.destroyed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["stdout", "stderr"] as const)(
    "counts the time from the last data on %s",
    async (name) => {
      const fake = watch();
      fake.exit();
      for (let i = 0; i < 5; i += 1) {
        await pass(1500);
        fake[name].bytesRead += 1;
      }
      await pass(1999);
      expect(fake.ends).toEqual([]);
      await pass(600);
      expect(fake.ends).toEqual(["let-go"]);
    },
  );

  it.each(["stdout", "stderr"] as const)(
    "lets go 10 seconds after the exit when %s never stops",
    async (name) => {
      expect(MAX_AFTER_EXIT_MS).toBe(10_000);
      const fake = watch();
      await pass(60_000);
      fake.exit();
      for (let i = 0; i < 99; i += 1) {
        await pass(100);
        fake[name].bytesRead += 1;
      }
      await pass(99);
      expect(fake.ends).toEqual([]);
      // The time, and the last look for new input.
      await pass(10);
      expect(fake.ends).toEqual(["let-go"]);
      expect(fake.stdout.destroyed).toBe(true);
      expect(fake.stderr.destroyed).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("is on time when the looks do not add up to the longest wait", async () => {
    // Looks every 238 ms, and 9500 ms at the most.
    const { ends, exit, stdout } = watch(1900);
    exit();
    for (let i = 0; i < 94; i += 1) {
      await pass(100);
      stdout.bytesRead += 1;
    }
    await pass(99);
    expect(ends).toEqual([]);
    await pass(10);
    expect(ends).toEqual(["let-go"]);
  });

  it("looks 8 times before it lets go, however late a busy thread is", async () => {
    const { ends, exit, close } = watch();
    exit();
    // The clock is far past the longest wait, as after a busy minute.
    const busy = vi.spyOn(performance, "now").mockReturnValue(60_000);
    await pass(1700);
    expect(ends).toEqual([]);
    close();
    busy.mockRestore();
    expect(ends).toEqual(["ended"]);
  });

  it.each([
    ["before", true],
    ["after", false],
  ])("waits only a moment when hurried %s the exit", async (_when, early) => {
    const { ends, exit, hurry, stdout } = watch();
    if (early) hurry();
    await pass(60_000);
    expect(ends).toEqual([]);
    exit();
    if (!early) hurry();
    await pass(300);
    // Neither data nor being hurried again makes it wait longer.
    stdout.bytesRead += 1;
    hurry();
    expect(ends).toEqual([]);
    await pass(300);
    expect(ends).toEqual(["let-go"]);
  });

  it("still hears the end when hurried", async () => {
    const { ends, exit, hurry, close } = watch();
    hurry();
    exit();
    await pass(400);
    close();
    expect(ends).toEqual(["ended"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("counts an end that is read just after the last look", async () => {
    const { ends, exit, close } = watch();
    // Two turns of the event loop later, as for a pipe that was waiting.
    setTimeout(() => {
      setImmediate(() => {
        setImmediate(close);
      });
    }, CLOSE_GRACE_MS);
    exit();
    await pass(2500);
    expect(ends).toEqual(["ended"]);
  });

  it("says the output ended, once, and leaves no timer", async () => {
    const { ends, exit, close, stdout } = watch();
    exit();
    await pass(100);
    close();
    expect(ends).toEqual(["ended"]);
    expect(vi.getTimerCount()).toBe(0);
    await pass(10_000);
    expect(ends).toEqual(["ended"]);
    expect(stdout.destroyed).toBe(false);
  });

  it("says nothing more when the child closes after it was let go", async () => {
    const { ends, exit, close } = watch();
    exit();
    await pass(2500);
    close();
    expect(ends).toEqual(["let-go"]);
  });
});

describe("runToWholeOutput", () => {
  beforeEach(fakeTimers);
  afterEach(() => {
    vi.useRealTimers();
  });

  interface Try extends FakeChild {
    readonly done: ExecDone;
  }

  function begin(timeoutMs: number) {
    const tries: Try[] = [];
    let stops = 0;
    let settled = false;
    const result = runToWholeOutput({
      timeoutMs,
      stop: () => {
        stops += 1;
      },
      start: (done) => {
        const fake = fakeChild();
        tries.push({ ...fake, done });
        return fake.child;
      },
    }).finally(() => {
      settled = true;
    });
    const at = (index: number): Try => {
      const found = tries[index];
      if (found === undefined) throw new Error("No such try");
      return found;
    };
    return { result, tries, at, stops: () => stops, settled: () => settled };
  }

  /** The program ends well and all of its output arrives. */
  function finish(one: Try, stdout: string): void {
    one.exit();
    one.done(null, stdout, "");
    one.close();
  }

  /** The program ends, its output does not. execFile then answers "all well". */
  async function hold(one: Try, code = 0): Promise<void> {
    one.exit(code);
    await pass(2500);
    one.done(null, "part", "");
  }

  it("gives what a program wrote, running it once", async () => {
    const run = begin(30_000);
    finish(run.at(0), "all");
    await expect(run.result).resolves.toMatchObject({
      kind: "finished",
      stdout: "all",
      timedOut: false,
    });
    expect(run.tries).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([0, 1])(
    "runs it again when the output is held, after exit code %i",
    async (code) => {
      const run = begin(30_000);
      await hold(run.at(0), code);
      expect(run.tries).toHaveLength(2);
      finish(run.at(1), "all");
      await expect(run.result).resolves.toMatchObject({
        kind: "finished",
        stdout: "all",
      });
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("gives up after three tries, and never gives the part", async () => {
    const run = begin(30_000);
    for (let i = 0; i < 3; i += 1) await hold(run.at(i));
    expect(await run.result).toEqual({ kind: "unfinished", timedOut: false });
    expect(run.tries).toHaveLength(3);
    expect(run.stops()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives all the tries one time limit", async () => {
    const run = begin(3000);
    await hold(run.at(0));
    // 500 ms are left, less than the second try's grace.
    run.at(1).exit();
    await pass(499);
    expect(run.settled()).toBe(false);
    // The time limit does not grow by a whole grace.
    await pass(600);
    expect(run.settled()).toBe(true);
    expect(await run.result).toEqual({ kind: "unfinished", timedOut: true });
    expect(run.tries).toHaveLength(2);
    // It had exited, so its process ID is not signalled.
    expect(run.stops()).toBe(0);
  });

  it("stops a later try when the time left to it is up", async () => {
    const run = begin(3000);
    await hold(run.at(0));
    await pass(499);
    expect(run.stops()).toBe(0);
    await pass(1);
    expect(run.stops()).toBe(1);
    run.at(1).exit(1);
    run.at(1).done(new Error("killed"), "", "");
    run.at(1).close();
    await expect(run.result).resolves.toMatchObject({ timedOut: true });
  });

  it("stops a program that runs too long, and answers when it is gone", async () => {
    const run = begin(1000);
    await pass(1000);
    expect(run.stops()).toBe(1);
    expect(run.settled()).toBe(false);
    run.at(0).exit(1);
    run.at(0).done(new Error("killed"), "", "");
    run.at(0).close();
    await expect(run.result).resolves.toMatchObject({
      kind: "finished",
      timedOut: true,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives up on a program whose end is never known", async () => {
    const run = begin(1000);
    await pass(1000 + STOP_COMMAND_TIMEOUT_MS + CLOSE_GRACE_MS - 1);
    expect(run.settled()).toBe(false);
    await pass(10);
    expect(await run.result).toEqual({ kind: "unfinished", timedOut: true });
    expect(run.stops()).toBe(1);
    expect(run.tries).toHaveLength(1);
    const { stdout, stderr, child, unrefs } = run.at(0);
    expect(stdout.destroyed).toBe(true);
    expect(stderr.destroyed).toBe(true);
    expect(child.stdin?.destroyed).toBe(true);
    expect(unrefs()).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

// Starts a holder of the program's output, notes its number and leaves it.
// `job` is what the holder does; it ends by itself after a minute at the most.
function parentCode(options: {
  readonly hold: readonly ("stdout" | "stderr")[];
  readonly job?: string;
  readonly code?: number;
}): string {
  const { hold, job = "setTimeout(() => {}, 60000)", code = 0 } = options;
  const out = hold.includes("stdout") ? "1" : '"ignore"';
  const err = hold.includes("stderr") ? "2" : '"ignore"';
  return `
    process.stdout.write("out");
    process.stderr.write("err");
    if (${String(hold.length > 0)}) {
      const holder = require("node:child_process").spawn(
        process.execPath, ["-e", ${JSON.stringify(job)}],
        { detached: true, stdio: ["ignore", ${out}, ${err}] },
      );
      holder.unref();
      require("node:fs").writeFileSync(process.argv[1], String(holder.pid));
    }
    process.exitCode = ${String(code)};
  `;
}

describe("watchOutputEnd with real programs", () => {
  let temp: string;

  beforeEach(() => {
    temp = mkdtempSync(join(tmpdir(), "tulis-output-end-"));
  });

  afterEach(() => {
    const note = join(temp, "holder");
    if (existsSync(note)) {
      try {
        process.kill(Number(readFileSync(note, "utf8")));
      } catch {
        // It has ended already.
      }
    }
    rmSync(temp, { recursive: true, force: true });
  });

  function run(options: Parameters<typeof parentCode>[0], graceMs = 300) {
    const child = spawn(
      process.execPath,
      ["-e", parentCode(options), join(temp, "holder")],
      { cwd: tmpdir(), stdio: ["ignore", "pipe", "pipe"] },
    );
    const got = { stdout: "", stderr: "" };
    child.stdout.on(
      "data",
      (chunk: Buffer) => (got.stdout += chunk.toString()),
    );
    child.stderr.on(
      "data",
      (chunk: Buffer) => (got.stderr += chunk.toString()),
    );
    const end = new Promise<OutputEnd>((resolve) => {
      watchOutputEnd(child, resolve, graceMs);
    });
    return { child, got, end };
  }

  it("says the output of a program that leaves nothing behind ended", async () => {
    const { got, end } = run({ hold: [] });
    expect(await end).toBe("ended");
    expect(got).toEqual({ stdout: "out", stderr: "err" });
  });

  it.each([
    ["stdout", 0],
    ["stdout", 1],
    ["stderr", 0],
    ["stderr", 1],
  ] as const)("lets go of held %s after exit code %i", async (name, code) => {
    const { child, end } = run({ hold: [name], code });
    expect(await end).toBe("let-go");
    expect(child.exitCode).toBe(code);
    expect(child.stdout.destroyed).toBe(true);
    expect(child.stderr.destroyed).toBe(true);
  });

  it("waits for data that keeps coming after the exit", async () => {
    const job = `let n = 0; const t = setInterval(() => {
      process.stdout.write("."); n += 1;
      if (n === 8) clearInterval(t);
    }, 100)`;
    // All of it takes longer than the grace; no pause is near it.
    const { got, end } = run({ hold: ["stdout"], job }, 500);
    expect(await end).toBe("ended");
    expect(got.stdout).toBe(`out${".".repeat(8)}`);
  });

  it.each([
    ["the end of the output", "setTimeout(() => {}, 200)", "out"],
    ["data", 'setTimeout(() => process.stdout.write("late"), 200)', "outlate"],
  ])(
    "counts %s that arrived while the thread was busy",
    async (_what, job, stdout) => {
      const { child, got, end } = run({ hold: ["stdout"], job }, 500);
      await new Promise((resolve) => child.once("exit", resolve));
      // Far longer than the grace: the holder ends during this.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
      expect(await end).toBe("ended");
      expect(got.stdout).toBe(stdout);
    },
  );
});
