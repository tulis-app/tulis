import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createTestRepo, isGitAtLeast, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findCacheLocation } from "../cache/cache-location.js";
import { detectSetup } from "../setup/detect-setup.js";
import { resolveBaseCommit } from "./base-commit.js";
import { openBlobReader } from "./blob-reader.js";
import { detectCloneKind } from "./clone-kind.js";
import { readCommitDate } from "./commit-date.js";
import { diffTrees } from "./diff-tree.js";
import { findGit } from "./find-git.js";
import { createGitRunner, type GitRunner } from "./git-runner.js";
import { listHistoryCommits } from "./history-log.js";
import { readLastChangedDates } from "./last-changed.js";
import { listTree } from "./list-tree.js";
import { findMergeBase, resolveHead } from "./merge-base.js";
import { resolveProdRef } from "./prod-ref.js";
import { readFileAtCommit } from "./read-at-commit.js";
import { findRepoRoot } from "./repo-root.js";
import { listRevertCommits } from "./revert-log.js";
import { readGitUserName } from "./writer-name.js";

const TIMEOUT = 60_000;
// Not ASCII, so a change in how git quotes or encodes text would show.
const E_ACUTE = String.fromCodePoint(0xe9);
const ODD_NAME = `docs/caf${E_ACUTE}.md`;
// "e" and a separate accent mark, as macOS can store a name.
const SPLIT_E_ACUTE = `e${String.fromCodePoint(0x301)}`;
// Only git on macOS composes the accents of its arguments, so elsewhere the
// setting does nothing and the control fails.
const isNotMacOs = process.platform !== "darwin";

interface Fixture {
  readonly repo: TestRepo;
  readonly runner: GitRunner;
  readonly root: string;
  readonly second: string;
  readonly side: string;
  readonly tip: string;
  readonly orderFile: string;
}

let fixture: Fixture;

/** Points a submodule entry at a made-up commit, as a clone without it has. */
async function setSubmodule(
  repo: TestRepo,
  path: string,
  digit: string,
): Promise<void> {
  mkdirSync(join(repo.dir, path), { recursive: true });
  await repo.git([
    "update-index",
    "--add",
    "--cacheinfo",
    `160000,${digit.repeat(40)},${path}`,
  ]);
}

/**
 * A first commit, a commit with a rename and two submodule moves, a side
 * branch merged back, and a revert on top. `.gitmodules` asks git to leave one
 * submodule out of diffs.
 */
async function buildFixture(repo: TestRepo): Promise<Fixture> {
  await repo.git(["config", "user.name", `Ren${E_ACUTE}e`]);
  await setSubmodule(repo, "hidden", "1");
  await setSubmodule(repo, "plain", "1");
  const root = await repo.commit({
    message: "first",
    files: {
      "docs/a.md": "# A\n\nOne.\n",
      "docs/b.md": "# B\n\nThis page moves.\n",
      [ODD_NAME]: "# C\n\nOne.\n",
      ".gitmodules":
        '[submodule "hidden"]\n\tpath = hidden\n\turl = ./hidden\n\tignore = all\n' +
        '[submodule "plain"]\n\tpath = plain\n\turl = ./plain\n',
      ".mailmap": "Someone Else <test@tulis.invalid>\n",
    },
  });
  await setSubmodule(repo, "hidden", "2");
  await setSubmodule(repo, "plain", "2");
  const second = await repo.commit({
    message: "second",
    files: {
      "docs/a.md": "# A\n\nTwo.\n",
      "docs/moved.md": "# B\n\nThis page moves.\n",
      [ODD_NAME]: "# C\n\nTwo.\n",
    },
    remove: ["docs/b.md"],
  });
  await repo.createBranch("side");
  await repo.checkout("side");
  const side = await repo.commit({
    message: "side",
    files: { "docs/side.md": "# Side\n" },
  });
  await repo.checkout("main");
  await repo.commit({
    message: "main",
    files: { "docs/a.md": "# A\n\nThree.\n" },
  });
  await repo.git(["merge", "-q", "--no-ff", "--no-commit", "side"]);
  await repo.commit({ message: "merge side" });
  const tip = await repo.commit({
    message: `Revert "second ${E_ACUTE}"\n\nThis reverts commit ${second}.`,
    files: { [ODD_NAME]: "# C\n\nOne.\n" },
  });
  const orderFile = join(dirname(repo.dir), "order.txt");
  writeFileSync(orderFile, `plain\ndocs/moved.md\n${ODD_NAME}\n*.md\n`);
  const git = await findGit();
  const runner = createGitRunner(git, repo.dir);
  return { repo, runner, root, second, side, tip, orderFile };
}

