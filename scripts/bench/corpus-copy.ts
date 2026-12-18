import {
  copyFile,
  mkdir,
  mkdtemp,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createGitRunner, type GitRunner } from "../corpora/fetch-corpus.ts";

export interface CorpusSettings {
  /**
   * The folder name under .cache/corpora/. The history corpora use the same
   * name under .cache/corpora-history/.
   */
  readonly folder: string;
  /** The text of `.tulis/config.yaml` for the throwaway copy. */
  readonly configYaml: string;
}

export const CORPUS_SETTINGS = {
  kubernetes: {
    folder: "kubernetes-website",
    configYaml: [
      "version: 1",
      "include:",
      '  - "content/en/docs/**/*.md"',
      "docTypes:",
      "  frontmatterKey: content_type",
      "",
    ].join("\n"),
  },
  gitlab: {
    folder: "gitlab",
    configYaml: [
      "version: 1",
      "include:",
      '  - "doc/**/*.md"',
      "docTypes:",
      "  rules:",
      "    - type: api",
      "      include:",
      '        - "doc/api/**"',
      "",
    ].join("\n"),
  },
  govuk: {
    folder: "govuk-developer-docs",
    configYaml: [
      "version: 1",
      "include:",
      '  - "source/**/*.md"',
      '  - "source/**/*.mdx"',
      "",
    ].join("\n"),
  },
} as const satisfies Record<string, CorpusSettings>;

export interface CorpusCopy {
  /** The copy's working folder, inside a fresh temp folder. */
  readonly dir: string;
  /** Deletes the index cache (`.git/tulis`) and nothing else. */
  resetCache(): Promise<void>;
  /** Deletes the whole temp folder. */
  remove(): Promise<void>;
}

export interface CreateCorpusCopyOptions {
  /** The corpus clone to borrow objects from. Never written to. */
  readonly corpusDir: string;
  readonly configYaml: string;
  /** Default: the hardened runner from the corpora scripts. */
  readonly runGit?: GitRunner;
  /**
   * Default false: the corpus's `.git/shallow` file is copied, so the copy is
   * a shallow clone like the corpus and Tulis skips the history read there.
   * True: the file is not copied, so Tulis reads the history the corpus has.
   * A history copy depends on the corpus being deep enough that the
   * 5,000-commit read never reaches the clone's cut-off (git would fail on a
   * missing parent). That is why the history corpus is fetched at depth 8,000.
   */
  readonly withHistory?: boolean;
}

const GIT_TIMEOUT_MS = 60 * 1000;

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * Makes a throwaway repo that borrows the corpus's objects through
 * `.git/objects/info/alternates` (nothing is copied), with `refs/heads/main`
 * at the corpus HEAD and a `.tulis/config.yaml`.
 */
export async function createCorpusCopy(
  options: CreateCorpusCopyOptions,
): Promise<CorpusCopy> {
  const { configYaml } = options;
  const corpusDir = resolve(options.corpusDir);
  const git = options.runGit ?? createGitRunner();
  if (!(await isDirectory(join(corpusDir, ".git")))) {
    throw new Error(
      `Corpus not found at ${corpusDir}. Run pnpm corpora first.`,
    );
  }

  const root = await mkdtemp(join(tmpdir(), "tulis-bench-"));
  const dir = join(root, "repo");
  try {
    const commit = (
      await git(
        ["rev-parse", "--verify", "HEAD^{commit}"],
        corpusDir,
        GIT_TIMEOUT_MS,
      )
    ).trim();
    await git(["init", "-q", "--", dir], root, GIT_TIMEOUT_MS);
    const infoDir = join(dir, ".git", "objects", "info");
    await mkdir(infoDir, { recursive: true });
    await writeFile(
      join(infoDir, "alternates"),
      `${join(corpusDir, ".git", "objects")}\n`,
    );
    await git(["update-ref", "refs/heads/main", commit], dir, GIT_TIMEOUT_MS);
    const shallow = join(corpusDir, ".git", "shallow");
    if (options.withHistory !== true && (await isFile(shallow))) {
      await copyFile(shallow, join(dir, ".git", "shallow"));
    }
    await mkdir(join(dir, ".tulis"));
    await writeFile(join(dir, ".tulis", "config.yaml"), configYaml);
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }

  return {
    dir,
    async resetCache(): Promise<void> {
      await rm(join(dir, ".git", "tulis"), { recursive: true, force: true });
    },
    async remove(): Promise<void> {
      // Retries: on Windows a file can stay locked for a moment after git or a worker exits.
      await rm(root, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    },
  };
}
