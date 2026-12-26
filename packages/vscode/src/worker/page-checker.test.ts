import {
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { Worker } from "node:worker_threads";
import {
  DEFAULT_CONFIG,
  localDay,
  readStats,
  type PageCheckSession,
  type SessionPageCheck,
} from "@tulis/pena";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createFolderIndexer } from "./folder-indexer.js";
import { createFolderTurns } from "./folder-turns.js";
import {
  parseReply,
  type CheckOutcome,
  type EngineReply,
  type PageFlag,
} from "./messages.js";
import {
  createPageChecker,
  shownNotes,
  type PageChecker,
} from "./page-checker.js";

type Step = "learn" | "open" | "count";

/** Holds a step back, records what happened, and can change an answer. */
const control = vi.hoisted(
  (): {
    holds: Map<string, { folder?: string; until: Promise<void> }>;
    events: string[];
    sessions: PageCheckSession[];
    openError: Error | undefined;
    alter: ((result: SessionPageCheck) => SessionPageCheck) | undefined;
  } => ({
    holds: new Map(),
    events: [],
    sessions: [],
    openError: undefined,
    alter: undefined,
  }),
);

vi.mock("@tulis/pena", async (importOriginal) => {
  const pena = await importOriginal<typeof import("@tulis/pena")>();
  const pass = async (step: Step, folder?: string): Promise<void> => {
    const hold = control.holds.get(step);
    if (hold !== undefined && (hold.folder ?? folder) === folder) {
      await hold.until;
    }
  };
  return {
    ...pena,
    buildIndex: async (
      options: Parameters<typeof pena.buildIndex>[0],
    ): ReturnType<typeof pena.buildIndex> => {
      await pass("learn", options.runner.repoDir);
      const built = await pena.buildIndex(options);
      control.events.push(`learned ${options.runner.repoDir}`);
      return built;
    },
    openPageCheckSession: async (
      ...args: Parameters<typeof pena.openPageCheckSession>
    ): ReturnType<typeof pena.openPageCheckSession> => {
      control.events.push(`open ${args[0].root}`);
      await pass("open", args[0].root);
      if (control.openError !== undefined) {
        throw control.openError;
      }
      const session = await pena.openPageCheckSession(...args);
      control.sessions.push(session);
      return session;
    },
    checkSessionPage: async (
      ...args: Parameters<typeof pena.checkSessionPage>
    ): ReturnType<typeof pena.checkSessionPage> => {
      const result = await pena.checkSessionPage(...args);
      return control.alter === undefined ? result : control.alter(result);
    },
    recordStats: async (
      options: Parameters<typeof pena.recordStats>[0],
    ): ReturnType<typeof pena.recordStats> => {
      await pass("count");
      return pena.recordStats(options);
    },
  };
});

// Each check reads a repo through git, and the first one learns it.
const SLOW = { timeout: 30_000 };

const TEAM_WORDS = `version: 1
groups:
  - id: log-in
    kind: verb-noun
    noun: login
    verb: log in
  - id: team-widget
    kind: synonym
    variants: [widget, gizmo]
    preferred: widget
`;

const PAGE = "docs/guides/page.md";

/** A strong flag on line 7, and a hint and a rewrite that start together on line 3. */
const DRIFT = [
  "# New page",
  "",
  "login to the SAP portal to begin",
  "",
  "## Next",
  "",
  "Open the gizmo now.",
  "",
].join("\n");

const CLEAN = "# New page\n\nOpen the widget now.\n";

function guide(number: number): string {
  return [
    "# Set up the agent",
    "",
    "To begin, log in to the SAP portal.",
    "",
    `Then open the widget in part ${"x".repeat(number)}.`,
    "",
  ].join("\n");
}

const repos: TestRepo[] = [];

/** A repo whose main branch has eight guides, checked out on "work". */
async function houseRepo(
  extra: Readonly<Record<string, string>> = {},
  branch = "main",
): Promise<TestRepo> {
  const repo = await createTestRepo({ branch });
  const files: Record<string, string> = {
    ".tulis/variants.yaml": TEAM_WORDS,
    ...extra,
  };
  for (let number = 1; number <= 8; number += 1) {
    files[`docs/guides/guide-${String(number)}.md`] = guide(number);
  }
  await repo.commit({ message: "docs", files });
  await repo.createBranch("work");
  await repo.checkout("work");
  repo.writeFile(PAGE, "# Saved\n");
  return repo;
}