/** What every git function of Pena answers about the fixture. */
async function answers(): Promise<Record<string, unknown>> {
  const { runner, root, second, side, tip } = fixture;
  const commits = [root, second, side, tip];
  const tree = await listTree(runner, tip);
  const reader = openBlobReader(runner);
  const blobs = [];
  try {
    for (const file of tree.files) {
      blobs.push(await reader.read(file.blobId));
    }
  } finally {
    await reader.close();
  }
  const dates = [];
  for (const commit of commits) {
    dates.push(await readCommitDate(runner, commit));
  }
  const isDoc = (path: string): boolean => path.endsWith(".md");
  return {
    root: await findRepoRoot(runner),
    cache: await findCacheLocation(runner),
    prod: await resolveProdRef(runner, "main"),
    head: await resolveHead(runner),
    base: await resolveBaseCommit(runner, "main"),
    mergeBase: await findMergeBase(runner, side, tip),
    cloneKind: await detectCloneKind(runner),
    writer: await readGitUserName(runner),
    setup: await detectSetup(runner),
    tree,
    blobs,
    file: await readFileAtCommit(runner, tip, ODD_NAME),
    changes: await diffTrees(runner, root, second),
    dates,
    lastChanged: await readLastChangedDates(
      runner,
      tip,
      new Set(["docs/a.md", "docs/moved.md", "docs/side.md", ODD_NAME]),
      { timeLimitMs: 30_000 },
    ),
    history: await listHistoryCommits(runner, {
      prodCommit: tip,
      isDoc,
      maxCommits: 100,
    }),
    reverts: await listRevertCommits(runner, {
      prodCommit: tip,
      maxCommits: 100,
    }),
  };
}

interface Setting {
  readonly key: string;
  readonly value: () => string;
  /** Plain git arguments whose output the setting changes. */
  readonly control?: () => readonly string[];
}

const SHOW_RAW = ["log", "--no-walk", "--no-renames", "--raw", "--format=%H"];

/** Settings with a control change answers unless the runner overrides them. */
const CHANGING: readonly Setting[] = [
  {
    key: "log.showRoot",
    value: () => "false",
    control: () => [...SHOW_RAW, fixture.root],
  },
  {
    key: "diff.orderFile",
    value: () => fixture.orderFile,
    control: () => [...SHOW_RAW, fixture.second],
  },
  {
    key: "diff.ignoreSubmodules",
    value: () => "all",
    control: () => [...SHOW_RAW, fixture.second],
  },
  {
    key: "submodule.plain.ignore",
    value: () => "all",
    control: () => ["diff-tree", "-r", "--raw", fixture.root, fixture.second],
  },
  {
    key: "i18n.logOutputEncoding",
    value: () => "UTF-16",
    control: () => ["log", "--no-walk", "--format=%cI", fixture.tip],
  },
];

/**
 * Guards: Tulis's own formats, raw -z output and fixed flags already leave
 * these no way to change an answer, so these rows can't fail today. They
 * catch a later call that starts to read one of them.
 */
const GUARDED: readonly Setting[] = [
  ["color.ui", "always"],
  ["log.date", "relative"],
  ["format.pretty", "oneline"],
  ["log.decorate", "full"],
  ["log.follow", "true"],
  ["log.mailmap", "true"],
  ["log.diffMerges", "separate"],
  ["log.abbrevCommit", "true"],
  ["diff.renames", "copies"],
  ["diff.relative", "true"],
  ["diff.noprefix", "true"],
  ["diff.submodule", "log"],
  ["core.quotePath", "false"],
  ["core.abbrev", "4"],
  ["grep.patternType", "perl"],
].map(([key = "", value = ""]) => ({ key, value: () => value }));

describe("answers under unusual repo settings", () => {
  let repo: TestRepo;
  let plain: Record<string, unknown>;

  beforeAll(async () => {
    repo = await createTestRepo();
    fixture = await buildFixture(repo);
    plain = await answers();
  }, TIMEOUT);

  afterAll(() => {
    repo.cleanup();
  });

  it("lists submodule changes that .gitmodules asks to hide", async () => {
    const { runner, root, second } = fixture;
    // Control: plain git leaves the submodule out.
    const raw = await repo.git(["diff-tree", "-r", "--raw", root, second]);
    expect(raw).not.toContain("hidden");
    const diff = await diffTrees(runner, root, second);
    expect(diff.paths).toContain("hidden");
    expect(diff.paths).toContain("plain");
  });

  it.each([...CHANGING, ...GUARDED])(
    "are the same with $key set",
    { timeout: TIMEOUT },
    async ({ key, value, control }) => {
      const before =
        control === undefined ? "" : await repo.git([...control()]);
      await repo.git(["config", key, value()]);
      try {
        if (control !== undefined) {
          expect(await repo.git([...control()])).not.toBe(before);
        }
        expect(await answers()).toEqual(plain);
      } finally {
        await repo.git(["config", "--unset", key]);
      }
    },
  );
});

