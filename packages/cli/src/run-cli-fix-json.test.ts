import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TestRepo } from "@tulis/testkit";
import { runCli } from "./run-cli.js";
import {
  capture,
  firstPage,
  FIX_PAGE,
  repoForCheck,
  repoForFix,
} from "./test-support.js";

const BOM = String.fromCodePoint(0xfeff);
const ESC = String.fromCodePoint(0x1b);
const BIDI = String.fromCodePoint(0x202e);

/** Runs just before the real save, so a test can change what it does. */
const hook: {
  beforeSave: (() => void) | undefined;
  result: "not-utf8" | "missing" | undefined;
  /** How often the fixes of a page were worked out. */
  plans: number;
} = vi.hoisted(() => ({ beforeSave: undefined, result: undefined, plans: 0 }));

vi.mock("@tulis/pena", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tulis/pena")>();
  return {
    ...actual,
    planPageFixes: (
      ...args: Parameters<typeof actual.planPageFixes>
    ): ReturnType<typeof actual.planPageFixes> => {
      hook.plans += 1;
      return actual.planPageFixes(...args);
    },
    writePageFile: (
      options: Parameters<typeof actual.writePageFile>[0],
    ): ReturnType<typeof actual.writePageFile> => {
      hook.beforeSave?.();
      return hook.result === undefined
        ? actual.writePageFile(options)
        : Promise.resolve({ kind: hook.result });
    },
  };
});

const repos: TestRepo[] = [];
afterEach(() => {
  hook.beforeSave = undefined;
  hook.result = undefined;
  hook.plans = 0;
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
});

async function fixRepo(): Promise<TestRepo> {
  const repo = await repoForFix();
  repos.push(repo);
  return repo;
}

interface Place {
  readonly line: number;
  readonly col: number;
}

interface Range {
  readonly start: Place;
  readonly end: Place;
}

interface FixOutput {
  readonly fixes: readonly {
    readonly edits: readonly {
      readonly range: Range;
      readonly oldText: string;
      readonly newText: string;
    }[];
  }[];
}

/** Applies the edits of the JSON to the page, by line and column alone. */
function applyJsonEdits(text: string, json: string): string {
  const { fixes } = JSON.parse(json) as FixOutput;
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\n") starts.push(i + 1);
  }
  const offset = (place: Place): number =>
    (starts[place.line - 1] ?? 0) + place.col - 1;
  const edits = fixes
    .flatMap((entry) => entry.edits)
    .sort((a, b) => offset(b.range.start) - offset(a.range.start));
  let result = text;
  for (const edit of edits) {
    const start = offset(edit.range.start);
    const end = offset(edit.range.end);
    expect(result.slice(start, end)).toBe(edit.oldText);
    result = result.slice(0, start) + edit.newText + result.slice(end);
  }
  return result;
}

async function run(repo: TestRepo, args: readonly string[]) {
  const out = capture(repo.dir);
  const code = await runCli([...args], out.io);
  return { code, stdout: out.stdout(), stderr: out.stderr() };
}

function savedStats(repo: TestRepo): unknown {
  return JSON.parse(
    readFileSync(join(repo.dir, ".git", "tulis", "stats.json"), "utf8"),
  );
}

/** The JSON with the parts that differ from run to run taken out. */
function parsed(json: string): Record<string, unknown> {
  const value = JSON.parse(json) as Record<string, unknown>;
  return { ...value, tulisVersion: "v", elapsedMs: 0, prodCommit: "c" };
}

function range(line: number, col: number, endLine: number, endCol: number) {
  return {
    start: { line, col },
    end: { line: endLine, col: endCol },
  };
}

function wordFix(line: number, col: number) {
  const where = range(line, col, line, col + "login".length);
  return {
    checkId: "term.sign-in",
    name: "Wording: Sign in",
    range: where,
    edits: [{ range: where, oldText: "login", newText: "log in" }],
  };
}

const EXPECTED = {
  schemaVersion: 1,
  tulisVersion: "v",
  command: "fix",
  elapsedMs: 0,
  warnings: [],
  prodBranch: "main",
  prodRef: "main",
  prodCommit: "c",
  file: FIX_PAGE,
  checked: true,
  notChecked: null,
  linesChecked: "new-file",
  wholePageReason: null,
  docType: "docs",
  scope: "changed",
  write: false,
  saved: false,
  fixed: 2,
  left: 1,
  fixes: [wordFix(5, 5), wordFix(7, 6)],
  insideRewrite: [],
  notFixed: [
    {
      checkId: "heading.case.h2plus",
      name: "Lower heading case",
      range: range(9, 4, 9, 14),
      reason: "no-automatic-fix",
    },
  ],
};

