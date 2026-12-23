import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cloneTestRepo, createTestRepo, type TestRepo } from "@tulis/testkit";
import type * as Pena from "@tulis/pena";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { runCli } from "./run-cli.js";
import { capture, repoForCheck } from "./test-support.js";
import { readCliVersion } from "./version.js";

// Finding the newest examples has 200 ms by default. A slow machine would then
// get a warning and other examples, so these exact outputs give it longer.
vi.mock("@tulis/pena", async (importOriginal) => {
  const actual = await importOriginal<typeof Pena>();
  return {
    ...actual,
    collectCheckEvidence: (
      options: Parameters<typeof Pena.collectCheckEvidence>[0],
    ) =>
      actual.collectCheckEvidence({
        ...options,
        lastChanged: { timeLimitMs: 30_000 },
      }),
  };
});

const T = { timeout: 60_000 };
const STRONG_PAGE = "docs/guides/guide-1.md";
const HINT_PAGE = "docs/guides/guide-2.md";
const CLEAN_PAGE = "docs/guides/guide-3.md";
const NOTES = "notes.txt";
const PAGES = [STRONG_PAGE, HINT_PAGE, CLEAN_PAGE, NOTES];

/** A line prod later rewords; the branch still has it like this. */
const OLD_LINE = "Old note: please login again.";

const NOTES_REASON = "Not checked: not a Markdown page.";
const SHALLOW =
  "Note: shallow clone, so past edits weren't used. Fetch the full history for surer results (fetch-depth: 0 in GitHub Actions).";
const NO_SPLIT =
  "Whole page checked: can't find where your branch left main (common in a shallow clone).";
/**
 * A shallow clone can't tell where the branch split off, so it compares with
 * prod's tip and also flags the line prod reworded since.
 */
function summary(place: Place): string {
  const flags = place.shallow
    ? "3 flags (1 strong, 2 hints)"
    : "2 flags (1 strong, 1 hint)";
  return `4 pages: 3 checked, 1 not checked, ${flags}`;
}

function guide(heading = "Next steps", extra: readonly string[] = []): string {
  return [
    "# Set up the agent",
    "",
    `## ${heading}`,
    "",
    "You log in first.",
    "",
    "To begin, open the SAP portal.",
    "",
    ...extra,
  ].join("\n");
}

/** Where a run happens, and what differs there. */
interface Place {
  readonly dir: string;
  readonly prodRef: string;
  readonly prodCommit: string;
  /** The name of the prod branch to give --base. */
  readonly branch: string;
  readonly shallow: boolean;
  readonly confidence: { readonly strong: number; readonly hint: number };
  /** The guides shown as examples, by number. */
  readonly examples: {
    readonly strong: readonly number[];
    readonly hint: readonly number[];
    /** For the flag only a shallow clone finds on the third page. */
    readonly clean: readonly number[];
  };
}

let source: TestRepo;
let clone: TestRepo;
let full: Place;
let shallow: Place;

