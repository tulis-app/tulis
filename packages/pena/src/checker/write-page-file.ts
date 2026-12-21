/**
 * Saves a fixed page for `tulis fix --write`, through the shared path check:
 * the page must be an existing regular file inside the repo, reached with no
 * links on the way, and must still hold the text that was checked.
 */

import { lstat } from "node:fs/promises";
import { join } from "node:path";
import {
  planWrite,
  readRegularFileCapped,
  writeFileAtomic,
} from "../paths/safe-file.js";
import {
  resolveRealRoot,
  SafePathError,
  type SafePathProblem,
} from "../paths/safe-path.js";

export interface WritePageFileOptions {
  readonly repoRoot: string;
  /** The page's path inside the repo, as readPageFile returned it ("docs/a.md"). */
  readonly path: string;
  /** The text readPageFile returned; the file must still hold exactly these bytes. */
  readonly expectedText: string;
  readonly text: string;
}

export type PageFileWrite =
  | { readonly kind: "written" }
  /** The file no longer holds expectedText. */
  | { readonly kind: "changed" }
  /** The bytes are not valid UTF-8, so saving would change bytes outside the fixes. */
  | { readonly kind: "not-utf8" }
  | { readonly kind: "missing" }
  | { readonly kind: "not-a-file" }
  | { readonly kind: "link" }
  | { readonly kind: "outside-repo" }
  | { readonly kind: "bad-name" };

/**
 * Never throws for a problem with the page path; rejects only when the repo
 * root cannot be read, or for an unexpected file system error.
 */
export async function writePageFile(
  options: WritePageFileOptions,
): Promise<PageFileWrite> {
  const realRoot = await resolveRealRoot(options.repoRoot);
  const expected = Buffer.from(options.expectedText, "utf8");
  const segments = options.path.split("/");
  try {
    const plan = await planWrite(realRoot, segments);
    if (plan.target.kind !== "file" || plan.missingFolders.length > 0) {
      return { kind: "missing" };
    }
    const file = join(plan.existingFolder, plan.fileName);
    // Invalid bytes decode to a longer replacement character, so a file that
    // still holds the checked text is never longer than the expected bytes.
    const current = await readCurrent(file, expected.length);
    if (current === "grew" || !current.equals(expected)) {
      if (
        current !== "grew" &&
        current.toString("utf8") === options.expectedText
      ) {
        return { kind: "not-utf8" };
      }
      return { kind: "changed" };
    }
    await writeFileAtomic(
      plan.existingFolder,
      plan.fileName,
      options.text,
      plan.target.mode,
    );
    return { kind: "written" };
  } catch (error) {
    if (error instanceof SafePathError) {
      if (error.problem === "not-a-file") {
        return (await isLink(join(realRoot, ...segments)))
          ? { kind: "link" }
          : { kind: "not-a-file" };
      }
      return fromProblem(error.problem);
    }
    throw error;
  }
}

/** planWrite only reports not-a-file for the page itself, after the folders passed. */
async function isLink(file: string): Promise<boolean> {
  try {
    return (await lstat(file)).isSymbolicLink();
  } catch {
    return false;
  }
}

async function readCurrent(
  file: string,
  expectedLength: number,
): Promise<Buffer | "grew"> {
  try {
    return await readRegularFileCapped(file, expectedLength);
  } catch (error) {
    if (error instanceof SafePathError && error.problem === "too-large") {
      return "grew";
    }
    throw error;
  }
}

function fromProblem(problem: SafePathProblem): PageFileWrite {
  switch (problem) {
    case "link-refused":
    case "not-a-real-folder":
      return { kind: "link" };
    case "outside-root":
      return { kind: "outside-repo" };
    case "bad-name":
      return { kind: "bad-name" };
    case "not-a-file":
      return { kind: "not-a-file" };
    case "too-large":
    case "root-unreadable":
      throw new Error("The page could not be written.");
  }
}
