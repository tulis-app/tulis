import {
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { readStats, type LocalStats } from "@tulis/pena";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CliPrompt } from "./cli-io.js";
import { localDay } from "./local-day.js";
import { runCli } from "./run-cli.js";
import {
  capture,
  COMMIT_DATE,
  FIX_PAGE,
  NOW,
  repoForFix,
  savePendingList,
} from "./test-support.js";

const T = { timeout: 30_000 };
const NOTES = "notes.txt";
const CLEAN = "docs/guides/clean.md";
const PATTERN = "docs/guides/pattern.md";

const NONE = { strong: 0, hint: 0, fixed: 0, dismissed: 0 };
const EMPTY: LocalStats = {
  firstDay: localDay(NOW),
  lastDay: localDay(NOW),
  daysUsed: 1,
  checkRuns: 0,
  pagesChecked: 0,
  pagesWithoutFlags: 0,
  fixPreviews: 0,
  fixesSaved: 0,
  pairsAccepted: 0,
  pairsRejected: 0,
  lastIndex: undefined,
  checks: new Map(),
  teamGroups: NONE,
};

const repos: TestRepo[] = [];
/** `repoForFix`: its "sign-in" group is the team's own. */
let repo: TestRepo;
let fixPageText: string;

beforeAll(async () => {
  repo = await repoForFix();
  repos.push(repo);
  await repo.git(["config", "user.name", "Ada Writer"]);
  repo.writeFile(NOTES, "login\n");
  repo.writeFile(
    CLEAN,
    "# Set up the agent\n\n## Next steps\n\nYou log in first.\n",
  );
  fixPageText = readFileSync(join(repo.dir, FIX_PAGE), "utf8");
  // Builds the cache, so no later run says it started one.
  await runCli(["index"], capture(repo.dir).io);
}, 60_000);

afterAll(() => {
  for (const made of repos.splice(0)) made.cleanup();
});

function statsPath(where: TestRepo): string {
  return join(where.dir, ".git", "tulis", "stats.json");
}

/** Back to the start: the page as committed, no stats and no dismissals. */
function reset(): void {
  rmSync(statsPath(repo), { recursive: true, force: true });
  rmSync(join(repo.dir, ".tulis", "decisions"), {
    recursive: true,
    force: true,
  });
  writeFileSync(join(repo.dir, FIX_PAGE), fixPageText);
}

/** The recorded stats, or undefined when nothing was recorded. */
async function statsOf(where: TestRepo): Promise<LocalStats | undefined> {
  const read = await readStats({
    gitCommonDir: realpathSync.native(join(where.dir, ".git")),
  });
  if (read.kind === "missing") return undefined;
  if (read.kind !== "found") throw new Error(`stats are ${read.kind}`);
  return read.stats;
}