/** A pull request: a branch changes pages, then prod moves on. */
beforeAll(async () => {
  source = await createTestRepo();
  const files: Record<string, string> = {
    ".tulis/variants.yaml":
      'version: 1\ngroups:\n  - id: sign-in\n    kind: synonym\n    variants: ["log in", "login"]\n',
    // One dismissal makes the word flag a hint.
    ".tulis/decisions/ada.yaml":
      'version: 1\ndismissals:\n  - check: term.sign-in\n    count: 1\n    last: "2026-12-01"\n',
  };
  for (let i = 1; i <= 31; i++) {
    files[`docs/guides/guide-${String(i)}.md`] = guide();
  }
  files["docs/guides/guide-31.md"] = guide().replace("log in", "login");
  files[CLEAN_PAGE] = guide("Next steps", [OLD_LINE, ""]);
  await source.commit({
    message: "prod docs",
    files,
    date: new Date("2026-01-01T12:00:00Z"),
  });
  await source.createBranch("work");
  await source.checkout("work");
  await source.commit({
    message: "the pull request",
    files: {
      [STRONG_PAGE]: guide("Next steps."),
      [HINT_PAGE]: guide("Next steps", ["Then login again.", ""]),
      [CLEAN_PAGE]: guide("Next steps", [
        OLD_LINE,
        "",
        "Then log in again.",
        "",
      ]),
      [NOTES]: "login\n",
    },
    date: new Date("2026-01-02T12:00:00Z"),
  });
  await source.checkout("main");
  const tip = await source.commit({
    message: "prod moves on",
    files: {
      [CLEAN_PAGE]: guide("Next steps", [
        OLD_LINE.replace("login", "log in"),
        "",
      ]),
    },
    date: new Date("2026-01-03T12:00:00Z"),
  });
  await source.checkout("work");

  // As a CI job gets it: one commit of the branch, then the prod commit.
  clone = await cloneTestRepo(source, { depth: 1, branch: "work" });
  await clone.git([
    "fetch",
    "-q",
    "--depth=1",
    "origin",
    "+refs/heads/main:refs/remotes/origin/main",
  ]);

  full = {
    dir: source.dir,
    prodRef: "main",
    prodCommit: tip,
    branch: "main",
    shallow: false,
    confidence: { strong: 0.82, hint: 0.66 },
    examples: {
      strong: [3, 10, 11, 12, 13],
      hint: [3, 1, 10, 11, 12],
      clean: [],
    },
  };
  shallow = {
    dir: clone.dir,
    prodRef: "origin/main",
    prodCommit: tip,
    branch: "origin/main",
    shallow: true,
    confidence: { strong: 0.93, hint: 0.73 },
    examples: {
      strong: [10, 11, 12, 13, 14],
      hint: [1, 10, 11, 12, 13],
      clean: [1, 10, 11, 12, 13],
    },
  };
}, 120_000);

afterAll(() => {
  source.cleanup();
  clone.cleanup();
});

async function tulis(
  dir: string,
  args: readonly string[],
  actions: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const run = capture(dir, {
    env: { ...process.env, GITHUB_ACTIONS: actions },
  });
  const code = await runCli(args, run.io);
  // The time taken is the one thing in the JSON that varies from run to run.
  const stdout = run.stdout().replace(/"elapsedMs": \d+,/, '"elapsedMs": 0,');
  return { code, stdout, stderr: run.stderr() };
}

type BaseKind = "default" | "branch" | "commit";
const BASES: readonly BaseKind[] = ["default", "branch", "commit"];

function baseArgs(place: Place, base: BaseKind): string[] {
  if (base === "default") {
    return [];
  }
  return ["--base", base === "branch" ? place.branch : place.prodCommit];
}

/** Without --base, a shallow clone can't tell where the branch split off. */
function wholePages(place: Place, base: BaseKind): boolean {
  return place.shallow && base === "default";
}

function warningLines(place: Place, base: BaseKind): string[] {
  return [
    ...(place.shallow ? [SHALLOW] : []),
    ...(wholePages(place, base)
      ? [STRONG_PAGE, HINT_PAGE, CLEAN_PAGE].map(
          (page) => `${page}: ${NO_SPLIT}`,
        )
      : []),
  ];
}

/** The "Examples" lines, one for each guide. */
function exampleText(
  numbers: readonly number[],
  line: number,
  text: string,
): string[] {
  return numbers.map((i, at) => {
    const label = at === 0 ? "    Examples     " : " ".repeat(17);
    return `${label}docs/guides/guide-${String(i)}.md:${String(line)}  "${text}"`;
  });
}