describe("tulis fix --format json", () => {
  it(
    "shows every fix without saving, with the fields in order",
    { timeout: 30_000 },
    async () => {
      const repo = await fixRepo();
      const before = readFileSync(join(repo.dir, FIX_PAGE), "utf8");
      // The first run of a repo says it started a cache.
      await run(repo, ["fix", FIX_PAGE]);
      const json = await run(repo, ["fix", FIX_PAGE, "--format", "json"]);
      expect(json.code).toBe(0);
      expect(json.stderr).toBe("");
      expect(parsed(json.stdout)).toEqual(EXPECTED);
      expect(Object.keys(parsed(json.stdout))).toEqual(Object.keys(EXPECTED));
      expect(readFileSync(join(repo.dir, FIX_PAGE), "utf8")).toBe(before);
      // The text run and the JSON run each count.
      expect(savedStats(repo)).toMatchObject({ fixPreviews: 2 });
    },
  );

  it.each([
    ["LF", "\n", ""],
    ["CRLF", "\r\n", ""],
    ["a byte order mark", "\n", BOM],
  ])(
    "gives edits that make exactly the saved file, with %s",
    { timeout: 30_000 },
    async (_name, newline, mark) => {
      const repo = await fixRepo();
      // A fix on the first line too, where a byte order mark would show.
      const before =
        mark + ["You login first.", "", "Then login again.", ""].join(newline);
      writeFileSync(join(repo.dir, FIX_PAGE), before);
      const json = await run(repo, [
        "fix",
        FIX_PAGE,
        "--scope",
        "file",
        "--write",
        "--format",
        "json",
      ]);
      expect(json.code).toBe(0);
      expect(parsed(json.stdout)).toMatchObject({
        linesChecked: "whole-page",
        scope: "file",
        write: true,
        saved: true,
        fixed: 2,
      });
      const saved = readFileSync(join(repo.dir, FIX_PAGE), "utf8");
      expect(saved).not.toBe(before);
      expect(applyJsonEdits(before, json.stdout)).toBe(saved);
      expect(savedStats(repo)).toMatchObject({ fixesSaved: 1 });
    },
  );

  it(
    "says a page was not checked, with empty lists",
    { timeout: 30_000 },
    async () => {
      const repo = await repoForCheck({ "notes.txt": "login\n" });
      repos.push(repo);
      repo.writeFile(".tulis/decisions/bad.yaml", "version: [\n");
      const args = ["fix", "notes.txt", "--scope", "file", "--write"];
      const text = await run(repo, args);
      const json = await run(repo, [...args, "--format", "json"]);
      expect(json.code).toBe(0);
      expect(json.stderr).toBe("");
      expect(text.stderr).toContain(".tulis/decisions/bad.yaml");
      expect(parsed(json.stdout)).toMatchObject({
        warnings: text.stderr.trimEnd().split("\n"),
        file: "notes.txt",
        checked: false,
        notChecked: {
          reason: "not-markdown",
          message: "Not checked: not a Markdown page.",
        },
        linesChecked: null,
        wholePageReason: null,
        docType: null,
        scope: "file",
        write: true,
        saved: false,
        fixed: 0,
        left: 0,
        fixes: [],
        insideRewrite: [],
        notFixed: [],
      });
      expect(Object.keys(parsed(json.stdout))).toEqual(Object.keys(EXPECTED));
    },
  );

  it(
    "says nothing was saved when no fix exists, and why the whole page was checked",
    { timeout: 30_000 },
    async () => {
      const repo = await fixRepo();
      await repo.git(["checkout", "-q", "--orphan", "lonely"]);
      // Outside every folder, so it has no doc type.
      const page = "fresh.md";
      const before =
        "# Set up the agent\n\n## Next Steps\n\nYou log in first.\n";
      writeFileSync(join(repo.dir, page), before);
      await repo.git(["add", "-A"]);
      await repo.git(["commit", "-q", "-m", "lonely"]);
      const text = await run(repo, ["fix", page, "--write"]);
      const json = await run(repo, [
        "fix",
        page,
        "--write",
        "--format",
        "json",
      ]);
      expect(json.code).toBe(0);
      expect(json.stderr).toBe("");
      expect(text.stderr).toContain("find where your branch left main");
      const output = parsed(json.stdout);
      expect(text.stderr.split("\n")).toEqual(
        expect.arrayContaining(output["warnings"] as string[]),
      );
      expect(output["warnings"]).toHaveLength(1);
      expect(output).toMatchObject({
        checked: true,
        linesChecked: "whole-page",
        wholePageReason: "no-merge-base",
        docType: null,
        write: true,
        saved: false,
        fixed: 0,
        left: 1,
        fixes: [],
        notFixed: [
          { checkId: "heading.case.h2plus", reason: "no-automatic-fix" },
        ],
      });
      expect(readFileSync(join(repo.dir, page), "utf8")).toBe(before);
    },
  );

  it.each([
    ["page-changed", undefined],
    ["page-not-utf8", "not-utf8" as const],
    // This one is thrown, not returned.
    ["page-not-usable", "missing" as const],
  ])(
    "fails with %s, the same stderr as text mode and its warnings",
    { timeout: 30_000 },
    async (code, result) => {
      const repo = await fixRepo();
      const path = join(repo.dir, FIX_PAGE);
      const original = readFileSync(path, "utf8");
      repo.writeFile(".tulis/decisions/bad.yaml", "version: [\n");
      // The first run of a repo says it started a cache.
      await run(repo, ["fix", FIX_PAGE]);
      hook.result = result;
      hook.beforeSave = () => {
        if (result === undefined) writeFileSync(path, "Changed.\n");
      };
      const text = await run(repo, ["fix", FIX_PAGE, "--write"]);
      writeFileSync(path, original);
      const json = await run(repo, [
        "fix",
        FIX_PAGE,
        "--write",
        "--format",
        "json",
      ]);
      expect(json.code).toBe(2);
      expect(text.code).toBe(2);
      expect(json.stderr).toBe(text.stderr);
      const lines = text.stderr.trimEnd().split("\n");
      const message = lines.pop();
      expect(lines.join("\n")).toContain(".tulis/decisions/bad.yaml");
      expect(parsed(json.stdout)).toMatchObject({
        command: "fix",
        warnings: lines,
        error: { code, message },
      });
    },
  );

  it(
    "marks as fixable in check exactly what fix lists",
    { timeout: 30_000 },
    async () => {
      const repo = await fixRepo();
      const check = await run(repo, ["check", FIX_PAGE, "--format", "json"]);
      const fix = await run(repo, ["fix", FIX_PAGE, "--format", "json"]);
      const page = firstPage(check.stdout) as {
        flags: { checkId: string; range: Range; fixable: boolean }[];
        docType: unknown;
        totals: unknown;
      };
      const { fixes } = JSON.parse(fix.stdout) as {
        fixes: { checkId: string; range: Range }[];
      };
      const place = ({ checkId, range: at }: (typeof fixes)[number]) => ({
        checkId,
        range: at,
      });
      expect(page.flags.filter((flag) => flag.fixable).map(place)).toEqual(
        fixes.map(place),
      );
      expect(page.flags.map((flag) => flag.fixable)).toEqual([
        true,
        true,
        false,
      ]);
      expect(page.docType).toBe("docs");
      expect(page.totals).toMatchObject({ flags: 3, fixable: 2 });
      expect(JSON.parse(check.stdout)).toMatchObject({
        command: "check",
        prodBranch: "main",
        docsCompared: 8,
        totals: { pages: 1, pagesChecked: 1, flags: 3, fixable: 2 },
      });
    },
  );

  it(
    "works out the fixes in check only for JSON",
    { timeout: 30_000 },
    async () => {
      const repo = await fixRepo();
      for (const [format, plans] of [
        ["text", 0],
        ["github", 0],
        ["json", 1],
      ] as const) {
        hook.plans = 0;
        const check = await run(repo, ["check", FIX_PAGE, "--format", format]);
        expect(check.code).toBe(0);
        expect(hook.plans).toBe(plans);
      }
    },
  );

  // Windows doesn't allow these characters in a file name.
  it.skipIf(process.platform === "win32")(
    "gives a hostile path and page text exactly, and nothing raw on stdout",
    { timeout: 30_000 },
    async () => {
      const repo = await repoForCheck();
      repos.push(repo);
      const page = `docs/guides/a${BIDI}"<b>.md`;
      const before = `# Set up the agent\n\nYou login ${ESC}[31m first.\n`;
      await repo.commit({
        message: "hostile",
        files: { [page]: before },
        date: new Date("2026-01-02T12:00:00Z"),
      });
      const json = await run(repo, ["fix", page, "--format", "json"]);
      expect(json.stdout).not.toContain(ESC);
      expect(parsed(json.stdout)["file"]).toBe(page);
      expect(applyJsonEdits(before, json.stdout)).toBe(
        before.replace("login", "log in"),
      );
    },
  );
});