async function ownRepo(
  extra: Readonly<Record<string, string>> = {},
  branch = "main",
): Promise<TestRepo> {
  const repo = await houseRepo(extra, branch);
  repos.push(repo);
  return repo;
}

/** A checker that remembers its folders, so their counting can be waited for. */
interface Tracked extends PageChecker {
  readonly drain: () => Promise<void>;
}

const checkers: Tracked[] = [];

function track(checker: PageChecker): Tracked {
  const folders = new Set<string>();
  const tracked: Tracked = {
    check(request) {
      folders.add(request.folder);
      return checker.check(request);
    },
    // A check waits for the counting before it, and a missing page adds none.
    async drain() {
      for (const folder of folders) {
        await checker.check({
          folder,
          file: join(folder, "not-there.md"),
          text: "",
          count: true,
          whole: false,
        });
      }
    },
  };
  checkers.push(tracked);
  return tracked;
}

function newChecker(): Tracked {
  const learned = { settled: () => Promise.resolve() };
  return track(
    createPageChecker({ gitPath: undefined }, createFolderTurns(learned)),
  );
}

function check(
  repo: TestRepo,
  text: string,
  path = PAGE,
  checker: PageChecker = newChecker(),
): Promise<CheckOutcome> {
  return checker.check({
    folder: repo.dir,
    file: join(repo.dir, path),
    text,
    count: true,
    whole: false,
  });
}

function gate(): { until: Promise<void>; release: () => void } {
  let release = (): void => undefined;
  const until = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { until, release };
}

const releases: (() => void)[] = [];

function hold(step: Step, folder?: string): () => void {
  const { until, release } = gate();
  control.holds.set(step, folder === undefined ? { until } : { folder, until });
  releases.push(release);
  return release;
}

function opened(repo: TestRepo): number {
  return control.events.filter((event) => event === `open ${repo.dir}`).length;
}

let shared: TestRepo;
let other: TestRepo;

beforeAll(async () => {
  shared = await houseRepo();
  other = await houseRepo();
}, 60_000);

afterEach(async () => {
  for (const release of releases.splice(0)) release();
  control.holds.clear();
  control.openError = undefined;
  control.alter = undefined;
  for (const checker of checkers.splice(0)) await checker.drain();
  control.events.length = 0;
  control.sessions.length = 0;
  for (const repo of repos.splice(0)) repo.cleanup();
});

afterAll(() => {
  shared.cleanup();
  other.cleanup();
});

/** The words each flag covers, read the way the editor counts. */
function covered(text: string, flags: readonly PageFlag[]): string[] {
  const lines = text.split(/\r?\n/);
  return flags.map(({ level, start, end }) => {
    expect(end.line).toBe(start.line);
    const line = lines[start.line] ?? "";
    return `${level}: ${line.slice(start.character, end.character)}`;
  });
}

function flagsOf(outcome: CheckOutcome): readonly PageFlag[] {
  if (outcome.kind !== "checked") {
    throw new Error(`not checked: ${JSON.stringify(outcome)}`);
  }
  return outcome.flags;
}

const DRIFT_FLAGS = [
  "hint: login",
  "hint: login to the SAP portal to begin",
  "strong: gizmo",
];

describe("the notes about how a page was checked", SLOW, () => {
  const alter = (changed: object): void => {
    control.alter = (result) =>
      result.kind === "checked" ? { ...result, ...changed } : result;
  };
  const notesOf = (outcome: CheckOutcome): unknown =>
    outcome.kind === "checked" ? outcome.notes : outcome;

  it("say why the whole page was checked, then the prod copy", async () => {
    alter({
      changedLines: { kind: "whole-file", reason: "base-too-large" },
      prodCopyProblem: "too-large",
    });
    const text = "# New page\n\n<!-- tulis-ignore-end -->\n";
    expect(notesOf(await check(shared, text))).toEqual([
      "Whole page checked: the version on main is over the size limit.",
      `Note: ${PAGE} on main still counts toward your house style, because that version is over the size limit.`,
      "Line 3: tulis-ignore-end has no start, no effect.",
    ]);
  });

  it("say nothing of a new page", async () => {
    alter({ changedLines: { kind: "new-file" } });
    expect(notesOf(await check(shared, CLEAN))).toEqual([]);
  });
});

