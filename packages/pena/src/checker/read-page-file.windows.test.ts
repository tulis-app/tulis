// The different ways Windows spells one path: drive letter case, letter case,
// forward slashes and short names (RUNNER~1).
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, parse, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { locatePageFile } from "./read-page-file.js";

const isWindows = process.platform === "win32";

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

const PAIRS = SPELLINGS.flatMap(([folderName, folder]) =>
  SPELLINGS.map(
    ([pageName, page]) => [folderName, pageName, folder, page] as const,
  ),
);

const testFile = fileURLToPath(import.meta.url);
const driveOf = (path: string): string => parse(path).root.toUpperCase();

describe.runIf(isWindows)("Windows spellings of a page path", () => {
  let temp: string;
  let repo: string;
  let page: string;
  let neighbour: string;

  beforeAll(() => {
    temp = realpathSync.native(mkdtempSync(join(tmpdir(), "tulis-spell-")));
    repo = join(temp, "docs");
    mkdirSync(join(repo, "Guides"), { recursive: true });
    page = join(repo, "Guides", "Page.md");
    writeFileSync(page, "# Page\n");
    mkdirSync(join(temp, "docs-old"));
    neighbour = join(temp, "docs-old", "Page.md");
    writeFileSync(neighbour, "# Old\n");
  });

  afterAll(() => {
    rmSync(temp, { recursive: true, force: true });
  });

  it.each(PAIRS)(
    "finds the page: folder with %s, page with %s",
    async (_folderName, _pageName, folder, file) => {
      expect(
        await locatePageFile({
          repoRoot: folder(repo),
          absolutePath: file(page),
        }),
      ).toEqual({ kind: "found", path: "Guides/Page.md" });
    },
  );

  it.each(PAIRS)(
    "refuses a neighbour: folder with %s, page with %s",
    async (_folderName, _pageName, folder, file) => {
      expect(
        await locatePageFile({
          repoRoot: folder(repo),
          absolutePath: file(neighbour),
        }),
      ).toEqual({ kind: "outside-repo" });
    },
  );

  it("does not find the page under another drive letter", async () => {
    const letter = driveOf(repo).startsWith("Z") ? "Y" : "Z";
    expect(
      await locatePageFile({
        repoRoot: repo,
        absolutePath: letter + page.slice(1),
      }),
    ).toEqual({ kind: "missing" });
  });

  // Needs the code and the temp folder on two drives, as on GitHub's machines.
  it.skipIf(driveOf(testFile) === driveOf(tmpdir()))(
    "refuses a file that is on another drive",
    async () => {
      expect(
        await locatePageFile({ repoRoot: repo, absolutePath: testFile }),
      ).toEqual({ kind: "outside-repo" });
    },
  );
});
