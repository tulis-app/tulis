import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runCli } from "./run-cli.js";
import { capture, repoForCheck } from "./test-support.js";
import { readCliVersion } from "./version.js";

const T = { timeout: 30_000 };
let repo: TestRepo;
let home: string;
const others: TestRepo[] = [];

beforeAll(async () => {
  repo = await repoForCheck();
  await repo.git(["config", "user.name", "Ada"]);
  home = mkdtempSync(join(tmpdir(), "tulis-home-"));
}, 60_000);

afterAll(() => {
  for (const made of [repo, ...others]) made.cleanup();
  rmSync(home, { recursive: true, force: true });
});

function inRepo(...path: string[]): string {
  return join(repo.dir, ...path);
}

function plant(path: string, text: string): void {
  mkdirSync(inRepo(path, ".."), { recursive: true });
  writeFileSync(inRepo(path), text);
}

const STATS = ".git/tulis/stats.json";
const DECISIONS = ".tulis/decisions";
const VARIANTS = ".tulis/variants.yaml";
let variants: string;

beforeAll(() => {
  variants = readFileSync(inRepo(VARIANTS), "utf8");
});

beforeEach(() => {
  rmSync(inRepo(".git", "tulis"), { recursive: true, force: true });
  rmSync(inRepo(DECISIONS), { recursive: true, force: true });
  rmSync(inRepo(".tulis", "config.yaml"), { force: true });
  writeFileSync(inRepo(VARIANTS), variants);
});

/** A writer with an empty git config of their own. */
function env(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: home,
    GITHUB_ACTIONS: "",
  };
}

/** Runs `args` with `--format json`. */
async function json(args: readonly string[], cwd: string = repo.dir) {
  const run = capture(cwd, { env: env() });
  const code = await runCli([...args, "--format", "json"], run.io);
  return { code, stdout: run.stdout(), stderr: run.stderr() };
}

/** The parsed object without `elapsedMs`, which is checked to be a number. */
function parsed(stdout: string): unknown {
  const value: unknown = JSON.parse(stdout);
  if (typeof value !== "object" || value === null || !("elapsedMs" in value)) {
    return value;
  }
  expect(typeof value.elapsedMs).toBe("number");
  return { ...value, elapsedMs: undefined };
}

function head(command: string, warnings: readonly string[] = []) {
  return {
    schemaVersion: 1,
    tulisVersion: readCliVersion(),
    command,
    warnings,
  };
}

/** Checks a run that could not do what was asked. */
function expectFailure(
  result: { code: number; stdout: string; stderr: string },
  command: string,
  errorCode: string,
  message: string,
  warnings: readonly string[] = [],
): void {
  expect(result.code).toBe(2);
  expect(result.stderr).toBe(
    [...warnings, message].map((line) => `${line}\n`).join(""),
  );
  expect(JSON.parse(result.stdout)).toEqual({
    ...head(command, warnings),
    error: { code: errorCode, message },
  });
}

const NONE = { strong: 0, hint: 0, fixed: 0, dismissed: 0 };

function counts(strong: number, hint: number, fixed: number, dismissed = 0) {
  return { strong, hint, fixed, dismissed };
}

describe("tulis stats --format json", () => {
  it("gives null for everything when there are no stats", T, async () => {
    const result = await json(["stats"]);
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(parsed(result.stdout)).toEqual({
      ...head("stats"),
      status: "none",
      firstDay: null,
      lastDay: null,
      daysUsed: null,
      checkRuns: null,
      pagesChecked: null,
      pagesWithoutFlags: null,
      fixPreviews: null,
      fixesSaved: null,
      pairsAccepted: null,
      pairsRejected: null,
      lastIndex: null,
      checks: [],
      teamGroups: null,
      teamFileWarnings: 0,
    });
    expect(existsSync(inRepo(STATS))).toBe(false);
  });

  const stored = {
    version: 1,
    firstDay: "2026-01-01",
    lastDay: "2026-01-04",
    daysUsed: 2,
    checkRuns: 3,
    pagesChecked: 4,
    pagesWithoutFlags: 1,
    fixPreviews: 5,
    fixesSaved: 6,
    pairsAccepted: 7,
    pairsRejected: 8,
    lastIndex: { elapsedMs: 900, docs: 8 },
    checks: {
      "ui.format": counts(0, 1, 0),
      "code.shell-prompt": counts(0, 0, 0, 1),
      "heading.end-punct": counts(0, 0, 0, 1),
      "shape.intro": counts(0, 0, 0, 2),
      "procedure.intro": counts(0, 0, 3),
      "code.fence": counts(2, 1, 0),
      "shape.sections": NONE,
    },
    teamGroups: counts(1, 2, 3, 4),
  };

  it("gives every count, in the order of the text table", T, async () => {
    const text = `${JSON.stringify(stored)}\n`;
    plant(STATS, text);
    const result = await json(["stats"]);
    expect(result).toMatchObject({ code: 0, stderr: "" });
    const { checks } = stored;
    const plain = { ...stored, version: undefined };
    const named = (checkId: keyof typeof checks, name: string) => ({
      checkId,
      name,
      ...checks[checkId],
    });
    expect(parsed(result.stdout)).toEqual({
      ...head("stats"),
      ...plain,
      status: "found",
      checks: [
        named("code.fence", "Code fence style"),
        named("ui.format", "UI label format"),
        named("procedure.intro", "Procedure introduction"),
        named("shape.intro", "Intro paragraph after the title"),
        named("heading.end-punct", "Heading end punctuation"),
        named("code.shell-prompt", "Shell prompt"),
        named("shape.sections", "shape.sections"),
      ],
      teamFileWarnings: 0,
    });
    expect(readFileSync(inRepo(STATS), "utf8")).toBe(text);
  });

  it("says null for an index that has not run", T, async () => {
    plant(STATS, JSON.stringify({ ...stored, lastIndex: null, checks: {} }));
    expect(parsed((await json(["stats"])).stdout)).toMatchObject({
      lastIndex: null,
      checks: [],
      teamGroups: stored.teamGroups,
    });
  });

  it.each([
    [
      "{",
      "stats-damaged",
      "Can't read the stats for this repo. They restart from zero the next time you use Tulis here.",
    ],
    [
      '{"version":2}',
      "stats-from-newer-version",
      "Saved by a newer Tulis. Upgrade to see them.",
    ],
  ])("fails on %s, leaving the notes out", T, async (text, code, message) => {
    plant(STATS, text);
    plant(".tulis/config.yaml", "version: 1\nnot-a-setting: true\n");
    expectFailure(await json(["stats"]), "stats", code, message);
    expect(readFileSync(inRepo(STATS), "utf8")).toBe(text);
  });
});