// git before 2.32 does not have both settings, so plain git can't show their
// effect there.
const lacksDiffSettings = !isGitAtLeast(2, 32);

describe("repo settings that narrow diffs or change merge diffs", () => {
  let built: Fixture;
  let merge: string;
  let plain: Record<string, unknown>;

  async function historyAnswers(
    runner: GitRunner,
  ): Promise<Record<string, unknown>> {
    const { root, tip } = built;
    return {
      history: await listHistoryCommits(runner, {
        prodCommit: tip,
        isDoc: (path) => path.endsWith(".md"),
        maxCommits: 100,
      }),
      lastChanged: await readLastChangedDates(
        runner,
        tip,
        new Set(["docs/a.md", "docs/moved.md", "docs/side.md", ODD_NAME]),
        { timeLimitMs: 30_000 },
      ),
      changes: await diffTrees(runner, root, merge),
    };
  }

  async function subfolderRunner(): Promise<GitRunner> {
    return createGitRunner(await findGit(), join(built.repo.dir, "docs"));
  }

  beforeAll(async () => {
    built = await buildFixture(await createTestRepo());
    merge = (await built.repo.git(["rev-parse", `${built.tip}~1`])).trim();
    plain = await historyAnswers(built.runner);
  }, TIMEOUT);

  afterAll(() => {
    built.repo.cleanup();
  });

  // For the changes from diffTrees these rows are a guard, not a proof: git's
  // diff-tree ignores both settings, so they pass with or without the runner's.
  it.each([
    { key: "diff.relative", value: "true" },
    { key: "log.diffMerges", value: "combined" },
    { key: "log.diffMerges", value: "off" },
  ])(
    "gives the same history, dates and changes with $key=$value",
    { timeout: TIMEOUT },
    async ({ key, value }) => {
      await built.repo.git(["config", key, value]);
      try {
        expect(await historyAnswers(built.runner)).toEqual(plain);
        expect(await historyAnswers(await subfolderRunner())).toEqual(plain);
      } finally {
        await built.repo.git(["config", "--unset", key]);
      }
    },
  );

  it.skipIf(lacksDiffSettings)(
    "has settings that do change what plain git prints",
    { timeout: TIMEOUT },
    async () => {
      const narrowed = [
        "-C",
        "docs",
        "log",
        "--raw",
        "--format=%H",
        built.root,
      ];
      const merged = [
        "log",
        "--first-parent",
        "-m",
        "--raw",
        "--format=%H",
        "--max-count=1",
        merge,
      ];
      for (const [key, value, args] of [
        ["diff.relative", "true", narrowed],
        ["log.diffMerges", "combined", merged],
      ] as const) {
        const before = await built.repo.git(args);
        await built.repo.git(["config", key, value]);
        try {
          expect(await built.repo.git(args)).not.toBe(before);
        } finally {
          await built.repo.git(["config", "--unset", key]);
        }
      }
    },
  );
});

describe("a name with separate accents and core.precomposeUnicode", () => {
  const FOLDER = `docs/caf${SPLIT_E_ACUTE}`;
  const PATH = `${FOLDER}.md`;
  const TEXT = "# Title\n";
  let repo: TestRepo;
  let commit: string;

  beforeAll(async () => {
    if (isNotMacOs) return;
    repo = await createTestRepo();
    // Off while the file is added, so the tree keeps the name as written.
    await repo.git(["config", "core.precomposeUnicode", "false"]);
    commit = await repo.commit({
      message: "docs",
      files: { [PATH]: TEXT, [`${FOLDER}/page.md`]: TEXT },
    });
    await repo.git(["config", "core.precomposeUnicode", "true"]);
  }, TIMEOUT);

  afterAll(() => {
    if (isNotMacOs) return;
    repo.cleanup();
  });

  it.skipIf(isNotMacOs)("still reads the file", async () => {
    // Control: plain git composes the accent and finds nothing.
    expect(await repo.git(["ls-tree", commit, "--", PATH])).toBe("");
    const runner = createGitRunner(await findGit(), repo.dir);
    const file = await readFileAtCommit(runner, commit, PATH);
    expect(file).toMatchObject({ kind: "content", content: Buffer.from(TEXT) });
  });

  // A guard: the root is right with or without the flag, so this can't fail
  // today. It catches a later change to how the two folders are compared.
  it.skipIf(isNotMacOs)("finds the root from such a folder", async () => {
    const folder = join(repo.dir, FOLDER);
    const runner = createGitRunner(await findGit(), folder);
    expect(await findRepoRoot(runner)).toEqual({
      kind: "found",
      root: realpathSync.native(repo.dir),
    });
  });
});