function expectedText(place: Place, base: BaseKind): string {
  const block = (page: string, flag: readonly string[]): string => {
    const hint = page !== STRONG_PAGE;
    const counts =
      flag.length === 0
        ? "No flags."
        : `1 flag: 1 ${hint ? "hint" : "strong"}.`;
    const looked = wholePages(place, base)
      ? "Whole page checked."
      : "Changed lines checked.";
    return [
      page,
      `${counts} ${looked}`,
      ...(flag.length === 0 ? [] : ["", ...flag]),
      "",
    ].join("\n");
  };
  const signInFlag = (examples: readonly number[]): string[] => [
    "  Line 9    Wording: Sign in  Hint  term.sign-in",
    '    You wrote    "login"',
    '    House style  "log in"',
    '    Used in      29 of 30 "docs" docs',
    "    Dismissed    1 time",
    ...exampleText(examples, 5, "You log in first."),
  ];
  return [
    block(STRONG_PAGE, [
      "  Line 3    Heading end punctuation  Strong  heading.end-punct",
      "    You wrote    Period",
      "    House style  No punctuation",
      '    Used in      30 of 30 "docs" docs',
      ...exampleText(place.examples.strong, 1, "Set up the agent"),
    ]),
    block(HINT_PAGE, signInFlag(place.examples.hint)),
    block(CLEAN_PAGE, place.shallow ? signInFlag(place.examples.clean) : []),
    `${NOTES}\n${NOTES_REASON}\n`,
    `${summary(place)}\n`,
  ].join("\n");
}

function expectedGithub(place: Place): string {
  const signIn = (page: string): string =>
    `::notice file=${page},line=9,col=${page === HINT_PAGE ? "6,endLine=9,endColumn=11" : "18,endLine=9,endColumn=23"},title=Tulis%3A Wording%3A Sign in (term.sign-in)::House style: "log in" (29 of 30 "docs" docs)`;
  return [
    `::warning file=${STRONG_PAGE},line=3,col=4,endLine=3,endColumn=15,title=Tulis%3A Heading end punctuation (heading.end-punct)::House style: No punctuation (30 of 30 "docs" docs)`,
    signIn(HINT_PAGE),
    ...(place.shallow ? [signIn(CLEAN_PAGE)] : []),
    summary(place),
    "",
  ].join("\n");
}

function expectedJson(
  place: Place,
  base: BaseKind,
  level: string,
  failed: boolean,
): string {
  const pageWarnings = wholePages(place, base) ? [NO_SPLIT] : [];
  const lines = wholePages(place, base)
    ? { linesChecked: "whole-page", wholePageReason: "no-merge-base" }
    : { linesChecked: "changed" };
  const totals = (strong: number, hint: number) => ({
    flags: strong + hint,
    strong,
    hint,
    fixable: strong + hint,
  });
  const checked = (
    file: string,
    flags: readonly unknown[],
    strong = 0,
  ): unknown => ({
    file,
    checked: true,
    ...lines,
    warnings: pageWarnings,
    flags,
    noClearConvention: [],
    docType: "docs",
    totals: totals(strong, flags.length - strong),
  });
  const range = (line: number, col: number, endCol: number): unknown => ({
    start: { line, col },
    end: { line, col: endCol },
  });
  const evidence = (
    numbers: readonly number[],
    line: number,
    text: string,
  ): unknown[] =>
    numbers.map((i) => ({
      file: `docs/guides/guide-${String(i)}.md`,
      line,
      text,
    }));
  const countsFrom = { kind: "doc-type", docType: "docs" };
  const signIn = (
    file: string,
    col: number,
    examples: readonly number[],
  ): unknown => ({
    file,
    range: range(9, col, col + 5),
    checkId: "term.sign-in",
    name: "Wording: Sign in",
    found: "login",
    expected: "log in",
    teamChoice: null,
    confidence: place.confidence.hint,
    level: "hint",
    dismissals: 1,
    suggestion: "log in",
    counts: { "log in": 29, login: 1 },
    countsFrom,
    evidence: evidence(examples, 5, "You log in first."),
    foundText: "login",
    expectedText: "log in",
    fixable: true,
    historyFix: null,
  });
  const output = {
    schemaVersion: 1,
    tulisVersion: readCliVersion(),
    prodRef: place.prodRef,
    prodCommit: place.prodCommit,
    base: base === "default" ? null : place.prodCommit,
    scope: "changed",
    failOn: level,
    failed,
    warnings: place.shallow ? [SHALLOW] : [],
    pages: [
      checked(
        STRONG_PAGE,
        [
          {
            file: STRONG_PAGE,
            range: range(3, 4, 15),
            checkId: "heading.end-punct",
            name: "Heading end punctuation",
            found: "period",
            expected: "none",
            teamChoice: null,
            confidence: place.confidence.strong,
            level: "strong",
            dismissals: 0,
            counts: { none: 30 },
            countsFrom,
            evidence: evidence(place.examples.strong, 1, "Set up the agent"),
            foundText: "Period",
            expectedText: "No punctuation",
            fixable: true,
            historyFix: null,
          },
        ],
        1,
      ),
      checked(HINT_PAGE, [signIn(HINT_PAGE, 6, place.examples.hint)]),
      checked(
        CLEAN_PAGE,
        place.shallow ? [signIn(CLEAN_PAGE, 18, place.examples.clean)] : [],
      ),
      {
        file: NOTES,
        checked: false,
        notChecked: { reason: "not-markdown", message: NOTES_REASON },
        warnings: [],
        flags: [],
        noClearConvention: [],
        docType: null,
        totals: totals(0, 0),
      },
    ],
    command: "check",
    elapsedMs: 0,
    prodBranch: place.branch.replace("origin/", ""),
    docsCompared: 31,
    totals: {
      pages: 4,
      pagesChecked: 3,
      ...totals(1, place.shallow ? 2 : 1),
    },
  };
  return `${JSON.stringify(output, null, 2)}\n`;
}

