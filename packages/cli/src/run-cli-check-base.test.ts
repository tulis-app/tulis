import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { TestRepo } from "@tulis/testkit";
import { runCli } from "./run-cli.js";
import {
  firstPage,
  capture,
  checkPageText,
  repoForCheck,
} from "./test-support.js";

const T = { timeout: 30_000 };
const ESC = String.fromCodePoint(0x1b);
const GUIDE = "docs/guides/guide-1.md";

const repos: TestRepo[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
});

async function checkRepo(
  extra: Readonly<Record<string, string>> = {},
): Promise<TestRepo> {
  const repo = await repoForCheck(extra);
  repos.push(repo);
  return repo;
}

/** Guide 1 with prod's old "login" line 7, then the given lines from line 9. */
function guide(...more: string[]): string {
  return checkPageText("log in", [
    "Old drift: please login again.",
    "",
    ...more.flatMap((line) => [line, ""]),
  ]);
}

async function commit(
  repo: TestRepo,
  files: Readonly<Record<string, string>>,
  day = 2,
): Promise<string> {
  return repo.commit({
    message: "edit",
    files,
    date: new Date(Date.UTC(2026, 0, day, 12)),
  });
}

async function headId(repo: TestRepo): Promise<string> {
  return (await repo.git(["rev-parse", "HEAD"])).trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The line numbers flagged by `tulis check <page> <args>`, which must exit 0. */
async function flagged(
  repo: TestRepo,
  args: readonly string[],
  page = GUIDE,
): Promise<unknown[]> {
  const run = capture(repo.dir);
  const code = await runCli(
    ["check", page, "--format", "json", ...args],
    run.io,
  );
  expect(run.stderr()).not.toContain("Tulis can't find");
  expect(code).toBe(0);
  const json = firstPage(run.stdout());
  if (!Array.isArray(json["flags"])) {
    throw new Error("expected flags");
  }
  return json["flags"].map((flag: unknown) => {
    const range = isRecord(flag) ? flag["range"] : undefined;
    const start = isRecord(range) ? range["start"] : undefined;
    return isRecord(start) ? start["line"] : undefined;
  });
}

describe("tulis check --base", () => {
  it(
    "compares with an earlier commit of the branch, by ID, branch or tag",
    T,
    async () => {
      const repo = await checkRepo();
      const first = await commit(repo, { [GUIDE]: guide("Then login now.") });
      await repo.createBranch("earlier", first);
      await repo.git(["tag", "seen", first]);
      await commit(
        repo,
        { [GUIDE]: guide("Then login now.", "Also login here.") },
        3,
      );
      expect(await flagged(repo, [])).toEqual([9, 11]);
      for (const base of [first, first.slice(0, 8), "earlier", "seen"]) {
        expect(await flagged(repo, ["--base", base]), base).toEqual([11]);
      }
      expect(await flagged(repo, ["--base=HEAD"])).toEqual([]);
      const run = capture(repo.dir);
      const args = ["check", GUIDE, "--base", "earlier", "--format", "json"];
      expect(await runCli(args, run.io)).toBe(0);
      expect(JSON.parse(run.stdout())).toMatchObject({ base: first });
    },
  );

  it("does not flag other people's edits when prod moved on", T, async () => {
    const repo = await checkRepo();
    await commit(repo, {
      [GUIDE]: guide("A plain line.", "Then login now."),
    });
    await repo.checkout("main");
    // Prod rewords line 7, which the branch still has in its old form.
    const reworded = checkPageText("log in", ["Old drift: log in again.", ""]);
    const tip = await commit(repo, { [GUIDE]: reworded }, 3);
    await repo.checkout("work");
    expect(await flagged(repo, ["--base", tip])).toEqual([11]);
    expect(await flagged(repo, ["--base", "main"])).toEqual([11]);
  });

  it(
    "compares with the commit itself when the histories never meet",
    T,
    async () => {
      const repo = await checkRepo();
      const prod = await headId(repo);
      await repo.git(["checkout", "-q", "--orphan", "alone"]);
      await commit(repo, { [GUIDE]: guide("Then login now.") });
      expect(await flagged(repo, ["--base", prod])).toEqual([9]);
    },
  );

  it(
    "treats a page missing at the base as new, and checks a new page whole",
    T,
    async () => {
      const repo = await checkRepo();
      const prod = await headId(repo);
      const page = "docs/guides/fresh.md";
      await commit(repo, { [page]: checkPageText("login") });
      expect(await flagged(repo, ["--base", prod], page)).toEqual([5]);
      expect(await flagged(repo, ["--base", "HEAD"], page)).toEqual([]);

      const text = capture(repo.dir);
      expect(await runCli(["check", page, "--base", prod], text.io)).toBe(0);
      expect(text.stdout()).toContain("This is a new page");
    },
  );

  it(
    "names no branch split in a whole-page warning when --base is given",
    T,
    async () => {
      const repo = await checkRepo();
      const page = "docs/guides/moved.md";
      const base = await commit(repo, { [`${page}/inner.md`]: "# Inner\n" });
      await repo.git(["rm", "-q", "-r", "--", page]);
      await commit(repo, { [page]: checkPageText("login") }, 3);
      const run = capture(repo.dir);
      expect(await runCli(["check", page, "--base", base], run.io)).toBe(0);
      expect(run.stderr()).toContain(
        `In the version Tulis compared with, ${page} wasn't a normal file, so Tulis checked the whole page.\n`,
      );
      expect(run.stderr()).not.toContain("split off");
    },
  );

  it(
    "checks the whole page when the compared version is over the size limit",
    T,
    async () => {
      const repo = await checkRepo({
        ".tulis/config.yaml": "version: 1\nmaxFileSize: 1KB\n",
      });
      const base = await commit(repo, { [GUIDE]: guide("word ".repeat(400)) });
      await commit(repo, { [GUIDE]: guide("A plain line.") }, 3);
      // Line 7 is prod's own old "login", so only a whole-page check flags it.
      expect(await flagged(repo, ["--base", base])).toEqual([7]);
      const run = capture(repo.dir);
      expect(await runCli(["check", GUIDE, "--base", base], run.io)).toBe(0);
      expect(run.stderr()).toContain(
        `The version of ${GUIDE} Tulis compared with is over the size limit, so Tulis checked the whole page.\n`,
      );
    },
  );

  it(
    "exits 2 for a name it does not accept, and writes nothing",
    T,
    async () => {
      const repo = await checkRepo();
      const blob = (await repo.git(["rev-parse", `HEAD:${GUIDE}`])).trim();
      const files = readdirSync(repo.dir).sort();
      const bad = [
        "",
        "--output=x",
        "-x",
        "a..b",
        "a:b",
        "x^{tree}",
        "@{-1}",
        `a${ESC}b`,
        "a\nb",
      ];
      for (const typed of [...bad, blob]) {
        for (const scope of ["changed", "file"]) {
          const run = capture(repo.dir);
          const args = ["check", GUIDE, `--base=${typed}`, "--scope", scope];
          expect(await runCli(args, run.io), typed).toBe(2);
          expect(run.stdout()).toBe("");
          expect(run.stderr()).toContain(
            typed === blob
              ? `Tulis can't find the commit or branch "${blob}" in this clone.`
              : "isn't a commit or branch name Tulis accepts.",
          );
          expect(run.stderr()).not.toContain(ESC);
          expect(run.stderr().trimEnd().split("\n")).toHaveLength(1);
        }
      }
      // The name may also come as the next argument.
      const spaced = capture(repo.dir);
      expect(
        await runCli(["check", GUIDE, "--base", "--output=x"], spaced.io),
      ).toBe(2);
      expect(spaced.stderr()).toContain('"--output=x" isn\'t a commit');
      expect(readdirSync(repo.dir).sort()).toEqual(files);
      expect(existsSync(join(repo.dir, "x"))).toBe(false);
      // Stopped before the index was built.
      expect(existsSync(join(repo.dir, ".git", "tulis"))).toBe(false);
    },
  );
});
