import { createHash } from "node:crypto";
import { isAbsolute, join, resolve, sep } from "node:path";

function hashOf(path: string): string {
  return createHash("sha256").update(path, "utf8").digest("hex");
}

function byText(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  return a > b ? 1 : 0;
}

/**
 * Picks `count` pages by a stable rule: sort by SHA-256 of the path (hex),
 * take the first `count`, return them sorted by path. The same set of paths
 * gives the same answer in any input order. Duplicates count once.
 */
export function samplePages(paths: readonly string[], count: number): string[] {
  const hashed = [...new Set(paths)].map((path) => ({
    path,
    hash: hashOf(path),
  }));
  hashed.sort((a, b) => byText(a.hash, b.hash) || byText(a.path, b.path));
  return hashed
    .slice(0, Math.max(0, count))
    .map((entry) => entry.path)
    .sort(byText);
}

/**
 * The full path of a corpus page inside `root`. Page paths come from the
 * corpus's own file listing, which is untrusted, so anything that could leave
 * the folder is refused: absolute paths, `..`, backslashes, NUL, a leading `-`.
 */
export function resolvePageInside(root: string, page: string): string {
  const segments = page.split("/");
  const unsafe =
    page === "" ||
    page.startsWith("-") ||
    page.includes("\0") ||
    page.includes("\\") ||
    isAbsolute(page) ||
    segments.some((segment) => segment === ".." || segment === "");
  if (unsafe) {
    throw new Error("A corpus page has a path that is not safe to use.");
  }
  const rootPath = resolve(root);
  const full = resolve(join(rootPath, ...segments));
  if (!full.startsWith(rootPath + sep)) {
    throw new Error("A corpus page has a path that is not safe to use.");
  }
  return full;
}