describe("200 ignore comment problems", SLOW, () => {
  it("end with how many were not shown", async () => {
    const text = `# New page\n${"\n<!-- tulis-ignore-end -->\n".repeat(200)}`;
    const outcome = await check(shared, text);
    const notes = outcome.kind === "checked" ? outcome.notes : [];
    expect(notes).toHaveLength(20);
    expect(notes[19]).toBe("+ 181 more warnings");
  });
});

describe("shownNotes", () => {
  it("counts those never worded, also in a short list", () => {
    expect(shownNotes(["a"], 1)).toEqual(["a", "+ 1 more warning"]);
  });

  it("makes a hostile note one safe short line", () => {
    const hostile = [0x202e, 0x2066, 0x2028, 0x2029, 0x0a, 0x0d]
      .map((code) => String.fromCodePoint(code))
      .join("");
    const [note] = shownNotes([hostile + "x".repeat(10_000)]);
    expect(note).toBe(`??????${"x".repeat(991)}...`);
    const reply = {
      kind: "check-reply",
      id: 1,
      outcome: { kind: "checked", lines: "all", flags: [], notes: [note] },
    };
    expect(parseReply(reply)).toStrictEqual(reply);
  });

  it("cuts the list only when there are more than 20", () => {
    const notes = Array.from({ length: 21 }, (_, i) => String(i));
    expect(shownNotes(notes.slice(0, 20))).toEqual(notes.slice(0, 20));
    expect(shownNotes(notes)).toEqual([
      ...notes.slice(0, 19),
      "+ 2 more warnings",
    ]);
  });
});

describe("the flags of a page", SLOW, () => {
  it.each([
    ["LF", DRIFT],
    ["CRLF", DRIFT.replaceAll("\n", "\r\n")],
  ])("are at the right places in %s text", async (_name, text) => {
    const outcome = await check(shared, text);
    expect(outcome).toMatchObject({ kind: "checked", lines: "all" });
    expect(covered(text, flagsOf(outcome))).toEqual(DRIFT_FLAGS);
    expect(flagsOf(outcome)[2]).toEqual({
      term: "team-widget",
      level: "strong",
      start: { line: 6, character: 9 },
      end: { line: 6, character: 14 },
      details: {
        name: "Wording: Team widget",
        youWrote: '"gizmo"',
        target: {
          kind: "house-style",
          text: '"widget", chosen by your team',
        },
        usedIn: undefined,
      },
      fix: {
        kind: "edits",
        title: 'Tulis: change to "widget"',
        edits: [
          {
            start: { line: 6, character: 9 },
            end: { line: 6, character: 14 },
            before: "gizmo",
            after: "widget",
          },
        ],
        order: 2,
        check: "term.team-widget",
      },
      evidence: {
        subject: {
          kind: "value",
          dimension: "term.team-widget",
          value: "widget",
          docType: "docs",
        },
        counts: [
          { text: '"widget"', docs: 8 },
          { text: '"gizmo"', docs: 0 },
        ],
      },
      dismiss: undefined,
    });
    // The extension's own check accepts the answer.
    expect(parseReply({ kind: "check-reply", id: 1, outcome })).toBeDefined();
  });

  it("has none for a page that follows the house style", async () => {
    expect(await check(shared, CLEAN)).toEqual({
      kind: "checked",
      lines: "all",
      notes: [],
      flags: [],
    });
  });

  it("are in page order, and an empty range is left out", async () => {
    control.alter = (result) => {
      if (result.kind !== "checked") return result;
      const [flag] = result.page.outcome.flags;
      const [rewrite] = result.page.rewrites;
      if (flag === undefined || rewrite === undefined) return result;
      const at = (start: number, end: number): typeof rewrite => ({
        ...rewrite,
        range: { start, end },
      });
      return {
        ...result,
        page: {
          ...result.page,
          outcome: {
            ...result.page.outcome,
            flags: [
              {
                ...flag,
                observation: {
                  ...flag.observation,
                  range: { start: 4, end: 5 },
                },
              },
              {
                ...flag,
                observation: {
                  ...flag.observation,
                  range: { start: 1, end: 1 },
                },
              },
            ],
          },
          rewrites: [at(0, 2), at(3, 3), at(4, 8)],
        },
      };
    };
    const flags = flagsOf(await check(shared, DRIFT));
    expect(flags.map((f) => [f.start.character, f.end.character])).toEqual([
      [0, 2],
      [4, 5],
      [4, 8],
    ]);
  });

  it("are of the text sent, not of the file on disk", async () => {
    const repo = await ownRepo();
    repo.writeFile(PAGE, DRIFT);
    expect(await check(repo, CLEAN)).toMatchObject({ flags: [] });
    repo.writeFile(PAGE, CLEAN);
    expect(covered(DRIFT, flagsOf(await check(repo, DRIFT)))).toEqual(
      DRIFT_FLAGS,
    );
  });
});