interface Result {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function tulis(
  where: TestRepo,
  args: readonly string[],
  prompt?: CliPrompt,
): Promise<Result> {
  const run = capture(where.dir);
  const code = await runCli(
    [...args],
    prompt === undefined ? run.io : { ...run.io, prompt },
  );
  return { code, stdout: run.stdout(), stderr: run.stderr() };
}

describe("what tulis index records", () => {
  it("keeps the time and the number of docs it showed", T, async () => {
    reset();
    const { code, stdout } = await tulis(repo, ["index"]);
    expect(code).toBe(0);
    const stats = await statsOf(repo);
    expect(stats).toEqual({
      ...EMPTY,
      lastIndex: { elapsedMs: expect.any(Number) as number, docs: 8 },
    });
    expect(stdout).toContain("Indexed 8 docs");
    const shown = Number(/ in (\d+\.\d) s/.exec(stdout)?.[1]);
    const stored = (stats?.lastIndex?.elapsedMs ?? Number.NaN) / 1000;
    expect(Math.abs(stored - shown)).toBeLessThan(0.051);
  });
});

describe("what tulis check records", () => {
  const flagged: LocalStats = {
    ...EMPTY,
    checkRuns: 1,
    pagesChecked: 2,
    pagesWithoutFlags: 1,
    checks: new Map([["heading.case.h2plus", { ...NONE, hint: 1 }]]),
    teamGroups: { ...NONE, hint: 2 },
  };

  it.each(["text", "json", "github"])(
    "counts the checked pages and their flags with --format %s",
    T,
    async (format) => {
      reset();
      const args = ["check", FIX_PAGE, CLEAN, NOTES, "--format", format];
      expect((await tulis(repo, args)).code).toBe(0);
      expect(await statsOf(repo)).toEqual(flagged);
    },
  );

  it("records a run that fails on its flags", T, async () => {
    reset();
    const args = ["check", FIX_PAGE, CLEAN, "--fail-on", "hint"];
    expect((await tulis(repo, args)).code).toBe(1);
    expect(await statsOf(repo)).toEqual(flagged);
  });

  it("counts a run that checked no page", T, async () => {
    reset();
    expect((await tulis(repo, ["check", NOTES])).code).toBe(0);
    expect(await statsOf(repo)).toEqual({ ...EMPTY, checkRuns: 1 });
  });

  it("records nothing when the run stops with an error", T, async () => {
    reset();
    const args = ["check", FIX_PAGE, "docs/guides/gone.md"];
    expect((await tulis(repo, args)).code).toBe(2);
    expect(await statsOf(repo)).toBeUndefined();
  });

  it("counts a sentence rewrite under its own name", T, async () => {
    const other = await createTestRepo();
    repos.push(other);
    const files: Record<string, string> = {};
    for (let i = 1; i <= 31; i++) {
      files[`docs/guides/guide-${String(i)}.md`] =
        `# Set up the agent\n\n## Next steps\n\nTo begin, open the SAP portal.\n\nThen read part ${"x".repeat(i)} of the guide.\n`;
    }
    await other.commit({ message: "prod", files, date: COMMIT_DATE });
    other.writeFile(PATTERN, "# New page\n\nOpen the SAP portal to begin.\n");

    expect((await tulis(other, ["check", PATTERN])).code).toBe(0);
    const stats = await statsOf(other);
    expect(stats?.checks.get("template.rewrite")).toEqual({
      ...NONE,
      strong: 1,
    });
    expect(stats?.teamGroups).toEqual(NONE);
  });
});

describe("what tulis fix records", () => {
  it("counts a preview", T, async () => {
    reset();
    expect((await tulis(repo, ["fix", FIX_PAGE])).code).toBe(0);
    expect(await statsOf(repo)).toEqual({ ...EMPTY, fixPreviews: 1 });
  });

  it("counts a saved fix and what it fixed", T, async () => {
    reset();
    expect((await tulis(repo, ["fix", FIX_PAGE, "--write"])).code).toBe(0);
    expect(await statsOf(repo)).toEqual({
      ...EMPTY,
      fixesSaved: 1,
      teamGroups: { ...NONE, fixed: 2 },
    });
  });

  it.each([[[]], [["--write"]]])(
    "records nothing when there is nothing to fix (%s)",
    T,
    async (flags) => {
      reset();
      expect((await tulis(repo, ["fix", CLEAN, ...flags])).code).toBe(0);
      expect((await tulis(repo, ["fix", NOTES, ...flags])).code).toBe(0);
      expect(await statsOf(repo)).toBeUndefined();
    },
  );

  it("records nothing when the fixes can't be saved", T, async () => {
    reset();
    // A byte that is not UTF-8: the page is checked, but never rewritten.
    writeFileSync(
      join(repo.dir, FIX_PAGE),
      Buffer.concat([Buffer.from(fixPageText), Buffer.from([0xff, 0x0a])]),
    );
    expect((await tulis(repo, ["fix", FIX_PAGE, "--write"])).code).toBe(2);
    expect(await statsOf(repo)).toBeUndefined();
  });
});

describe("a page that changes while tulis fix runs", () => {
  it("records nothing", T, async () => {
    reset();
    const config = join(repo.dir, ".tulis", "config.yaml");
    writeFileSync(config, "version: 1\nnot-a-setting: true\n");
    try {
      const run = capture(repo.dir);
      // The note about the setting is printed after the page was read.
      const stderr = {
        isTTY: false,
        write(text: string): void {
          run.io.stderr.write(text);
          writeFileSync(join(repo.dir, FIX_PAGE), "Changed.\n");
        },
      };
      const args = ["fix", FIX_PAGE, "--write"];
      expect(await runCli(args, { ...run.io, stderr })).toBe(2);
      expect(run.stderr()).toContain("changed");
      expect(await statsOf(repo)).toBeUndefined();
    } finally {
      rmSync(config);
    }
  });
});

describe("what tulis dismiss records", () => {
  it.each([
    ["a shipped check", "heading.case.h2plus", "checks"],
    ["a team-made group", "term.sign-in", "teamGroups"],
  ])("counts a dismissal of %s", T, async (_name, check, where) => {
    reset();
    expect((await tulis(repo, ["dismiss", check])).code).toBe(0);
    const dismissed = { ...NONE, dismissed: 1 };
    expect(await statsOf(repo)).toEqual(
      where === "checks"
        ? { ...EMPTY, checks: new Map([[check, dismissed]]) }
        : { ...EMPTY, teamGroups: dismissed },
    );
  });

  it("records nothing for a name it does not know", T, async () => {
    reset();
    expect((await tulis(repo, ["dismiss", "term.nope"])).code).toBe(2);
    expect(await statsOf(repo)).toBeUndefined();
  });
});

describe("a dismissal that is not saved", () => {
  const DISMISS = ["dismiss", "term.sign-in"];

  it("records nothing without a writer name", T, async () => {
    reset();
    await repo.git(["config", "user.name", ""]);
    try {
      expect((await tulis(repo, DISMISS)).code).toBe(2);
      expect(await statsOf(repo)).toBeUndefined();
    } finally {
      await repo.git(["config", "user.name", "Ada Writer"]);
    }
  });

  it("records nothing for a term the team chose", T, async () => {
    reset();
    const variants = join(repo.dir, ".tulis", "variants.yaml");
    const before = readFileSync(variants, "utf8");
    writeFileSync(variants, `${before}    preferred: "log in"\n`);
    try {
      expect((await tulis(repo, DISMISS)).code).toBe(2);
      expect(await statsOf(repo)).toBeUndefined();
    } finally {
      writeFileSync(variants, before);
    }
  });

  it("records nothing when the writer's file is newer", T, async () => {
    reset();
    expect((await tulis(repo, DISMISS)).code).toBe(0);
    const decisions = join(repo.dir, ".tulis", "decisions");
    const [file] = readdirSync(decisions);
    if (file === undefined) throw new Error("no decisions file");
    writeFileSync(join(decisions, file), "version: 99\n");
    rmSync(statsPath(repo));
    expect((await tulis(repo, DISMISS)).code).toBe(2);
    expect(await statsOf(repo)).toBeUndefined();
  });
});

describe("stats that can't be written", () => {
  /** The clock time a run took differs from run to run. */
  function steady(result: Result): Result {
    return {
      ...result,
      stdout: result.stdout.replace(/\d+\.\d s/g, "N s"),
    };
  }

  const problems: readonly [string, () => void, () => void][] = [
    [
      "a folder where the file goes",
      () => {
        mkdirSync(statsPath(repo), { recursive: true });
      },
      () => {
        expect(() => readFileSync(statsPath(repo))).toThrow();
      },
    ],
    [
      "a file from a newer Tulis",
      () => {
        writeFileSync(statsPath(repo), '{"version":2}');
      },
      () => {
        expect(readFileSync(statsPath(repo), "utf8")).toBe('{"version":2}');
      },
    ],
  ];

  describe.each(problems)("%s", (_name, plant, untouched) => {
    it.each([
      ["check", ["check", FIX_PAGE]],
      ["fix --write", ["fix", FIX_PAGE, "--write"]],
      ["dismiss", ["dismiss", "term.sign-in"]],
    ])("changes nothing about tulis %s", T, async (_command, args) => {
      reset();
      const normal = await tulis(repo, args);
      reset();
      plant();
      const troubled = await tulis(repo, args);
      expect(steady(troubled)).toEqual(steady(normal));
      expect(troubled.code).toBe(0);
      untouched();
    });
  });
});

/** Answers in order, then says the input ended. `before` runs at each question. */
function answering(
  answers: readonly string[],
  before: () => void = () => undefined,
): CliPrompt {
  let next = 0;
  return {
    interactive: true,
    ask() {
      before();
      const answer = answers[next];
      next += 1;
      return Promise.resolve(answer);
    },
    close() {
      // Nothing to close.
    },
  };
}

function pair(id: string, first: string, second: string): object {
  return {
    id,
    words: [first, second],
    templates: { templatePairs: 3, docs: 4, examples: [] },
    history: null,
  };
}

const PAIRS = [
  pair("click-select", "click", "select"),
  pair("tap-touch", "tap", "touch"),
  pair("open-view", "open", "view"),
];

/** A repo with three suggested pairs saved and no team files. */
async function pairRepo(): Promise<TestRepo> {
  const made = await createTestRepo();
  repos.push(made);
  await made.commit({
    message: "docs",
    files: { "docs/a.md": "# A\n\nHello there.\n" },
    date: COMMIT_DATE,
  });
  savePendingList(made, JSON.stringify({ groups: PAIRS, overLimit: 0 }));
  return made;
}

function writeVariants(where: TestRepo, text: string): void {
  mkdirSync(join(where.dir, ".tulis"), { recursive: true });
  writeFileSync(join(where.dir, ".tulis", "variants.yaml"), text);
}

describe("what tulis variants records", () => {
  it("counts an accepted and a rejected pair", T, async () => {
    const made = await pairRepo();
    const accept = ["variants", "accept", "click-select"];
    expect((await tulis(made, accept)).code).toBe(0);
    expect(await statsOf(made)).toEqual({ ...EMPTY, pairsAccepted: 1 });
    const reject = ["variants", "reject", "tap-touch"];
    expect((await tulis(made, reject)).code).toBe(0);
    expect(await statsOf(made)).toEqual({
      ...EMPTY,
      pairsAccepted: 1,
      pairsRejected: 1,
    });
  });

  it("records nothing for a list or a refused pair", T, async () => {
    const made = await pairRepo();
    expect((await tulis(made, ["variants"])).code).toBe(0);
    expect((await tulis(made, ["variants", "accept", "nope"])).code).toBe(2);
    // A file from a newer Tulis is never edited.
    writeVariants(made, "version: 99\n");
    for (const verb of ["accept", "reject"]) {
      const args = ["variants", verb, "click-select"];
      expect((await tulis(made, args)).code).toBe(2);
    }
    expect(await statsOf(made)).toBeUndefined();
  });

  it("records nothing when the ID is already taken", T, async () => {
    const made = await pairRepo();
    writeVariants(
      made,
      'version: 1\ngroups:\n  - id: click-select\n    kind: synonym\n    variants: ["press", "push"]\n',
    );
    const args = ["variants", "accept", "click-select"];
    expect((await tulis(made, args)).code).toBe(2);
    expect(await statsOf(made)).toBeUndefined();
  });

  it("keeps each review answer when the input then ends", T, async () => {
    const made = await pairRepo();
    const prompt = answering(["y", "n"]);
    expect((await tulis(made, ["variants", "review"], prompt)).code).toBe(0);
    expect(await statsOf(made)).toEqual({
      ...EMPTY,
      pairsAccepted: 1,
      pairsRejected: 1,
    });
  });

  it.each([
    [
      "y",
      'version: 1\ngroups:\n  - id: click-select\n    kind: synonym\n    variants: ["press", "push"]\n',
    ],
    ["n", 'version: 1\nrejected:\n  - variants: ["click", "select"]\n'],
  ])(
    "records nothing for a review answer %s that is already in the file",
    T,
    async (answer, file) => {
      const made = await pairRepo();
      // The file changes while Tulis is waiting for the answer.
      const prompt = answering([answer], () => {
        writeVariants(made, file);
      });
      const result = await tulis(made, ["variants", "review"], prompt);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain("already");
      expect(await statsOf(made)).toBeUndefined();
    },
  );

  it("records nothing for a review answer of later", T, async () => {
    const made = await pairRepo();
    const prompt = answering(["", "", ""]);
    expect((await tulis(made, ["variants", "review"], prompt)).code).toBe(0);
    expect(await statsOf(made)).toBeUndefined();
  });

  it.each(["y", "n"])(
    "records nothing when a review answer %s is refused",
    T,
    async (answer) => {
      const made = await pairRepo();
      const prompt = answering([answer], () => {
        writeVariants(made, "version: 99\n");
      });
      const result = await tulis(made, ["variants", "review"], prompt);
      expect(result.code).toBe(2);
      expect(await statsOf(made)).toBeUndefined();
    },
  );
});
