import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runCli } from "./run-cli.js";
import { capture, FIX_PAGE, repoForFix } from "./test-support.js";

const T = { timeout: 30_000 };
let repo: TestRepo;

beforeAll(async () => {
  repo = await repoForFix();
}, 60_000);

afterAll(() => {
  repo.cleanup();
});

function statsPath(): string {
  return join(repo.dir, ".git", "tulis", "stats.json");
}

function plant(text: string): void {
  mkdirSync(join(repo.dir, ".git", "tulis"), { recursive: true });
  writeFileSync(statsPath(), text);
}

beforeEach(() => {
  rmSync(statsPath(), { force: true });
});

async function tulis(
  args: readonly string[],
  cwd: string = repo.dir,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const run = capture(cwd);
  const code = await runCli([...args], run.io);
  return { code, stdout: run.stdout(), stderr: run.stderr() };
}

describe("tulis stats", () => {
  it("says so when there are no stats, and writes none", T, async () => {
    expect(await tulis(["stats"])).toEqual({
      code: 0,
      stdout: "No stats yet. They start with your next tulis check.\n",
      stderr: "",
    });
    expect(() => readFileSync(statsPath())).toThrow();
  });

  it("shows what was recorded, and reading records nothing", T, async () => {
    await tulis(["index"]);
    await tulis(["check", FIX_PAGE]);
    const before = readFileSync(statsPath(), "utf8");

    const { code, stdout, stderr } = await tulis(["stats"]);
    expect(code).toBe(0);
    expect(stderr).toBe("");
    expect(stdout.startsWith("  Used ")).toBe(true);
    expect(stdout).toContain("  Pages checked        1 in 1 run\n");
    expect(stdout).toMatch(/ {2}Last full index {6}\d+\.\d s for 8 docs\n/);
    expect(stdout).toContain("  Lower heading case");
    expect(stdout).toContain("  Your own word groups");
    expect(stdout.endsWith("A flag counts each time it is shown.\n")).toBe(
      true,
    );
    expect(readFileSync(statsPath(), "utf8")).toBe(before);
  });

  it.each([
    ["far east", "Pacific/Kiritimati", "2026-01-04T12:00:00Z", "5 Jan 2026"],
    ["far west", "Pacific/Pago_Pago", "2026-01-01T05:00:00Z", "31 Dec 2025"],
  ])(
    "shows a writer %s of UTC their own day",
    T,
    async (_name, zone, time, shown) => {
      const before = process.env["TZ"];
      process.env["TZ"] = zone;
      try {
        const run = capture(repo.dir);
        const io = { ...run.io, now: () => new Date(time) };
        expect(await runCli(["fix", FIX_PAGE], io)).toBe(0);
        expect((await tulis(["stats"])).stdout).toContain(
          `  Used                 1 day, ${shown}\n`,
        );
      } finally {
        if (before === undefined) {
          delete process.env["TZ"];
        } else {
          process.env["TZ"] = before;
        }
      }
    },
  );

  it.each([
    [
      "a damaged file",
      "{",
      "Can't read the stats for this repo. They restart from zero the next time you use Tulis here.\n",
    ],
    [
      "a newer file",
      '{"version":2}',
      "Saved by a newer Tulis. Upgrade to see them.\n",
    ],
  ])("explains %s and leaves it alone", T, async (_name, text, message) => {
    plant(text);
    expect(await tulis(["stats"])).toEqual({
      code: 2,
      stdout: "",
      stderr: message,
    });
    expect(readFileSync(statsPath(), "utf8")).toBe(text);
  });

  it.each([
    ["no stats", undefined, 0],
    ["stats", "recorded", 0],
    ["a damaged file", "{", 2],
    ["a newer file", '{"version":2}', 2],
  ])("puts team-file notes on stderr with %s", T, async (_name, text, code) => {
    if (text === "recorded") await tulis(["fix", FIX_PAGE]);
    else if (text !== undefined) plant(text);
    const config = join(repo.dir, ".tulis", "config.yaml");
    writeFileSync(config, "version: 1\nnot-a-setting: true\n");
    try {
      const result = await tulis(["stats"]);
      expect(result.code).toBe(code);
      expect(result.stdout).not.toContain("not-a-setting");
      expect(result.stderr).toContain("not-a-setting");
    } finally {
      rmSync(config);
    }
  });

  it.each([
    [["stats", "extra"], 'tulis stats takes no arguments, but got "extra".\n'],
    [["stats", "--nope"], 'No option "--nope". See tulis stats --help\n'],
  ])("explains %j", T, async (args, message) => {
    expect(await tulis(args, tmpdir())).toEqual({
      code: 2,
      stdout: "",
      stderr: message,
    });
  });

  it("is listed in the help", T, async () => {
    const all = await tulis(["--help"], tmpdir());
    const flat = (text: string): string => text.replace(/\s+/g, " ");
    expect(flat(all.stdout)).toContain("stats Show your Tulis counts");
    const own = await tulis(["stats", "--help"], tmpdir());
    expect(own.code).toBe(0);
    expect(own.stdout).toBe(
      "tulis stats\n\nShow your Tulis counts, kept on this computer\n\n  --format <format>   text (default) or json\n",
    );
  });
});