describe("the lines that are looked at", SLOW, () => {
  const OLD = "# New page\n\nOpen the gizmo now.\n";
  const NEW = `${OLD}\nClose the gizmo later.\n`;

  async function onBothBranches(): Promise<TestRepo> {
    const repo = await ownRepo();
    await repo.checkout("main");
    await repo.commit({ message: "page", files: { [PAGE]: OLD } });
    await repo.checkout("work");
    await repo.git(["merge", "-q", "--ff-only", "main"]);
    return repo;
  }

  it("are only the changed ones", async () => {
    const repo = await onBothBranches();
    const outcome = await check(repo, NEW);
    expect(outcome).toMatchObject({ kind: "checked", lines: "changed" });
    expect(flagsOf(outcome).map((flag) => flag.start.line)).toEqual([4]);
  });

  it("are all of a new page", async () => {
    const outcome = await check(shared, OLD);
    expect(outcome).toMatchObject({ kind: "checked", lines: "all" });
    expect(flagsOf(outcome)).toHaveLength(1);
  });

  it("are all when there is no common commit", async () => {
    const repo = await onBothBranches();
    const tree = (await repo.git(["rev-parse", "HEAD^{tree}"])).trim();
    const orphan = (
      await repo.git(["commit-tree", tree, "-m", "unrelated"])
    ).trim();
    await repo.git(["checkout", "-q", "--detach", orphan]);
    const outcome = await check(repo, NEW);
    expect(outcome).toMatchObject({ kind: "checked", lines: "all" });
    expect(flagsOf(outcome).map((flag) => flag.start.line)).toEqual([2, 4]);
  });
});

describe("a page that is not checked", SLOW, () => {
  const tooLarge = "x".repeat(DEFAULT_CONFIG.maxFileSize + 1);
  const german = "---\nlang: de\n---\n\n# Titel\n";
  const deep = `# A\n\n${"> ".repeat(500)}x\n`;

  beforeAll(() => {
    shared.writeFile("docs/notes.txt", "x");
    shared.writeFile("docs/bad.mdx", "x");
    shared.writeFile("node_modules/pkg/readme.md", "x");
  });

  it.each([
    ["docs/notes.txt", "x", { kind: "not-markdown" }],
    [
      "node_modules/pkg/readme.md",
      "x",
      { kind: "not-in-docs-set", settings: undefined },
    ],
    [
      PAGE,
      tooLarge,
      {
        kind: "too-large",
        size: tooLarge.length,
        limit: DEFAULT_CONFIG.maxFileSize,
      },
    ],
    [PAGE, german, { kind: "non-english" }],
    ["docs/bad.mdx", "# A\n\n<Open\n", { kind: "invalid-mdx", line: 4 }],
    [PAGE, deep, { kind: "too-deep" }],
    ["docs/gone.md", "x", { kind: "missing" }],
    ["docs/guides", "x", { kind: "missing" }],
    ["../outside.md", "x", { kind: "outside-repo" }],
  ])("says why for %s (%#)", async (path, text, reason) => {
    writeFileSync(join(dirname(shared.dir), "outside.md"), "x");
    const outcome = await check(shared, text, path);
    expect(outcome).toEqual({ kind: "not-checked", reason });
    expect(parseReply({ kind: "check-reply", id: 1, outcome })).toBeDefined();
  });

  it.each([
    ["preparation-error", "unreadable"],
    ["time-limit", "time-limit"],
  ] as const)("says why for a page skipped with %s", async (skip, kind) => {
    control.alter = () => ({
      kind: "not-checked",
      reason: {
        kind: "skipped",
        analysis: {
          kind: "skipped",
          syntax: "markdown",
          reason: skip,
          message: "words from the page",
          line: 1,
          column: 1,
        },
      },
    });
    expect(await check(shared, DRIFT)).toStrictEqual({
      kind: "not-checked",
      reason: { kind },
    });
  });

  it("is reached through a link", async () => {
    const repo = await ownRepo();
    symlinkSync(join(repo.dir, "docs"), join(repo.dir, "linked"), "junction");
    expect(await check(repo, "x", "linked/guides/page.md")).toEqual({
      kind: "not-checked",
      reason: { kind: "link" },
    });
  });

  // Windows does not allow a control character in a file name.
  it.skipIf(process.platform === "win32")("has a bad name", async () => {
    const repo = await ownRepo();
    const name = `docs/a${String.fromCharCode(1)}b.md`;
    repo.writeFile(name, "x");
    expect(await check(repo, "x", name)).toEqual({
      kind: "not-checked",
      reason: { kind: "bad-name" },
    });
  });
});