const FRONTMATTER_PAGE = (type: string): string =>
  `---\ncontent_type: ${type}\n---\n\n# A page\n\nRun the tool.\n`;

async function newRepo(
  files: Readonly<Record<string, string>>,
): Promise<TestRepo> {
  const made = await createTestRepo();
  others.push(made);
  await made.commit({ message: "docs", files });
  return made;
}

describe("tulis init --format json", () => {
  it("gives what it saved, then that it is already there", T, async () => {
    const made = await newRepo({
      "docs/a.md": FRONTMATTER_PAGE("task"),
      "docs/b.md": FRONTMATTER_PAGE("task"),
      "docs/c.md": FRONTMATTER_PAGE("concept"),
      "blog/post.md": "# Post\n\nNews.\n",
    });
    const commit = (await made.git(["rev-parse", "HEAD"])).trim();
    const result = await json(["init"], made.dir);
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(parsed(result.stdout)).toEqual({
      ...head("init"),
      status: "written",
      configFile: ".tulis/config.yaml",
      setup: {
        prodBranch: "main",
        prodRef: "refs/heads/main",
        prodCommit: commit,
        docsFolder: "docs",
        docs: 3,
        leftOut: 1,
        leftOutMostly: { folder: "blog", all: true },
        docTypes: {
          from: "frontmatter",
          key: "content_type",
          types: [
            { type: "task", docs: 2 },
            { type: "concept", docs: 1 },
          ],
        },
      },
    });
    expect(existsSync(join(made.dir, ".tulis", "config.yaml"))).toBe(true);

    const again = await json(["init"], made.dir);
    expect(again).toMatchObject({ code: 0, stderr: "" });
    expect(parsed(again.stdout)).toEqual({
      ...head("init"),
      status: "already-present",
      configFile: ".tulis/config.yaml",
      setup: null,
    });
  });

  it("gives null for what there is none of", T, async () => {
    const made = await newRepo({ "a.md": "A." });
    expect(parsed((await json(["init"], made.dir)).stdout)).toMatchObject({
      setup: {
        docsFolder: null,
        leftOut: 0,
        leftOutMostly: null,
        docTypes: { from: "none", key: null, types: [] },
      },
    });
  });

  it("lists every doc type, not only the first three", T, async () => {
    const files: Record<string, string> = {};
    for (const type of ["one", "two", "three", "four", "five"]) {
      files[`docs/${type}.md`] = FRONTMATTER_PAGE(type);
    }
    const made = await newRepo(files);
    const { stdout } = await json(["init"], made.dir);
    expect(stdout.match(/"type": /g)).toHaveLength(5);
  });

  it("says when only most left-out pages are in one folder", T, async () => {
    const files: Record<string, string> = {};
    for (let page = 0; page < 12; page += 1) {
      files[`docs/${String(page)}.md`] = "A.";
    }
    for (const path of ["blog/a.md", "blog/b.md", "news/c.md"]) {
      files[path] = "B.";
    }
    const made = await newRepo(files);
    expect(parsed((await json(["init"], made.dir)).stdout)).toMatchObject({
      setup: {
        docs: 12,
        leftOut: 3,
        leftOutMostly: { folder: "blog", all: false },
      },
    });
  });

  it("fails when the file can't be written", T, async () => {
    const made = await newRepo({ "a.md": "A." });
    writeFileSync(join(made.dir, ".tulis"), "in the way");
    expectFailure(
      await json(["init"], made.dir),
      "init",
      "not-saved",
      "Not saved: can't write .tulis/config.yaml (A folder in the way is not a real folder, so nothing was written).",
    );
  });
});

