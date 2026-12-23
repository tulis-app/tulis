/**
 * Every command, on a terminal and off one, on one repo: colour changes
 * nothing but colour.
 */
import { stripVTControlCharacters } from "node:util";
import type { TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { CliIo } from "./cli-io.js";
import { runCli } from "./run-cli.js";
import { FIX_PAGE, NOW, repoForFix, savePendingList } from "./test-support.js";

const T = { timeout: 120_000 };
const ESC = String.fromCodePoint(0x1b);
/** Clears the progress line; not part of the text. */
const ERASE = `${ESC}[K`;

/** The codes of style.ts. */
const STYLE_CODES = [1, 2, 22, 31, 32, 36, 39].map(
  (code) => `${ESC}[${String(code)}m`,
);
/** The italic and 256-colour codes of `tulis sakura`. */
const SAKURA_CODES = new RegExp(`${ESC}\\[(?:3|23|38;5;\\d{1,3}|39)m`, "g");

const PENDING = JSON.stringify({
  groups: [
    {
      id: "click-select",
      words: ["click", "select"],
      templates: { templatePairs: 2, docs: 3, examples: [] },
      history: null,
    },
  ],
  overLimit: 0,
});

/** Every command. Those that change a file come after those that read it. */
const COMMANDS: readonly (readonly string[])[] = [
  [],
  ["--help"],
  ["help"],
  ["--version"],
  ["index", "--help"],
  ["report", "--help"],
  ["check", "--help"],
  ["fix", "--help"],
  ["dismiss", "--help"],
  ["discover", "--help"],
  ["variants", "--help"],
  ["variants", "review", "--help"],
  ["variants", "accept", "--help"],
  ["variants", "reject", "--help"],
  ["stats", "--help"],
  ["sakura"],
  ["index"],
  ["report"],
  ["report", "--format", "markdown"],
  ["report", "--format", "json"],
  ["check", FIX_PAGE],
  ["check", FIX_PAGE, "--format", "json"],
  ["check", FIX_PAGE, "--format", "github"],
  ["fix", FIX_PAGE],
  ["variants"],
  ["variants", "review"],
  ["discover", "."],
  ["stats"],
  ["variants", "accept", "nope"],
  ["variants", "reject", "nope"],
  ["dismiss", "nope.check"],
  ["check", "gone.md"],
  ["chek"],
  ["check", "--scop"],
  ["check", FIX_PAGE, "--scope", "all"],
  ["stats", "now"],
  ["check"],
];

interface Mode {
  readonly terminal: boolean;
  readonly env: Readonly<Record<string, string>>;
}

interface Result {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

const PIPE: Mode = { terminal: false, env: {} };
const TERMINAL: Mode = { terminal: true, env: {} };
const QUIET: readonly Mode[] = [
  { terminal: true, env: { NO_COLOR: "1" } },
  { terminal: true, env: { CI: "true" } },
];

let repo: TestRepo;

beforeAll(async () => {
  repo = await repoForFix();
  await repo.git(["config", "user.name", "Ada Writer"]);
}, 60_000);

afterAll(() => {
  repo.cleanup();
  vi.unstubAllEnvs();
});

async function run(args: readonly string[], mode: Mode): Promise<Result> {
  // `tulis index` rewrites the list, so save the pair again.
  savePendingList(repo, PENDING);
  vi.stubEnv("NO_COLOR", undefined);
  vi.stubEnv("FORCE_COLOR", undefined);
  let stdout = "";
  let stderr = "";
  const io: CliIo = {
    cwd: repo.dir,
    env: {
      ...process.env,
      NO_COLOR: undefined,
      CI: undefined,
      TERM: undefined,
      GITHUB_ACTIONS: undefined,
      ...mode.env,
    },
    now: () => NOW,
    stdout: {
      isTTY: mode.terminal,
      write: (text) => {
        stdout += text;
      },
    },
    stderr: {
      isTTY: mode.terminal,
      write: (text) => {
        stderr += text;
      },
    },
    prompt: {
      interactive: true,
      ask: () => Promise.resolve("q"),
      close: () => undefined,
    },
  };
  const code = await runCli(args, io);
  return { code, stdout, stderr };
}

/**
 * The text a reader sees. Progress lines are dropped, and the parts that
 * differ from one run to the next are evened out.
 */
function seen(text: string): string {
  const parts = text.split(ERASE);
  const kept = parts
    .map((part) => part.replace(/\r[^\r\n]*$/, ""))
    .join("")
    .replaceAll("\r", "");
  return stripVTControlCharacters(kept)
    .replace(/\d+\.\d s/g, "0.0 s")
    .replace(/"elapsedMs": \d+/g, '"elapsedMs": 0')
    .replace(/^ {2}Edits .*$/m, "  Edits");
}

describe("every command", () => {
  beforeAll(async () => {
    // The first index and check fill the cache, the history and the stats.
    await run(["index"], PIPE);
    await run(["check", FIX_PAGE], PIPE);
  }, 60_000);

  it.each(COMMANDS)(
    "%j reads the same with and without colour",
    T,
    async (...args) => {
      const shown = await run(args, TERMINAL);
      const piped = await run(args, PIPE);
      expect(shown.code).toBe(piped.code);
      expect(seen(shown.stdout)).toBe(seen(piped.stdout));
      expect(seen(shown.stderr)).toBe(seen(piped.stderr));

      for (const result of [piped, ...(await quietRuns(args))]) {
        expect(result.stdout).not.toContain(ESC);
        expect(result.stderr.replaceAll(ERASE, "")).not.toContain(ESC);
      }

      const allowed =
        args[0] === "sakura"
          ? (text: string) => text.replace(SAKURA_CODES, "")
          : (text: string) => text;
      for (const text of [shown.stdout, shown.stderr]) {
        const left = STYLE_CODES.reduce(
          (rest, code) => rest.replaceAll(code, ""),
          allowed(text).replaceAll(ERASE, ""),
        );
        expect(left).not.toContain(ESC);
      }

      for (const text of [piped.stdout, piped.stderr]) {
        for (const line of text.split("\n")) {
          expect(line).not.toMatch(/ $/);
          if (args[0] === "check") {
            expect(line).not.toMatch(/^\s*(?:-{3,}|={3,})\s*$/);
          }
        }
      }
    },
  );
});

async function quietRuns(args: readonly string[]): Promise<Result[]> {
  const results: Result[] = [];
  for (const mode of QUIET) results.push(await run(args, mode));
  return results;
}