describe("a folder that can't be checked", SLOW, () => {
  const failed = (problem: string): object => ({
    kind: "failed",
    problem,
    errorName: undefined,
  });

  it("is in no repo", async () => {
    const repo = await ownRepo();
    const plain = join(dirname(repo.dir), "plain");
    mkdirSync(plain);
    expect(
      await newChecker().check({
        folder: plain,
        file: join(plain, "a.md"),
        text: "x",
        count: true,
        whole: false,
      }),
    ).toStrictEqual(failed("not-a-repo"));
  });

  it("has no main branch", async () => {
    const repo = await ownRepo({}, "trunk");
    expect(await check(repo, DRIFT)).toStrictEqual({
      ...failed("no-prod-branch"),
      branch: "main",
    });
  });

  it("has a broken team file", async () => {
    const repo = await ownRepo();
    repo.writeFile(".tulis/config.yaml", "version: [\n");
    expect(await check(repo, DRIFT)).toStrictEqual({
      ...failed("team-file"),
      file: ".tulis/config.yaml",
      path: join(repo.dir, ".tulis", "config.yaml"),
      line: 2,
    });
  });
});

describe("the order of the work", SLOW, () => {
  function learnerAndChecker(): {
    learn: (repo: TestRepo) => Promise<unknown>;
    checker: PageChecker;
  } {
    const indexer = createFolderIndexer({ gitPath: undefined });
    return {
      learn: (repo) => indexer.index(repo.dir),
      checker: track(
        createPageChecker({ gitPath: undefined }, createFolderTurns(indexer)),
      ),
    };
  }

  it("uses the new docs after the main branch moved", async () => {
    // With no word chosen by the team, the docs alone decide.
    const words = TEAM_WORDS.replace("    preferred: widget\n", "");
    const repo = await ownRepo({ ".tulis/variants.yaml": words });
    const checker = newChecker();
    const text = "# New page\n\nOpen the gizmo and the widget.\n";
    expect(
      covered(text, flagsOf(await check(repo, text, PAGE, checker))),
    ).toEqual(["hint: gizmo"]);
    await repo.checkout("main");
    const files: Record<string, string> = {};
    for (let number = 1; number <= 8; number += 1) {
      files[`docs/guides/guide-${String(number)}.md`] =
        "# Set up the agent\n\nThen open the gizmo.\n";
    }
    await repo.commit({ message: "new words", files });
    await repo.checkout("work");
    repo.writeFile(PAGE, "# Saved\n");
    expect(
      covered(text, flagsOf(await check(repo, text, PAGE, checker))),
    ).toEqual(["hint: widget"]);
  });

  it("waits for its folder to be learned, and builds once", async () => {
    const repo = await ownRepo();
    const { learn, checker } = learnerAndChecker();
    const release = hold("learn", repo.dir);
    const learned = learn(repo);
    const own = check(repo, DRIFT, PAGE, checker);
    // Another folder's whole check gives this one every chance to start.
    await check(other, DRIFT, PAGE, checker);
    expect(opened(repo)).toBe(0);
    release();
    await Promise.all([learned, own]);
    const events = control.events.filter((event) => event.endsWith(repo.dir));
    expect(events).toEqual([`learned ${repo.dir}`, `open ${repo.dir}`]);
    expect(control.sessions.at(-1)?.index.freshness).toBe("unchanged");
  });

  it("does not wait while another folder is learned", async () => {
    const repo = await ownRepo();
    const { learn, checker } = learnerAndChecker();
    const release = hold("learn", repo.dir);
    const learned = learn(repo);
    expect(flagsOf(await check(shared, DRIFT, PAGE, checker))).toHaveLength(3);
    expect(control.events).not.toContain(`learned ${repo.dir}`);
    release();
    await learned;
  });

  it("checks one folder one page at a time", async () => {
    const checker = newChecker();
    const release = hold("open", shared.dir);
    const first = check(shared, DRIFT, PAGE, checker);
    const second = check(shared, CLEAN, PAGE, checker);
    await check(other, CLEAN, PAGE, checker);
    expect(opened(shared)).toBe(1);
    release();
    expect(flagsOf(await first)).toHaveLength(3);
    expect(flagsOf(await second)).toHaveLength(0);
    expect(opened(shared)).toBe(2);
  });

  it("goes on after a check that failed", async () => {
    const checker = newChecker();
    control.openError = new RangeError("words from the page");
    const first = check(shared, DRIFT, PAGE, checker);
    expect(await first).toStrictEqual({
      kind: "failed",
      problem: "other",
      errorName: "RangeError",
    });
    control.openError = undefined;
    expect(flagsOf(await check(shared, DRIFT, PAGE, checker))).toHaveLength(3);
  });
});

