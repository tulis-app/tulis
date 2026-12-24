import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkKeptApart, checkLogs, runProgram } from "./check-run.ts";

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

describe("checkKeptApart", () => {
  it("passes only when VS Code used the throwaway folder", async () => {
    expect(checkKeptApart(temp).ok).toBe(false);
    await writeFile(join(temp, "argv.json"), "{}");
    expect(checkKeptApart(temp).ok).toBe(true);
  });
});
