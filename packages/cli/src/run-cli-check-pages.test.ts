import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cloneTestRepo, type TestRepo } from "@tulis/testkit";
import type * as Pena from "@tulis/pena";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "./run-cli.js";
import {
  capture,
  checkPageText,
  repoForCheck,
  type Captured,
} from "./test-support.js";
import { readCliVersion } from "./version.js";

const built = vi.hoisted(() => ({ count: 0 }));
type HistoryStatus = Pena.CheckEvidence["datesStatus"];
/** How the history read ends for each page in turn; empty means for real. */
const history = vi.hoisted((): { statuses: HistoryStatus[] } => ({
  statuses: [],
}));
/** The page whose prod copy can't be read again; undefined means none. */
const lostCopy = vi.hoisted((): { path: string | undefined } => ({
  path: undefined,
}));
vi.mock("@tulis/pena", async (importOriginal) => {
  const actual = await importOriginal<typeof Pena>();
  return {
    ...actual,
    buildIndex: (options: Parameters<typeof Pena.buildIndex>[0]) => {
      built.count += 1;
      return actual.buildIndex(options);
    },
    loadProdCopy: (
      options: Parameters<typeof Pena.loadProdCopy>[0],
    ): ReturnType<typeof Pena.loadProdCopy> =>
      options.path === lostCopy.path
        ? Promise.resolve({ kind: "unavailable", problem: "skipped" })
        : actual.loadProdCopy(options),
    collectCheckEvidence: async (
      options: Parameters<typeof Pena.collectCheckEvidence>[0],
    ) => {
      const evidence = await actual.collectCheckEvidence(options);
      const datesStatus = history.statuses.shift() ?? evidence.datesStatus;
      return { ...evidence, datesStatus };
    },
  };
});

const T = { timeout: 30_000 };
const ONE = "docs/guides/one.md";
const TWO = "docs/guides/two.md";
const NOTES = "notes.txt";
const SEP = `\n${"=".repeat(60)}\n\n`;
const SHALLOW =
  "This is a shallow clone, so Tulis couldn't use past edits or tell which docs are newer. Fetch the full history for surer results (fetch-depth: 0 in GitHub Actions).";

const repos: TestRepo[] = [];
afterEach(() => {
  history.statuses = [];
  lostCopy.path = undefined;
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
});

/** New pages on the work branch: ONE says "login", TWO does not. */
async function pagesRepo(
  extra: Readonly<Record<string, string>> = {},
): Promise<TestRepo> {
  const repo = await repoForCheck();
  repos.push(repo);
  await repo.commit({
    message: "new pages",
    files: {
      [ONE]: checkPageText("login"),
      [TWO]: checkPageText("log in"),
      [NOTES]: "login\n",
      ...extra,
    },
    date: new Date("2026-01-02T12:00:00Z"),
  });
  return repo;
}