const lines = (list: readonly string[]): string =>
  list.map((line) => `${line}\n`).join("");

/** In text output an empty line comes before the warnings. */
const textStderr = (list: readonly string[]): string =>
  list.length === 0 ? "" : lines(["", ...list]);

function checkArgs(
  place: Place,
  base: BaseKind,
  format: string,
  level: string,
): string[] {
  const options = ["--fail-on", level, "--format", format];
  return ["check", ...PAGES, ...baseArgs(place, base), ...options];
}

/** Checks the exact github output for one base and fail level. */
async function expectGithub(
  place: Place,
  base: BaseKind,
  level: string,
  actions: string,
): Promise<void> {
  const args = checkArgs(place, base, "github", level);
  expect(await tulis(place.dir, args, actions)).toEqual({
    code: level === "none" ? 0 : 1,
    stdout: expectedGithub(place),
    stderr: lines([...warningLines(place, base), `${NOTES}: ${NOTES_REASON}`]),
  });
}

describe.each([
  { name: "a full clone", at: () => full, jsonBase: "commit" as const },
  { name: "a depth-1 clone", at: () => shallow, jsonBase: "branch" as const },
])("tulis check on a pull request, in $name", ({ at, jsonBase }) => {
  it.each(BASES)(
    "gives the exact github notes with the base as %s",
    T,
    async (base) => {
      await expectGithub(at(), base, "hint", "true");
    },
  );

  it("gives the exact JSON", T, async () => {
    const place = at();
    const args = checkArgs(place, jsonBase, "json", "strong");
    expect(await tulis(place.dir, args, "true")).toEqual({
      code: 1,
      stdout: expectedJson(place, jsonBase, "strong", true),
      stderr: "",
    });
  });

  it("gives the exact text", T, async () => {
    const place = at();
    const args = checkArgs(place, "default", "text", "none");
    expect(await tulis(place.dir, args, "true")).toEqual({
      code: 0,
      stdout: expectedText(place, "default"),
      stderr: textStderr(warningLines(place, "default")),
    });
  });
});