describe("tulis clean --format json", () => {
  it.each([
    [[], { cache: true, stats: false }, true, false],
    [["--all"], { cache: true, stats: true }, false, true],
  ])("with %j says what went", T, async (args, removed, statsKept, all) => {
    plant(".git/tulis/cache/key.json", "{}");
    plant(STATS, "not parsed");
    const result = await json(["clean", ...args]);
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(parsed(result.stdout)).toEqual({
      ...head("clean"),
      removed,
      statsKept,
      all,
    });
    expect(existsSync(inRepo(".git", "tulis", "cache"))).toBe(false);
    expect(existsSync(inRepo(STATS))).toBe(statsKept);
  });

  it("says when there was nothing", T, async () => {
    expect(parsed((await json(["clean"])).stdout)).toEqual({
      ...head("clean"),
      removed: { cache: false, stats: false },
      statsKept: false,
      all: false,
    });
  });
});

const CHECK = "term.sign-in";
const BAD_DECISIONS =
  "version: 1\ndismissals:\n  - check: Not A Check\n    count: 1\n";

/** The lines a text run prints on stderr before the last one. */
async function textNotes(args: readonly string[]): Promise<string[]> {
  const run = capture(repo.dir, { env: env() });
  await runCli([...args], run.io);
  return run.stderr().trimEnd().split("\n").slice(0, -1);
}

describe("tulis dismiss --format json", () => {
  function decisions(count: number): string {
    return `version: 1\ndismissals:\n  - check: ${CHECK}\n    count: ${String(count)}\n    last: "2026-01-01"\n`;
  }

  it.each([
    [undefined, 1, false],
    [3, 4, false],
    [4, 5, true],
  ])("saves after %s and gives the total", T, async (before, total, hidden) => {
    if (before !== undefined) {
      plant(`${DECISIONS}/ada.yaml`, decisions(before));
    }
    const result = await json(["dismiss", CHECK]);
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(parsed(result.stdout)).toEqual({
      ...head("dismiss"),
      status: "saved",
      checkId: CHECK,
      name: "Wording: Sign in",
      dismissals: total,
      hidesAt: 5,
      hidden,
      file: ".tulis/decisions/ada.yaml",
    });
    expect(readFileSync(inRepo(DECISIONS, "ada.yaml"), "utf8")).toContain(
      `count: ${String(total)}`,
    );
    // Recorded in the stats, as a text run is.
    expect(readFileSync(inRepo(STATS), "utf8")).toContain('"dismissed": 1');
  });

  it("puts the notes in warnings when it saves", T, async () => {
    plant(".tulis/config.yaml", "version: 1\nnot-a-setting: true\n");
    const result = await json(["dismiss", CHECK]);
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).toContain("not-a-setting");
  });

  it("fails on a name it does not know", T, async () => {
    plant(".tulis/config.yaml", "version: 1\nnot-a-setting: true\n");
    expectFailure(
      await json(["dismiss", "term.sign-on"]),
      "dismiss",
      "unknown-check",
      'No check named "term.sign-on". Copy the name from a flag in tulis check.',
    );
  });

  it("fails on a term the team chose, with the notes", T, async () => {
    writeFileSync(
      inRepo(VARIANTS),
      `${variants}    preferred: "log in"\n  - id: no-such-group\n    preferred: "x"\n`,
    );
    const result = await json(["dismiss", CHECK]);
    const notes = [
      'Note: .tulis/variants.yaml picks a term for "no-such-group", but no built-in group with that name is in use.',
    ];
    expectFailure(
      result,
      "dismiss",
      "team-choice",
      'Not dismissed: your team chose "log in" ("preferred" in .tulis/variants.yaml). To skip one place, put <!-- tulis-ignore term.sign-in --> above it, or {/* tulis-ignore term.sign-in */} in an .mdx page.',
      notes,
    );
  });

  it("fails without a git user name", T, async () => {
    await repo.git(["config", "--unset", "user.name"]);
    plant(".tulis/config.yaml", "version: 1\nnot-a-setting: true\n");
    try {
      const notes = await textNotes(["dismiss", CHECK]);
      expect(notes).not.toHaveLength(0);
      expectFailure(
        await json(["dismiss", CHECK]),
        "dismiss",
        "no-writer-name",
        `Not saved: your git user name isn't set. Run git config --global user.name "Your Name".`,
        notes,
      );
    } finally {
      await repo.git(["config", "user.name", "Ada"]);
    }
  });

  it("fails on a broken decisions file, and says why", T, async () => {
    plant(`${DECISIONS}/ada.yaml`, BAD_DECISIONS);
    const notes = await textNotes(["dismiss", CHECK]);
    expect(notes.join("\n")).toContain(".tulis/decisions/ada.yaml");
    expectFailure(
      await json(["dismiss", CHECK]),
      "dismiss",
      "not-saved",
      "Not saved: fix the problems above in .tulis/decisions/ada.yaml first.",
      notes,
    );
    expect(readFileSync(inRepo(DECISIONS, "ada.yaml"), "utf8")).toBe(
      BAD_DECISIONS,
    );
  });
});