async function check(
  dir: string,
  args: readonly string[],
): Promise<{ code: number; run: Captured }> {
  const run = capture(dir);
  const code = await runCli(["check", ...args], run.io);
  return { code, run };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parse(stdout: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(stdout);
  if (!isRecord(parsed)) {
    throw new Error("expected an object");
  }
  return parsed;
}

function pagesOf(stdout: string): Record<string, unknown>[] {
  const pages = parse(stdout)["pages"];
  if (!Array.isArray(pages)) {
    throw new Error("expected pages");
  }
  return pages.filter(isRecord);
}

/** What `tulis check` prints for ONE on its own. */
const ONE_TEXT = [
  `Tulis checked ${ONE} against 8 docs on main.`,
  "This is a new page, so it looked at the whole page, and found 1 place that differs from your house style.",
  "",
  "-".repeat(60),
  "1. Line 5: Wording: Sign in",
  '   You wrote:    "login"',
  '   House style:  "log in"',
  "   How sure:     Hint",
  '   Why:          Used in 8 of the 8 "docs" docs where this comes up.',
  "   Examples from your docs:",
  ...[1, 2, 3, 4, 5].map(
    (i) =>
      `     docs/guides/guide-${String(i)}.md, line 5: "You log in first."`,
  ),
  "   Check name: term.sign-in",
  "-".repeat(60),
  "",
].join("\n");

/** The JSON entry of ONE, its keys in the order they are printed. */
const ONE_JSON = {
  file: ONE,
  checked: true,
  linesChecked: "new-file",
  warnings: [],
  flags: [
    {
      file: ONE,
      range: { start: { line: 5, col: 5 }, end: { line: 5, col: 10 } },
      checkId: "term.sign-in",
      name: "Wording: Sign in",
      found: "login",
      expected: "log in",
      teamChoice: null,
      confidence: 0.36,
      level: "hint",
      dismissals: 0,
      suggestion: "log in",
      counts: { "log in": 8, login: 1 },
      countsFrom: { kind: "doc-type", docType: "docs" },
      evidence: [1, 2, 3, 4, 5].map((i) => ({
        file: `docs/guides/guide-${String(i)}.md`,
        line: 5,
        text: "You log in first.",
      })),
    },
  ],
  noClearConvention: [],
};

const NOTES_JSON = {
  file: NOTES,
  checked: false,
  notChecked: {
    reason: "not-markdown",
    message: `Tulis only checks Markdown pages (.md and .mdx files), so it didn't check ${NOTES}.`,
  },
  warnings: [],
  flags: [],
  noClearConvention: [],
};

/** The whole JSON output for the given pages, as printed. */
async function expectedJson(
  repo: TestRepo,
  pages: readonly unknown[],
): Promise<string> {
  const prodCommit = (await repo.git(["rev-parse", "main"])).trim();
  const output = {
    schemaVersion: 1,
    tulisVersion: readCliVersion(),
    prodRef: "main",
    prodCommit,
    base: null,
    scope: "changed",
    failOn: "none",
    failed: false,
    warnings: [],
    pages,
  };
  return `${JSON.stringify(output, null, 2)}\n`;
}

describe("tulis check with several pages", () => {
  it("prints one page exactly as before, in text and JSON", T, async () => {
    const repo = await pagesRepo();
    const text = await check(repo.dir, [ONE]);
    expect(text.run.stdout()).toBe(ONE_TEXT);
    const json = await check(repo.dir, [ONE, "--format", "json"]);
    expect(json.run.stdout()).toBe(await expectedJson(repo, [ONE_JSON]));
  });

  it(
    "gives each page's block in the order typed, then a summary",
    T,
    async () => {
      const repo = await pagesRepo();
      const two = (await check(repo.dir, [TWO])).run.stdout();
      const { code, run } = await check(repo.dir, [TWO, ONE]);
      expect(code).toBe(0);
      expect(run.stdout()).toBe(
        `${two}${SEP}${ONE_TEXT}${SEP}Tulis checked 2 pages and found 1 place that differs from your house style.\n`,
      );
      const json = await check(repo.dir, [TWO, ONE, "--format", "json"]);
      expect(pagesOf(json.run.stdout()).map((page) => page["file"])).toEqual([
        TWO,
        ONE,
      ]);
    },
  );

  it("reports pages it did not check and goes on", T, async () => {
    const repo = await pagesRepo();
    const notes = (await check(repo.dir, [NOTES])).run.stdout();
    const mixed = await check(repo.dir, [NOTES, ONE]);
    expect(mixed.code).toBe(0);
    expect(mixed.run.stdout()).toBe(
      `${notes}${SEP}${ONE_TEXT}${SEP}Tulis checked 1 page and found 1 place that differs from your house style. 1 page wasn't checked.\n`,
    );
    const json = await check(repo.dir, [ONE, NOTES, "--format", "json"]);
    expect(json.run.stdout()).toBe(
      await expectedJson(repo, [ONE_JSON, NOTES_JSON]),
    );
    repo.writeFile("more.txt", "x\n");
    const two = await check(repo.dir, [NOTES, "more.txt"]);
    expect(two.code).toBe(0);
    expect(two.run.stdout()).toContain(
      `${SEP}Tulis checked no pages. 2 pages weren't checked.\n`,
    );
  });

  it("checks a page given more than once only once", T, async () => {
    const repo = await pagesRepo();
    for (const again of [ONE, `./${ONE}`, join(repo.dir, ONE)]) {
      const { run } = await check(repo.dir, [ONE, again]);
      expect(run.stdout(), again).toBe(ONE_TEXT);
    }
    const { run } = await check(join(repo.dir, "docs", "guides"), [
      "one.md",
      "./one.md",
      "two.md",
      "one.md",
      "--format",
      "json",
    ]);
    expect(pagesOf(run.stdout()).map((page) => page["file"])).toEqual([
      ONE,
      TWO,
    ]);
  });

  it("stops the whole run when any page can't be used", T, async () => {
    const repo = await pagesRepo();
    mkdirSync(join(repo.dir, "folder.md"));
    writeFileSync(join(repo.dir, "..", "outside.md"), "x\n");
    const bad = [
      ["gone.md", "Tulis can't find gone.md."],
      ["folder.md", "folder.md isn't a file."],
      ["../outside.md", "../outside.md is outside this git repo"],
    ] as const;
    built.count = 0;
    for (const [page, message] of bad) {
      for (const format of ["text", "json"]) {
        const { code, run } = await check(repo.dir, [
          ONE,
          page,
          TWO,
          "--format",
          format,
        ]);
        expect(code, page).toBe(2);
        expect(run.stdout()).toBe("");
        expect(run.stderr()).toContain(message);
        expect(run.stderr().trimEnd().split("\n")).toHaveLength(1);
      }
    }
    expect(built.count).toBe(0);
    // The first bad page in the order typed is the one named.
    const first = await check(repo.dir, ["folder.md", "gone.md"]);
    expect(first.run.stderr()).toContain("folder.md isn't a file.");
    // A bad base is found before a bad page.
    const base = await check(repo.dir, ["gone.md", "--base", "a..b"]);
    expect(base.run.stderr()).toContain('"a..b" isn\'t a commit');
    expect(base.run.stderr()).not.toContain("gone.md");
  });

  it("builds the index once for all the pages", T, async () => {
    const repo = await pagesRepo();
    built.count = 0;
    const { code, run } = await check(repo.dir, [ONE, TWO, NOTES]);
    expect(code).toBe(0);
    expect(run.stdout()).toContain(
      `${SEP}Tulis checked 2 pages and found 1 place that differs from your house style. 1 page wasn't checked.\n`,
    );
    expect(built.count).toBe(1);
  });

  it(
    "prints run warnings once, then each page's with its path",
    T,
    async () => {
      const ignore = ["<!-- tulis-ignore-end -->", ""];
      const repo = await pagesRepo({
        [ONE]: checkPageText("log in", ignore),
        [TWO]: checkPageText("log in", ignore),
      });
      repo.writeFile(".tulis/decisions/ben.yaml", "version: 9\n");
      const alone = (await check(repo.dir, [ONE])).run.stderr().split("\n");
      expect(alone).toHaveLength(3);
      const [note, warning] = alone;
      expect(note).toContain(".tulis/decisions/ben.yaml");
      expect(warning).toMatch(/^Line 7: tulis-ignore-end/);

      const { run } = await check(repo.dir, [ONE, TWO]);
      expect(run.stderr()).toBe(
        `${String(note)}\n${ONE}: ${String(warning)}\n${TWO}: ${String(warning)}\n`,
      );
      const json = await check(repo.dir, [ONE, TWO, "--format", "json"]);
      expect(parse(json.run.stdout())["warnings"]).toEqual([note]);
      expect(pagesOf(json.run.stdout()).map((p) => p["warnings"])).toEqual([
        [warning],
        [warning],
      ]);
    },
  );

  it("says once that the prod history could not be read", T, async () => {
    const limited =
      "Tulis ran out of time reading the history of main, so some examples may not come from your newest docs.";
    const unavailable =
      "Tulis couldn't read the history of main, so the examples are picked by folder, not by how recent they are.";
    const repo = await pagesRepo({
      [TWO]: checkPageText("login", ["<!-- tulis-ignore-end -->", ""]),
    });
    const stray = `${TWO}: Line 7: tulis-ignore-end has no tulis-ignore-start before it, so it has no effect.\n`;
    // Fills the cache, so its own line is not in the output below.
    await check(repo.dir, [ONE]);

    history.statuses = ["limited", "limited"];
    const both = await check(repo.dir, [ONE, TWO]);
    expect(both.run.stderr()).toBe(`${limited}\n${stray}`);

    history.statuses = ["unavailable", "limited"];
    const mixed = await check(repo.dir, [ONE, TWO]);
    expect(mixed.run.stderr()).toBe(`${limited}\n${unavailable}\n${stray}`);

    history.statuses = ["complete", "limited"];
    const second = await check(repo.dir, [ONE, TWO, "--format", "json"]);
    expect(parse(second.run.stdout())["warnings"]).toEqual([limited]);

    // One page puts it in the same place.
    history.statuses = ["limited"];
    const text = await check(repo.dir, [ONE]);
    expect(text.run.stderr()).toBe(`${limited}\n`);
    history.statuses = ["limited"];
    const json = await check(repo.dir, [ONE, "--format", "json"]);
    expect(parse(json.run.stdout())["warnings"]).toEqual([limited]);
    expect(pagesOf(json.run.stdout())[0]?.["warnings"]).toEqual([]);
  });

  it("names the page whose prod version can't be read", T, async () => {
    const repo = await pagesRepo();
    await check(repo.dir, [ONE]);
    lostCopy.path = TWO;
    const { run } = await check(repo.dir, [ONE, TWO]);
    expect(run.stderr()).toBe(
      `${TWO}: Tulis couldn't read the main version of ${TWO} again, so that version still counts toward your house style. Tulis skipped it when reading it.\n`,
    );
  });

  it("says once that a shallow clone limits what it can tell", T, async () => {
    const source = await repoForCheck();
    repos.push(source);
    await source.checkout("main");
    const clone = await cloneTestRepo(source, { depth: 1, branch: "main" });
    repos.push(clone);
    clone.writeFile(ONE, checkPageText("login"));
    clone.writeFile(TWO, checkPageText("log in"));

    const text = await check(clone.dir, [ONE, TWO]);
    expect(text.code).toBe(0);
    expect(text.run.stderr().split(SHALLOW)).toHaveLength(2);
    expect(text.run.stderr().startsWith(`${SHALLOW}\n`)).toBe(true);
    expect(text.run.stderr()).not.toContain(`: ${SHALLOW}`);

    const json = await check(clone.dir, [ONE, "--format", "json"]);
    expect(parse(json.run.stdout())["warnings"]).toEqual([SHALLOW]);
    expect(pagesOf(json.run.stdout())[0]?.["warnings"]).toEqual([]);

    const fix = capture(clone.dir);
    expect(await runCli(["fix", ONE], fix.io)).toBe(0);
    expect(fix.stderr()).not.toContain("shallow clone, so Tulis couldn't use");
  });

  it("does not warn about a full clone", T, async () => {
    const repo = await pagesRepo();
    const { run } = await check(repo.dir, [ONE, TWO]);
    expect(run.stderr()).not.toContain("shallow");
  });
});