describe("tulis check on a pull request", () => {
  // "hint" is run by the tests of each base above.
  it.each(["none", "strong"])("exits by --fail-on %s", T, async (level) => {
    await expectGithub(full, "branch", level, "true");
  });

  it("counts only the flags of the pages given", T, async () => {
    const code = async (page: string, level: string): Promise<number> => {
      const args = ["check", page, "--base", "main", "--fail-on", level];
      return (await tulis(full.dir, args, "true")).code;
    };
    expect(await code(STRONG_PAGE, "strong")).toBe(1);
    expect(await code(HINT_PAGE, "strong")).toBe(0);
    expect(await code(HINT_PAGE, "hint")).toBe(1);
    expect(await code(CLEAN_PAGE, "hint")).toBe(0);
  });

  it("gives the same output outside GitHub Actions", T, async () => {
    await expectGithub(full, "default", "none", "");
    const json = checkArgs(full, "default", "json", "none");
    expect((await tulis(full.dir, json, "")).stdout).toBe(
      expectedJson(full, "default", "none", false),
    );
    const text = checkArgs(full, "default", "text", "none");
    expect((await tulis(full.dir, text, "")).stdout).toBe(
      expectedText(full, "default"),
    );
  });
});

const ACTIONS = ["true", ""] as const;
const NEW_PAGE = "docs/guides/new.md";
const BELL = String.fromCodePoint(7);
const onWindows = process.platform === "win32";
const HELP = "See tulis check --help";

/** Arguments after "check", the exit code, and what stderr says. */
type Case = readonly [string, readonly string[], number, string];

const USAGE: readonly Case[] = [
  ["no page", [], 2, "Which page? For example: tulis check docs/index.md\n"],
  [
    "an unknown option",
    [NEW_PAGE, "--zzzzzzzz"],
    2,
    `No option "--zzzzzzzz". ${HELP}\n`,
  ],
  [
    "a bad --scope",
    [NEW_PAGE, "--scope", "x"],
    2,
    '--scope is changed or file, not "x".\n',
  ],
  [
    "a bad --format",
    [NEW_PAGE, "--format", "x"],
    2,
    '--format is text, json or github, not "x".\n',
  ],
  [
    "a bad --fail-on",
    [NEW_PAGE, "--fail-on", "x"],
    2,
    '--fail-on is none, strong or hint, not "x".\n',
  ],
  [
    "--scope with no value",
    [NEW_PAGE, "--scope"],
    2,
    "--scope needs a value: changed or file.\n",
  ],
  [
    "--format with no value",
    [NEW_PAGE, "--format"],
    2,
    "--format needs a value: text, json or github.\n",
  ],
  [
    "--fail-on with no value",
    [NEW_PAGE, "--fail-on"],
    2,
    "--fail-on needs a value: none, strong or hint.\n",
  ],
  ["--base with no value", [NEW_PAGE, "--base"], 2, "--base needs a value.\n"],
];

const RUNS: readonly Case[] = [
  ["a flag, no --fail-on", [NEW_PAGE], 0, ""],
  ["a hint, --fail-on none", [NEW_PAGE, "--fail-on", "none"], 0, ""],
  ["a hint, --fail-on strong", [NEW_PAGE, "--fail-on", "strong"], 0, ""],
  ["a hint, --fail-on hint", [NEW_PAGE, "--fail-on", "hint"], 1, ""],
  [
    "no flags",
    ["docs/guides/guide-2.md", "--scope", "file", "--fail-on", "hint"],
    0,
    "",
  ],
  ["a page not checked", ["notes.txt", "--fail-on", "hint"], 0, ""],
  ["a missing page", ["gone.md"], 2, "Can't find gone.md.\n"],
  [
    "a flag and a missing page",
    [NEW_PAGE, "gone.md", "--fail-on", "hint"],
    2,
    "Can't find gone.md.\n",
  ],
  ["a folder", ["docs"], 2, "docs isn't a file.\n"],
  [
    "a page outside the repo",
    ["../outside.md"],
    2,
    "../outside.md is outside this repo.\n",
  ],
  [
    "a base name it does not accept",
    [NEW_PAGE, "--base", "a..b"],
    2,
    '--base takes a commit ID or branch name, not "a..b".\n',
  ],
  [
    "a base it can't find",
    [NEW_PAGE, "--base", "nope"],
    2,
    'Can\'t find the commit or branch "nope". In a shallow clone, fetch it first.\n',
  ],
];