describe("the local stats", SLOW, () => {
  const statsPath = (repo: TestRepo): string =>
    join(repo.dir, ".git", "tulis", "stats.json");

  function stats(repo: TestRepo): unknown {
    return JSON.parse(readFileSync(statsPath(repo), "utf8"));
  }

  it("count one checked page, with no text or path", async () => {
    const repo = await ownRepo();
    const checker = newChecker();
    await check(repo, DRIFT, PAGE, checker);
    await checker.check({
      folder: repo.dir,
      file: join(repo.dir, "gone.md"),
      text: "x",
      count: true,
      whole: false,
    });
    await check(repo, "---\nlang: de\n---\n", PAGE, checker);
    await checkers[0]?.drain();
    expect(stats(repo)).toMatchObject({
      checkRuns: 1,
      pagesChecked: 1,
      pagesWithoutFlags: 0,
    });
    const file = readFileSync(statsPath(repo), "utf8");
    for (const word of ["gizmo", "SAP", "portal", "page.md", "guides"]) {
      expect(file).not.toContain(word);
    }
  });

  it("name a shipped check and the day, and no team word group", async () => {
    // Without the team's own "log-in" group, the shipped one is used.
    const words = TEAM_WORDS.replace(/ {2}- id: log-in[^]*?(?= {2}- id)/, "");
    const repo = await ownRepo({ ".tulis/variants.yaml": words });
    const checker = newChecker();
    const before = localDay(new Date());
    await check(repo, DRIFT, PAGE, checker);
    await checkers[0]?.drain();
    // Two days only when midnight passes during the test.
    const days = [before, localDay(new Date())];
    const saved = await readStats({
      gitCommonDir: join(repo.dir, ".git"),
    });
    if (saved.kind !== "found") throw new Error(saved.kind);
    expect(days).toContain(saved.stats.lastDay);
    expect(saved.stats.checks.get("term.login.verb")).toMatchObject({
      hint: 1,
    });
    expect([...saved.stats.checks.keys()]).not.toContain("term.team-widget");
    expect(saved.stats.teamGroups).toMatchObject({ strong: 1 });
  });

  it("count nothing for a page that was not checked", async () => {
    const repo = await ownRepo();
    const checker = newChecker();
    await check(repo, "---\nlang: de\n---\n", PAGE, checker);
    await checkers[0]?.drain();
    expect(() => stats(repo)).toThrow("ENOENT");
  });

  it("leave out a check that asks not to be counted", async () => {
    const repo = await ownRepo();
    const checker = newChecker();
    const request = {
      folder: repo.dir,
      file: join(repo.dir, PAGE),
      text: DRIFT,
    };
    const counted = await checker.check({
      ...request,
      count: true,
      whole: false,
    });
    await checker.drain();
    const before = readFileSync(statsPath(repo));
    expect(stats(repo)).toMatchObject({ checkRuns: 1, pagesChecked: 1 });
    const quiet = await checker.check({
      ...request,
      count: false,
      whole: false,
    });
    expect(quiet).toEqual(counted);
    await checker.drain();
    expect(readFileSync(statsPath(repo)).equals(before)).toBe(true);
    await checker.check({ ...request, count: true, whole: false });
    await checker.drain();
    expect(stats(repo)).toMatchObject({ checkRuns: 2, pagesChecked: 2 });
  });

  it("do not delay the answer, and are part of the folder's turn", async () => {
    const checker = newChecker();
    const release = hold("count");
    expect(flagsOf(await check(shared, DRIFT, PAGE, checker))).toHaveLength(3);
    const next = check(shared, CLEAN, PAGE, checker);
    // Another folder's whole check gives the next one every chance to start.
    await check(other, CLEAN, PAGE, checker);
    expect(opened(shared)).toBe(1);
    release();
    await next;
    expect(opened(shared)).toBe(2);
  });

  it("change nothing when they can't be written", async () => {
    const repo = await ownRepo();
    mkdirSync(statsPath(repo), { recursive: true });
    const checker = newChecker();
    for (const round of [1, 2]) {
      const outcome = await check(repo, DRIFT, PAGE, checker);
      expect(flagsOf(outcome), String(round)).toHaveLength(3);
    }
    rmSync(statsPath(repo), { recursive: true });
  });
});

