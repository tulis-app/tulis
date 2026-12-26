import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  checkKeptApart,
  checkLogs,
  readTulisLog,
  type DebugPipe,
  runProgram,
  waitForTulisLog,
  writeTimedStarter,
} from "./check-run.ts";
import { COMMANDS } from "./check-parts.ts";

// The check itself never starts a program on Windows.
const isWindows = process.platform === "win32";

let temp: string;

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "tulis-check-run-"));
});

afterEach(() => {
  rmSync(temp, { recursive: true, force: true });
});

/** Runs `code` in a plain Node process, standing in for VS Code. */
function runCode(
  code: string,
  options: { env?: NodeJS.ProcessEnv; signal?: AbortSignal } = {},
) {
  return runProgram({
    program: process.execPath,
    args: ["-e", code, temp],
    env: options.env ?? {},
    signal: options.signal ?? new AbortController().signal,
    graceMs: 300,
  });
}

async function waitFor(done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i += 1) await sleep(50);
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Starts a second process that would run for a minute, and notes its number.
const START_CHILD = `
  const { spawn } = require("node:child_process");
  const { renameSync, writeFileSync } = require("node:fs");
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  child.unref();
  writeFileSync(process.argv[1] + "/new", String(child.pid));
  renameSync(process.argv[1] + "/new", process.argv[1] + "/pid");
`;

async function childPid(): Promise<number> {
  await waitFor(() => existsSync(join(temp, "pid")));
  return Number(await readFile(join(temp, "pid"), "utf8"));
}

describe.skipIf(isWindows)("runProgram", () => {
  it("passes on a clean close and fails on any other", async () => {
    expect(await runCode("")).toMatchObject({ ok: true });
    expect(await runCode("process.exit(3)")).toMatchObject({
      ok: false,
      detail: "code 3",
    });
    expect(await runCode('process.kill(process.pid, "SIGKILL")')).toMatchObject(
      { ok: false, detail: "code SIGKILL" },
    );
  });

  it("gives the program only the environment it was handed", async () => {
    const code =
      'require("node:fs").writeFileSync(process.argv[1] + "/env", JSON.stringify(process.env))';
    await runCode(code, { env: { VSCODE_PORTABLE: "/t" } });
    const env: unknown = JSON.parse(await readFile(join(temp, "env"), "utf8"));
    expect(env).toMatchObject({ VSCODE_PORTABLE: "/t" });
    expect(env).not.toHaveProperty("PATH");
  });

  it("fails when the program can't start", async () => {
    const row = await runProgram({
      program: join(temp, "missing"),
      args: [],
      env: {},
      signal: new AbortController().signal,
    });
    expect(row.ok).toBe(false);
    expect(row.detail).toContain("could not start");
  });

  it("does not start a program that was already stopped", async () => {
    const code =
      'require("node:fs").writeFileSync(process.argv[1] + "/ran", "")';
    const row = await runCode(code, { signal: AbortSignal.abort() });
    expect(row.ok).toBe(false);
    await sleep(300);
    expect(existsSync(join(temp, "ran"))).toBe(false);
  });

  it("stops a program that ignores the first request, and its children", async () => {
    const stopper = new AbortController();
    const running = runCode(
      `process.on("SIGTERM", () => {}); setTimeout(() => {}, 60000); ${START_CHILD}`,
      { signal: stopper.signal },
    );
    const pid = await childPid();
    expect(isRunning(pid)).toBe(true);
    stopper.abort();
    expect(await running).toMatchObject({ ok: false });
    await waitFor(() => !isRunning(pid));
    expect(isRunning(pid)).toBe(false);
  });

  it("stops what a program leaves behind when it closes", async () => {
    expect(await runCode(START_CHILD)).toMatchObject({ ok: true });
    const pid = await childPid();
    await waitFor(() => !isRunning(pid));
    expect(isRunning(pid)).toBe(false);
  });
});

describe.skipIf(isWindows)("runProgram with a pipe", () => {
  function runPiped(code: string, pipe: (pipe: DebugPipe) => void) {
    return runProgram({
      program: process.execPath,
      args: ["-e", code],
      env: {},
      signal: new AbortController().signal,
      pipe,
    });
  }

  it("gives the program file descriptors 3 and 4", async () => {
    const echo = `const fs = require("node:fs");
      const read = Buffer.alloc(100);
      fs.writeSync(4, read.subarray(0, fs.readSync(3, read)));`;
    let answer = "";
    const row = await runPiped(echo, ({ commands, answers }) => {
      answers.on("data", (chunk: Buffer) => (answer += chunk.toString()));
      commands.write("hello");
    });
    expect(row).toMatchObject({ ok: true });
    expect(answer).toBe("hello");
  });

  it("gives it neither of them when no pipe is asked for", async () => {
    const code = `const fs = require("node:fs");
      for (const fd of [3, 4]) {
        try { if (fs.fstatSync(fd).isSocket()) process.exit(1); } catch {}
      }`;
    expect(await runCode(code)).toMatchObject({ ok: true });
  });

  it("closes both when something that left the group still holds them", async () => {
    const holder = `require("node:child_process").spawn(
      process.execPath, ["-e", "setTimeout(() => {}, 2000)"],
      { detached: true, stdio: ["ignore", "ignore", "ignore", 3, 4] },
    ).unref();`;
    let streams: DebugPipe | undefined;
    const row = await runPiped(holder, (pipe) => (streams = pipe));
    expect(row).toMatchObject({ ok: true });
    expect(streams?.commands.destroyed).toBe(true);
    expect(streams?.answers.destroyed).toBe(true);
  });

  it("survives a program that closes its end early", async () => {
    let failed: Error | undefined;
    const row = await runPiped(
      'require("node:fs").closeSync(3); setTimeout(() => {}, 200)',
      ({ commands }) => {
        // More than fits, so it is still being written when the end closes.
        commands.write("x".repeat(5_000_000), (error) => {
          failed = error ?? undefined;
        });
      },
    );
    expect(row).toMatchObject({ ok: true });
    await waitFor(() => failed !== undefined);
    expect(failed).toBeDefined();
  });
});

