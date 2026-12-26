// The different ways Windows spells one path, through the steps the worker
// takes: opening the folder, then finding and checking the page. VS Code gives
// paths with a small drive letter, and git a capital one.
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { locatePageFile } from "@tulis/pena";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFolderTurns } from "./folder-turns.js";
import type { CheckOutcome } from "./messages.js";
import { findRepo } from "./open-folder.js";
import { createPageChecker } from "./page-checker.js";

const isWindows = process.platform === "win32";

// Each case runs git.
const SLOW = { timeout: 30_000 };
const SETUP = { gitPath: undefined };
const PAGE = "docs/Guides/Page.md";

/** The same place, spelled in another way. Given the long path as stored. */
type Spelling = (path: string) => string;

/** Windows stores the drive letter as a capital, so this is the path as given. */
const capitalDrive: Spelling = (path) => path;
const smallDrive: Spelling = (path) =>
  path.charAt(0).toLowerCase() + path.slice(1);
const otherCase: Spelling = (path) => path.toUpperCase();
const forwardSlashes: Spelling = (path) => path.replaceAll("\\", "/");
/** Through the temp folder as the system names it, which can be a short name. */
const tempName: Spelling = (path) =>
  join(tmpdir(), relative(realpathSync.native(tmpdir()), path));

const SPELLINGS: readonly (readonly [string, Spelling])[] = [
  ["a capital drive letter", capitalDrive],
  ["a small drive letter", smallDrive],
  ["another case", otherCase],
  ["forward slashes", forwardSlashes],
  ["the temp folder's own name", tempName],
];

// Every folder spelling once, each with another spelling for the page. All the
// pairs are tried beside locatePageFile itself.
const PAIRS = SPELLINGS.map(([folderName, folder], at) => {
  const [pageName, page] = SPELLINGS[(at + 1) % SPELLINGS.length] ?? [
    folderName,
    folder,
  ];
  return [folderName, pageName, folder, page] as const;
});

describe.runIf(isWindows)("Windows spellings in the worker", SLOW, () => {
  let repo: TestRepo;
  let neighbour: string;

  beforeAll(async () => {
    repo = await createTestRepo();
    await repo.commit({ message: "docs", files: { [PAGE]: "# Page\n" } });
    // A folder beside the repo whose name starts with the repo's.
    neighbour = join(dirname(repo.dir), "repo-old", "Page.md");
    mkdirSync(dirname(neighbour));
    writeFileSync(neighbour, "# Old\n");
  }, 60_000);

  // Nothing is counted and every call is awaited, so no git is still running.
  afterAll(() => {
    repo.cleanup();
  });

  it.each(PAIRS)(
    "finds the page and refuses a neighbour: folder with %s, page with %s",
    async (_folderName, _pageName, folder, page) => {
      const found = await findRepo(SETUP, folder(repo.dir));
      if (found === undefined) throw new Error("no repo found");
      const locate = (path: string) =>
        locatePageFile({ repoRoot: found.root, absolutePath: page(path) });

      expect(await locate(join(repo.dir, PAGE))).toEqual({
        kind: "found",
        path: PAGE,
      });
      expect(await locate(neighbour)).toEqual({ kind: "outside-repo" });
    },
  );

  const check = (folder: string, file: string): Promise<CheckOutcome> =>
    createPageChecker(
      SETUP,
      createFolderTurns({ settled: () => Promise.resolve(undefined) }),
    ).check({
      folder,
      file,
      text: "# Page\n",
      count: false,
      whole: true,
    });

  it.each(SPELLINGS)(
    "checks the page as VS Code names it: folder with %s",
    async (_name, folder) => {
      expect(
        await check(folder(repo.dir), smallDrive(join(repo.dir, PAGE))),
      ).toMatchObject({ kind: "checked" });
    },
  );
});