describe("in the worker thread", SLOW, () => {
  // The worker loads Pena's source, as the tests do, so no build is needed.
  const START = `
    const { registerHooks } = require("node:module");
    const { workerData } = require("node:worker_threads");
    registerHooks({
      resolve(specifier, context, next) {
        const mapped = specifier === "@tulis/pena" ? workerData.pena : specifier;
        return next(mapped, context);
      },
    });
    // Node runs no preload for code given as text, so the .ts hook is loaded here.
    import(workerData.hook).then(() => import(workerData.entry));
  `;

  let worker: Worker;

  beforeAll(() => {
    worker = new Worker(START, {
      eval: true,
      workerData: {
        gitPath: undefined,
        pena: new URL("../../../pena/src/index.ts", import.meta.url).href,
        hook: new URL(
          "../../../../tests/setup/ts-source-hook.js",
          import.meta.url,
        ).href,
        entry: new URL("./editor-worker.ts", import.meta.url).href,
      },
    });
  });

  afterAll(async () => {
    await worker.terminate();
  });

  function ask(request: object): Promise<EngineReply | undefined> {
    return new Promise((resolve, reject) => {
      worker.once("error", reject);
      worker.once("message", (value: unknown) => {
        worker.off("error", reject);
        resolve(parseReply(value));
      });
      worker.postMessage(request);
    });
  }

  async function pagesCounted(): Promise<number> {
    const saved = await readStats({ gitCommonDir: join(shared.dir, ".git") });
    return saved.kind === "found" ? saved.stats.pagesChecked : 0;
  }

  it("indexes a folder and then checks a page", async () => {
    const before = await pagesCounted();
    const folder = shared.dir;
    const file = join(folder, PAGE);
    const text = DRIFT.replaceAll("\n", "\r\n");
    const indexed = await ask({ kind: "index", id: 1, folder });
    expect(indexed).toMatchObject({
      kind: "index-reply",
      outcome: { kind: "indexed", docs: 8 },
    });
    const check2 = {
      kind: "check",
      id: 2,
      folder,
      file,
      text,
      count: true,
      whole: false,
    };
    const reply = await ask(check2);
    expect(reply).toMatchObject({ kind: "check-reply", id: 2 });
    if (reply?.kind !== "check-reply") {
      throw new Error("not the answer to a check");
    }
    expect(covered(text, flagsOf(reply.outcome))).toEqual(DRIFT_FLAGS);

    // The check above is counted after its answer, and the next one waits for
    // that. Without it, git could still hold the folder when it is deleted,
    // which Windows refuses.
    const gone = join(folder, "gone.md");
    const last = await ask({
      kind: "check",
      id: 3,
      folder,
      file: gone,
      text: "",
      count: true,
      whole: false,
    });
    expect(last).toMatchObject({
      kind: "check-reply",
      id: 3,
      outcome: { kind: "not-checked", reason: { kind: "missing" } },
    });
    expect(await pagesCounted()).toBe(before + 1);
  });
});
