import { checkConfig } from "../config/check-config.js";
import { CONFIG_FORMAT_VERSION } from "../config/config-types.js";
import { toSafeText } from "../git/safe-text.js";
import { comparePaths } from "../indexer/list-docs.js";
import { countNames, includeGlobs, type DetectedSetup } from "./setup-model.js";

/** Folders below this level are not looked at. */
const MAX_FOLDER_DEPTH = 32;
const DOCS_NAMES: ReadonlySet<string> = new Set([
  "docs",
  "doc",
  "documentation",
]);
/** Characters that could turn a folder name into a pattern. */
const PATTERN_CHARACTERS: ReadonlySet<string> = new Set("*?[]{}()!\\,+@|");

/** The folder names of one page, from the top. */
type Folders = readonly string[];

function foldersOf(path: string): Folders {
  return path.split("/").slice(0, -1).slice(0, MAX_FOLDER_DEPTH);
}

function isInFolder(folders: Folders, folder: Folders): boolean {
  return folder.every((name, index) => folders[index] === name);
}

/** True when `folder` can be written into a config pattern as it is. */
function isPlainFolder(folder: string): boolean {
  if (Array.from(folder).some((char) => PATTERN_CHARACTERS.has(char))) {
    return false;
  }
  // Control and bidi characters are the ones toSafeText replaces.
  if (toSafeText(folder, { maxLength: folder.length }) !== folder) {
    return false;
  }
  // The config's own check decides the rest, such as length and drive letters.
  const { errors } = checkConfig({
    version: CONFIG_FORMAT_VERSION,
    include: includeGlobs(folder),
  });
  return errors.length === 0;
}

interface Count {
  readonly name: string;
  readonly pages: number;
}

/** The name given for the most pages; ties go to the first in path order. */
function mostPages(names: Iterable<string | undefined>): Count | undefined {
  let best: Count | undefined;
  for (const [name, pages] of countNames(names)) {
    if (
      best === undefined ||
      pages > best.pages ||
      (pages === best.pages && comparePaths(name, best.name) < 0)
    ) {
      best = { name, pages };
    }
  }
  return best;
}

/** The "docs" folder below `depth` that holds at least half of the pages. */
function namedFolder(
  pages: readonly Folders[],
  depth: number,
): Folders | undefined {
  const best = mostPages(
    pages.map((folders) => {
      const at = folders.findIndex(
        (name, index) => index >= depth && DOCS_NAMES.has(name),
      );
      return at === -1 ? undefined : folders.slice(0, at + 1).join("/");
    }),
  );
  return best !== undefined && best.pages * 2 >= pages.length
    ? best.name.split("/")
    : undefined;
}

/** The direct child folder that holds at least 95% of the pages. */
function mainChild(
  pages: readonly Folders[],
  depth: number,
): Folders | undefined {
  const best = mostPages(pages.map((folders) => folders[depth]));
  const first = pages.find((folders) => folders[depth] === best?.name);
  return best !== undefined && best.pages * 100 >= pages.length * 95
    ? first?.slice(0, depth + 1)
    : undefined;
}

/** The folder the docs are in, or undefined when every page should be kept. */
export function findDocsFolder(paths: readonly string[]): string | undefined {
  let pages = paths.map(foldersOf);
  let chosen: Folders = [];
  // Each round goes at least one level deeper, so this ends within the cap.
  while (pages.length > 0) {
    const next =
      namedFolder(pages, chosen.length) ?? mainChild(pages, chosen.length);
    if (next === undefined) {
      break;
    }
    const unsafeAt = next.findIndex(
      (_name, index) =>
        index >= chosen.length &&
        !isPlainFolder(next.slice(0, index + 1).join("/")),
    );
    if (unsafeAt !== -1) {
      chosen = next.slice(0, unsafeAt);
      break;
    }
    chosen = next;
    pages = pages.filter((folders) => isInFolder(folders, next));
  }
  return chosen.length === 0 ? undefined : chosen.join("/");
}

/** The folder outside `docsFolder` that holds more than half of the left-out pages. */
export function findLeftOutMostly(
  leftOutPaths: readonly string[],
  docsFolder: string,
): DetectedSetup["leftOutMostly"] {
  let pages = leftOutPaths.map(foldersOf);
  for (let depth = 0; depth < MAX_FOLDER_DEPTH; depth += 1) {
    const best = mostPages(pages.map((folders) => folders[depth]));
    if (best === undefined || best.pages * 2 <= leftOutPaths.length) {
      return undefined;
    }
    pages = pages.filter((folders) => folders[depth] === best.name);
    const folder = pages[0]?.slice(0, depth + 1).join("/") ?? best.name;
    if (!docsFolder.startsWith(`${folder}/`)) {
      return { folder, all: best.pages === leftOutPaths.length };
    }
  }
  return undefined;
}