describe("checkLogs", () => {
  const at = "2026-01-01 10:00:00.000";

  async function logOf(text: string | undefined) {
    const folder = join(temp, "logs", "1", "window1", "exthost");
    mkdirSync(folder, { recursive: true });
    if (text !== undefined) {
      await writeFile(join(folder, "exthost.log"), text);
    }
    return checkLogs(temp, []);
  }

  it("passes a log with no errors", async () => {
    expect(await logOf(`${at} [info] tulis started\n`)).toMatchObject({
      ok: true,
    });
  });

  it.each([
    ["there is no log", undefined],
    ["the log is empty", ""],
    ["the log has another form", "error: tulis failed\n"],
    [
      "the log is too big to read",
      `${at} [info] ${"x".repeat(5 * 1024 * 1024)}`,
    ],
    ["the log has an error about Tulis", `${at} [error] tulis failed\n`],
  ])("fails when %s", async (_why, text) => {
    expect(await logOf(text)).toMatchObject({ ok: false });
  });

  it("fails when there is no log folder", async () => {
    expect(await checkLogs(join(temp, "none"), [])).toMatchObject({
      ok: false,
    });
  });
});

/** Writes a log where VS Code keeps an extension's own channel. */
async function writeLog(
  window: string,
  name: string,
  text: string,
): Promise<void> {
  const parts = ["logs", "1", window, "exthost", "tulis-app.tulis"];
  const folder = join(temp, ...parts);
  mkdirSync(folder, { recursive: true });
  await writeFile(join(folder, name), text);
}

describe("readTulisLog", () => {
  it("reads the file named for the channel, and no other", async () => {
    await writeLog("window1", "Tulis.log", "mine\n");
    await writeLog("window1", "exthost.log", "other\n");
    expect(await readTulisLog(temp)).toBe("mine\n");
  });

  it("is nothing without a log folder or a Tulis log", async () => {
    expect(await readTulisLog(temp)).toBeUndefined();
    await writeLog("window1", "exthost.log", "other\n");
    expect(await readTulisLog(temp)).toBeUndefined();
  });

  it("is nothing when a log is too big to read", async () => {
    await writeLog("window1", "Tulis.log", "mine\n");
    await writeLog("window2", "Tulis.log", "x".repeat(5 * 1024 * 1024 + 1));
    expect(await readTulisLog(temp)).toBeUndefined();
  });
});

describe("waitForTulisLog", () => {
  const wanted = (log: string): boolean => log.includes("done");

  it("waits for a line written later", async () => {
    await writeLog("window1", "Tulis.log", "started\n");
    const waiting = waitForTulisLog(temp, wanted, 20_000);
    await sleep(100);
    await writeLog("window1", "Tulis.log", "started\ndone\n");
    expect(await waiting).toBe("started\ndone\n");
  });

  it("gives back the last read when the time is up", async () => {
    await writeLog("window1", "Tulis.log", "started\n");
    expect(await waitForTulisLog(temp, wanted, 50)).toBe("started\n");
  });
});

describe("writeTimedStarter", () => {
  async function builtExtension(starter: string): Promise<string> {
    const dist = join(temp, "dist");
    mkdirSync(join(dist, "bundle", "engine"), { recursive: true });
    mkdirSync(join(dist, "seeds"));
    await writeFile(join(dist, "bundle", "extension.js"), starter);
    await writeFile(join(dist, "bundle", "engine", "editor-worker.js"), "w");
    await writeFile(join(dist, "seeds", "variants.yaml"), "s");
    return dist;
  }

  it("writes the renamed copy with what it needs beside it", async () => {
    const names = (end: string): string =>
      `run(${COMMANDS.map((command) => `"${command}${end}"`).join(", ")});\n`;
    const built = names("");
    const dist = await builtExtension(built);
    const out = join(temp, "timed");
    const file = await writeTimedStarter(dist, out);
    expect(file).toBe(join(out, "bundle", "starter.mjs"));
    expect(await readFile(file, "utf8")).toBe(names("Timed"));
    // The starter finds its worker next to itself, and the engine finds the
    // word list two folders up.
    const worker = join(out, "bundle", "engine", "editor-worker.js");
    expect(await readFile(worker, "utf8")).toBe("w");
    const words = join(out, "seeds", "variants.yaml");
    expect(await readFile(words, "utf8")).toBe("s");
    const manifest = await readFile(join(out, "package.json"), "utf8");
    expect(JSON.parse(manifest)).toEqual({ type: "module" });
    expect(await readFile(join(dist, "bundle", "extension.js"), "utf8")).toBe(
      built,
    );
    expect(existsSync(join(dist, "bundle", "starter.mjs"))).toBe(false);
  });

  it("writes nothing when the name can't be changed", async () => {
    const dist = await builtExtension("run();\n");
    const out = join(temp, "timed");
    await expect(writeTimedStarter(dist, out)).rejects.toThrow(
      "not in the starter",
    );
    expect(existsSync(out)).toBe(false);
  });
});

describe("checkKeptApart", () => {
  it("passes only when VS Code used the throwaway folder", async () => {
    expect(checkKeptApart(temp).ok).toBe(false);
    await writeFile(join(temp, "argv.json"), "{}");
    expect(checkKeptApart(temp).ok).toBe(true);
  });
});
