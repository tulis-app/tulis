import { rmSync } from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeHistoryState } from "../cache/history-state.js";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import type { TulisConfig } from "../config/config-types.js";
import type { VariantGroup } from "../config/variants-types.js";
import { findGit } from "../git/find-git.js";
import { createGitRunner, type GitRunner } from "../git/git-runner.js";
import { docSettingsHash } from "../history/history-pass.js";
import type { IndexProgress } from "../indexer/build-index.js";
import {
  checkSessionPage,
  openPageCheckSession,
  type PageCheckRepo,
  type PageCheckSession,
  type SessionPageCheck,
} from "./page-session.js";

// The helper repo is read through git and a worker thread.
const T = 30_000;
const SETUP_TIMEOUT = 60_000;

const CONFIG: TulisConfig = { ...DEFAULT_CONFIG, include: ["docs/**"] };
const GROUPS: VariantGroup[] = [
  {
    id: "sign-in",
    kind: "synonym",
    variants: ["log in", "login"],
    source: "team",
  },
];
const PAGE = "docs/guides/old.md";

function guide(signIn: string): string {
  return `# Set up the agent\n\n## Next steps\n\nYou ${signIn} first.\n`;
}

/** Line 5 is drift that prod already has; line 7 is new on the branch. */
const ON_PROD = guide("login");
const EDITED = `${ON_PROD}\nThen you login again.\n`;

let repo: TestRepo;
let pageRepo: PageCheckRepo;
let progress: IndexProgress[];
let session: PageCheckSession;

beforeAll(async () => {
  repo = await createTestRepo();
  const files: Record<string, string> = { [PAGE]: ON_PROD };
  for (let n = 0; n < 8; n += 1) {
    files[`docs/guides/doc${String(n)}.md`] = guide("log in");
  }
  await repo.commit({ message: "docs", files });
  await repo.createBranch("writer");
  await repo.checkout("writer");
  await repo.commit({ message: "writer", files: { [PAGE]: EDITED } });
  pageRepo = {
    root: repo.dir,
    runner: createGitRunner(await findGit(), repo.dir),
    config: CONFIG,
    groups: GROUPS,
  };
  progress = [];
  session = await openPageCheckSession(pageRepo, {
    onProgress: (p) => {
      progress.push(p);
    },
  });
}, SETUP_TIMEOUT);

afterAll(() => {
  repo.cleanup();
});

function checkText(
  path: string,
  text: string,
  scope: "changed" | "file" = "changed",
  using: PageCheckSession = session,
): Promise<SessionPageCheck> {
  return checkSessionPage(
    using,
    { path, content: { kind: "text", text } },
    { scope },
  );
}

function checked(
  result: SessionPageCheck,
): Extract<SessionPageCheck, { kind: "checked" }> {
  if (result.kind !== "checked") throw new Error("expected a checked page");
  return result;
}

function flagLines(result: SessionPageCheck): number[] {
  return checked(result).page.outcome.flags.map((f) => f.observation.line);
}

/** A session with other settings, on the same index. */
function withRepo(changes: Partial<PageCheckRepo>): PageCheckSession {
  return { ...session, repo: { ...session.repo, ...changes } };
}

/** Fails on any use, to show that git was not asked. */
function noGit(): GitRunner {
  return {
    git: pageRepo.runner.git,
    repoDir: repo.dir,
    run: () => Promise.reject(new Error("git was called")),
    start: () => {
      throw new Error("git was called");
    },
  };
}

describe("openPageCheckSession", () => {
  it("learns the house style from prod and reports progress", () => {
    expect(session.index.docs).toHaveLength(9);
    expect(session.repo).toBe(pageRepo);
    expect(session.shallow).toBe(false);
    expect(session.history).toBeUndefined();
    expect(session.dismissals.size).toBe(0);
    expect(session.decisionWarnings).toEqual([]);
    expect(progress.at(-1)?.done).toBe(progress.at(-1)?.total);
  });
});

