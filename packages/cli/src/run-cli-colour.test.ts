import type { TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { CliIo } from "./cli-io.js";
import { runCli } from "./run-cli.js";
import { NOW, repoForFix, FIX_PAGE, savePendingList } from "./test-support.js";

const T = { timeout: 60_000 };
const ESC = String.fromCodePoint(0x1b);
/** The only escape Tulis may write: clear to the end of the progress line. */
const ERASE = `${ESC}[K`;
const ID = "a".repeat(12);

const PENDING = JSON.stringify({
  groups: [
    {
      id: ID,
      words: ["zorp", "zorpify"],
      templates: { templatePairs: 2, docs: 3, examples: [] },
      history: null,
    },
  ],
  overLimit: 0,
});

let repo: TestRepo;

beforeAll(async () => {
  repo = await repoForFix();
  await repo.git(["config", "user.name", "Ada Writer"]);
  // Build the cache once, for the commands that only read.
  expect((await run(["index"], false, {}, "")).code).toBe(0);
}, 60_000);

afterAll(() => {
  repo.cleanup();
  vi.unstubAllEnvs();
});

/** Each command with the exit code it ends with. */
const COMMANDS: readonly (readonly [readonly string[], number])[] = [
  [["index"], 0],
  [["report"], 0],
  [["report", "--format", "json"], 0],
  [["check", FIX_PAGE], 0],
  [["check", FIX_PAGE, "--format", "json"], 0],
  [["check", FIX_PAGE, "--format", "github"], 0],
  [["check", FIX_PAGE, "docs/guides/guide-1.md", "--fail-on", "hint"], 1],
  [["fix", FIX_PAGE], 0],
  [["dismiss", "term.sign-in"], 0],
  [["variants"], 0],
  [["variants", "accept", "nope"], 2],
  [["check", "gone.md"], 2],
  [["check", "--nope"], 2],
  [["--help"], 0],
  [[], 2],
];

/** Off a terminal, then on one, with the settings that could change colour. */
const MODES: readonly {
  readonly terminal: boolean;
  readonly settings: Readonly<Record<string, string>>;
}[] = [
  { terminal: false, settings: { FORCE_COLOR: "1" } },
  { terminal: true, settings: { FORCE_COLOR: "1" } },
  { terminal: true, settings: { NO_COLOR: "1" } },
];

async function run(
  args: readonly string[],
  terminal: boolean,
  settings: Readonly<Record<string, string>>,
  actions: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  if (args[0] === "variants") {
    // `tulis index` rewrites the list, so save the pair again.
    savePendingList(repo, PENDING);
  }
  // Set both where the command reads them and on the process, for libraries.
  vi.unstubAllEnvs();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NO_COLOR: undefined,
    FORCE_COLOR: undefined,
    ...settings,
    GITHUB_ACTIONS: actions,
  };
  vi.stubEnv("NO_COLOR", settings["NO_COLOR"]);
  vi.stubEnv("FORCE_COLOR", settings["FORCE_COLOR"]);
  let stdout = "";
  let stderr = "";
  const io: CliIo = {
    cwd: repo.dir,
    env,
    now: () => NOW,
    stdout: {
      isTTY: terminal,
      write: (text) => {
        stdout += text;
      },
    },
    stderr: {
      isTTY: terminal,
      write: (text) => {
        stderr += text;
      },
    },
  };
  return { code: await runCli(args, io), stdout, stderr };
}

/** Runs one command in every mode and checks what it wrote. */
async function expectNoColour(
  args: readonly string[],
  code: number,
  actions: string,
): Promise<void> {
  for (const { terminal, settings } of MODES) {
    const mode = JSON.stringify({ terminal, ...settings });
    const result = await run(args, terminal, settings, actions);
    expect(result.code, mode).toBe(code);
    expect(result.stdout, mode).not.toContain(ESC);
    const stderr = terminal
      ? result.stderr.replaceAll(ERASE, "")
      : result.stderr;
    expect(stderr, mode).not.toContain(ESC);
    // Controls: the output being looked at is the real thing.
    if (args[0] === "index" && terminal) {
      expect(result.stderr, mode).toContain(ERASE);
    }
    if (args.length === 1 && args[0] === "variants") {
      expect(result.stdout, mode).toContain(ID);
    }
  }
}

describe("tulis output has no colour", () => {
  it.each(COMMANDS)(
    "%j writes no colour, on a terminal or off it",
    T,
    async (args, code) => {
      await expectNoColour(args, code, "");
    },
  );

  it("writes no colour from check in GitHub Actions", T, async () => {
    await expectNoColour(["check", FIX_PAGE], 0, "true");
  });
});