describe("every exit code of tulis check", () => {
  let repo: TestRepo;
  const others: TestRepo[] = [];
  const folders: string[] = [];

  beforeAll(async () => {
    repo = await repoForCheck();
    repo.writeFile(NEW_PAGE, "# Set up the agent\n\nYou login first.\n");
    repo.writeFile("notes.txt", "login\n");
    // In the folder that holds the repo, which cleanup removes.
    writeFileSync(join(repo.dir, "..", "outside.md"), "x\n");
  }, 60_000);

  afterAll(() => {
    for (const each of [repo, ...others]) {
      each.cleanup();
    }
    for (const folder of folders) {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it.each([...USAGE, ...RUNS])("%s: %j", T, async (_case, args, code, say) => {
    for (const actions of ACTIONS) {
      const run = await tulis(repo.dir, ["check", ...args], actions);
      expect(run.code).toBe(code);
      expect(run.stderr).toBe(say);
      expect(run.stdout === "").toBe(code === 2);
    }
  });

  /** A run that can't start: exit code 2 and, but for JSON, nothing on stdout. */
  async function cannotRun(
    dir: string,
    say: string,
    code: string,
  ): Promise<void> {
    for (const actions of ACTIONS) {
      for (const format of ["text", "json", "github"]) {
        const args = ["check", NEW_PAGE, "--fail-on", "hint"];
        const run = await tulis(dir, [...args, "--format", format], actions);
        expect(run.code).toBe(2);
        expect(run.stderr).toContain(say);
        if (format === "json") {
          expect(JSON.parse(run.stdout)).toEqual({
            schemaVersion: 1,
            tulisVersion: readCliVersion(),
            command: "check",
            warnings: [],
            error: { code, message: run.stderr.slice(0, -1) },
          });
        } else {
          expect(run.stdout).toBe("");
        }
      }
    }
  }

  it("exits 2 outside a git repo", T, async () => {
    const folder = mkdtempSync(join(tmpdir(), "tulis-ci-no-repo-"));
    folders.push(folder);
    await cannotRun(folder, "Not a git repo.", "not-a-git-repo");
  });

  it("exits 2 with no prod branch", T, async () => {
    const other = await createTestRepo({ branch: "trunk" });
    others.push(other);
    await other.commit({ message: "docs", files: { "a.md": "# A\n" } });
    // The prod branch is looked for only after the pages are read.
    other.writeFile(NEW_PAGE, "# A\n");
    const say = "Can't find your prod branch, main.";
    await cannotRun(other.dir, say, "no-prod-branch");
  });

  it("exits 2 with a config it can't use", T, async () => {
    const other = await repoForCheck({ ".tulis/config.yaml": "version: [\n" });
    others.push(other);
    await cannotRun(other.dir, ".tulis/config.yaml", "team-file-problem");
  });

  // Windows can't hold such a name.
  it.skipIf(onWindows)("exits 2 for a page with a bad name", T, async () => {
    repo.writeFile(`a${BELL}.md`, "x\n");
    const run = await tulis(repo.dir, ["check", `a${BELL}.md`], "true");
    expect(run).toEqual({
      code: 2,
      stdout: "",
      stderr: "Can't check a?.md: unsafe characters in its name.\n",
    });
  });

  it.skipIf(onWindows)("exits 2 for a link", T, async () => {
    mkdirSync(join(repo.dir, "links"), { recursive: true });
    symlinkSync(
      join(repo.dir, "docs", "guides", "guide-2.md"),
      join(repo.dir, "links", "page.md"),
    );
    const run = await tulis(repo.dir, ["check", "links/page.md"], "true");
    expect(run).toEqual({
      code: 2,
      stdout: "",
      stderr:
        "links/page.md is a link or in a linked folder. Use the real file's path.\n",
    });
  });
});