describe("checkSessionPage", () => {
  it("reports only the changed lines", { timeout: T }, async () => {
    const result = await checkText(PAGE, EDITED);
    expect(flagLines(result)).toEqual([7]);
    expect(checked(result).changedLines).toMatchObject({ kind: "changed" });
    expect(checked(result).prodCopyProblem).toBeUndefined();
  });

  it("reports the whole page when asked", { timeout: T }, async () => {
    const result = await checkText(PAGE, EDITED, "file");
    expect(flagLines(result)).toEqual([5, 7]);
    expect(checked(result).changedLines).toBeUndefined();
    // The page's own prod copy is not counted against it: the other 8 docs agree.
    const [flag] = checked(result).page.outcome.flags;
    expect(flag?.confidence.inputs[0]).toMatchObject({
      name: "share",
      score: 1,
    });
  });

  it("treats every line of a new page as changed", { timeout: T }, async () => {
    const result = await checkText("docs/guides/new.md", EDITED);
    expect(flagLines(result)).toEqual([5, 7]);
    expect(checked(result).changedLines).toMatchObject({ kind: "new-file" });
  });

  it(
    "checks the whole page when there is no merge base, unless a base commit is given",
    { timeout: T },
    async () => {
      const tree = (await repo.git(["rev-parse", "HEAD^{tree}"])).trim();
      const orphan = (
        await repo.git(["commit-tree", tree, "-m", "unrelated"])
      ).trim();
      await repo.git(["checkout", "-q", "--detach", orphan]);
      try {
        const result = await checkText(PAGE, EDITED);
        expect(checked(result).changedLines).toEqual({
          kind: "whole-file",
          reason: "no-merge-base",
        });
        expect(flagLines(result)).toEqual([5, 7]);

        const based = await checkSessionPage(
          session,
          { path: PAGE, content: { kind: "text", text: EDITED } },
          { scope: "changed", baseCommit: session.index.prod.commit },
        );
        expect(flagLines(based)).toEqual([7]);
      } finally {
        await repo.checkout("writer");
      }
    },
  );

  it(
    "checks the text given, never the file on disk",
    { timeout: T },
    async () => {
      // On disk the page has the drift; the text given does not.
      expect(repo.readFile(PAGE).toString("utf8")).toBe(EDITED);
      const clean = await checkText(PAGE, guide("log in"), "file");
      expect(flagLines(clean)).toEqual([]);
      // And the other way round, for a page that is not on disk at all.
      const drift = await checkText("docs/guides/unsaved.md", ON_PROD, "file");
      expect(flagLines(drift)).toEqual([5]);
    },
  );

  it("does not check a file that is not Markdown", async () => {
    expect(await checkText("docs/notes.txt", ON_PROD)).toEqual({
      kind: "not-checked",
      reason: { kind: "not-markdown" },
    });
  });

  it("does not check a page the settings leave out", async () => {
    expect(await checkText("notes/plan.md", ON_PROD)).toEqual({
      kind: "not-checked",
      reason: { kind: "not-in-docs-set" },
    });
  });

  it("refuses a text over the size limit in bytes before asking git", async () => {
    const limited = withRepo({
      config: { ...CONFIG, maxFileSize: 100 },
      runner: noGit(),
    });
    // 60 characters, 120 bytes.
    const text = String.fromCodePoint(0xe9).repeat(60);
    expect(await checkText(PAGE, text, "changed", limited)).toEqual({
      kind: "not-checked",
      reason: { kind: "too-large", size: 120, limit: 100 },
    });
    // Control: a text within the limit does reach git.
    await expect(
      checkText(PAGE, "a".repeat(100), "changed", limited),
    ).rejects.toThrow("git was called");
  });

  it("passes on the size of a page that was not read", async () => {
    const limited = withRepo({ runner: noGit() });
    const result = await checkSessionPage(
      limited,
      { path: PAGE, content: { kind: "too-large", size: 5_000_000 } },
      { scope: "changed" },
    );
    expect(result).toEqual({
      kind: "not-checked",
      reason: { kind: "too-large", size: 5_000_000, limit: CONFIG.maxFileSize },
    });
  });

  it("says why a page was skipped", { timeout: T }, async () => {
    const result = await checkText("docs/guides/bad.mdx", "<Broken\n");
    expect(result).toMatchObject({
      kind: "not-checked",
      reason: {
        kind: "skipped",
        analysis: { kind: "skipped", syntax: "mdx" },
      },
    });
  });

  it(
    "still checks a page whose prod copy can't be read again, and says so",
    { timeout: T },
    async () => {
      const limited = withRepo({ config: { ...CONFIG, maxFileSize: 20 } });
      // Control: with the saved entry the copy is found whatever the limit.
      const saved = await checkText(PAGE, "You login.\n", "file", limited);
      expect(checked(saved).prodCopyProblem).toBeUndefined();
      // Without it the prod copy is read from git again, and is over the limit.
      rmSync(join(repo.dir, ".git", "tulis", "cache", "blobs"), {
        recursive: true,
      });
      const result = await checkText(PAGE, "You login.\n", "file", limited);
      expect(checked(result).prodCopyProblem).toBe("too-large");
    },
  );
});

describe("a session with dismissals and saved history", () => {
  let other: TestRepo;
  let used: PageCheckSession;

  beforeAll(async () => {
    other = await createTestRepo();
    const files: Record<string, string> = {};
    for (let n = 0; n < 8; n += 1) {
      files[`docs/guides/doc${String(n)}.md`] = guide("log in");
    }
    await other.commit({ message: "docs", files });
    other.writeFile(
      ".tulis/decisions/ada.yaml",
      'version: 1\ndismissals:\n  - check: term.sign-in\n    count: 1\n    last: "2026-12-01"\n',
    );
    other.writeFile(".tulis/decisions/ben.yaml", "version: 9\n");
    const otherRepo: PageCheckRepo = {
      ...pageRepo,
      root: other.dir,
      runner: createGitRunner(await findGit(), other.dir),
    };
    // The first session makes the cache that the history is saved in.
    const first = await openPageCheckSession(otherRepo);
    await writeHistoryState(first.cache, {
      lastCommit: first.index.prod.commit,
      docSettingsHash: docSettingsHash(CONFIG),
      swaps: {
        groups: [
          {
            groupId: "sign-in",
            commits: 4,
            directions: [
              {
                from: "login",
                to: "log in",
                swaps: 4,
                commits: 4,
                newestTime: 1,
              },
            ],
            examples: [],
          },
        ],
        candidates: [],
        pairsOverLimit: 0,
        inCode: 0,
        inMarkup: 0,
      },
    });
    used = await openPageCheckSession(otherRepo);
  }, SETUP_TIMEOUT);

  afterAll(() => {
    other.cleanup();
  });

  it("uses both on every page", { timeout: T }, async () => {
    expect(used.dismissals).toEqual(new Map([["term.sign-in", 1]]));
    expect(used.history?.swaps.groups).toHaveLength(1);
    expect(used.decisionWarnings).toHaveLength(1);
    expect(used.decisionWarnings[0]).toContain(".tulis/decisions/ben.yaml");

    const result = await checkText(PAGE, ON_PROD, "file", used);
    const [flag] = checked(result).page.outcome.flags;
    expect(flag?.confidence.dismissals).toBe(1);
    expect(flag?.confidence.historyFix).toEqual({
      from: "login",
      to: "log in",
      commits: 4,
    });
  });
});
