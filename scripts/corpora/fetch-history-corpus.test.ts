import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import {
  HISTORY_MARKER,
  createHistoryGitRunner,
  fetchHistoryCorpus,
  folderSizeBytes,
  type HistoryGitRunner,
} from "./fetch-history-corpus.ts";
import type { HistoryCorpus } from "./history-corpus-list.ts";

const repos: TestRepo[] = [];
const tempDirs: string[] = [];
const localGit = createHistoryGitRunner({ allowedProtocols: ["file"] });

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "tulis-history-"));
  tempDirs.push(dir);
  return dir;
}

function gitHasBackfill(): boolean {
  try {
    execFileSync("git", ["backfill", "-h"], { stdio: "pipe" });
    return true;
  } catch (error) {
    const stderr =
      error instanceof Error && "stderr" in error ? String(error.stderr) : "";
    return !stderr.includes("not a git command");
  }
}

afterEach(() => {
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

interface Source {
  readonly repo: TestRepo;
  readonly commits: string[];
}

/** A source repo with six commits that each edit docs/a.md and other/x.md. */
async function makeSource(): Promise<Source> {
  const repo = await createTestRepo();
  repos.push(repo);
  await repo.git(["config", "uploadpack.allowFilter", "true"]);
  await repo.git(["config", "uploadpack.allowAnySHA1InWant", "true"]);
  const commits: string[] = [];
  for (let i = 1; i <= 6; i++) {
    commits.push(
      await repo.commit({
        message: `edit ${String(i)}`,
        files: {
          "docs/a.md": `# A version ${String(i)}\n`,
          "other/x.md": `# X version ${String(i)}\n`,
        },
      }),
    );
  }
  return { repo, commits };
}

function entryFor(
  source: Source,
  overrides: { depth?: number; maxDownloadMB?: number } = {},
): HistoryCorpus {
  return {
    corpus: {
      name: "sample",
      url: pathToFileURL(source.repo.dir).href,
      branch: "main",
      commit: source.commits[source.commits.length - 1] ?? "",
      docsPath: "docs",
    },
    depth: overrides.depth,
    maxDownloadMB: overrides.maxDownloadMB ?? 100,
  };
}

function recorder(): { runner: HistoryGitRunner; calls: string[][] } {
  const calls: string[][] = [];
  const runner: HistoryGitRunner = (args, cwd, timeoutMs, signal) => {
    calls.push([...args]);
    return localGit(args, cwd, timeoutMs, signal);
  };
  return { runner, calls };
}

async function missingIds(source: Source, dir: string): Promise<Set<string>> {
  const output = await source.repo.git([
    "-C",
    dir,
    "rev-list",
    "--objects",
    "--all",
    "--missing=print",
  ]);
  return new Set(
    output
      .split("\n")
      .filter((line) => line.startsWith("?"))
      .map((line) => line.slice(1).trim()),
  );
}

async function blobIdOf(
  source: Source,
  commit: string,
  path: string,
): Promise<string> {
  return (await source.repo.git(["rev-parse", `${commit}:${path}`])).trim();
}

describe("fetchHistoryCorpus", () => {
  it("fetches the full history with every file and writes the marker", async () => {
    const source = await makeSource();
    const cache = join(tempDir(), "cache");
    const entry = entryFor(source);
    const { runner, calls } = recorder();
    const lines: string[] = [];
    const outcome = await fetchHistoryCorpus(entry, cache, {
      git: runner,
      log: (line) => lines.push(line),
    });
    expect(outcome).toBe("fetched");
    const dir = join(cache, "sample");
    expect(readFileSync(join(dir, ".git", HISTORY_MARKER), "utf8").trim()).toBe(
      entry.corpus.commit,
    );
    expect(
      (await source.repo.git(["-C", dir, "rev-parse", "HEAD"])).trim(),
    ).toBe(entry.corpus.commit);
    expect(
      (
        await source.repo.git(["-C", dir, "rev-list", "--count", "HEAD"])
      ).trim(),
    ).toBe("6");
    expect(existsSync(join(dir, ".git", "shallow"))).toBe(false);
    expect((await missingIds(source, dir)).size).toBe(0);
    const fetchCall = calls.find((call) => call[0] === "fetch") ?? [];
    expect(fetchCall.some((arg) => arg.startsWith("--filter"))).toBe(false);
    expect(fetchCall.some((arg) => arg.startsWith("--depth"))).toBe(false);
    expect(calls.some((call) => call[0] === "backfill")).toBe(false);
    expect(lines.length).toBeGreaterThanOrEqual(4);
  }, 30_000);

  it.skipIf(!gitHasBackfill())(
    "fetches a depth with a filter and backfills the docs blobs of old commits",
    async () => {
      const source = await makeSource();
      const cache = join(tempDir(), "cache");
      const entry = entryFor(source, { depth: 4 });
      const { runner, calls } = recorder();
      await fetchHistoryCorpus(entry, cache, {
        git: runner,
        log: () => undefined,
      });
      const dir = join(cache, "sample");
      expect(existsSync(join(dir, ".git", "shallow"))).toBe(true);
      expect(calls.some((call) => call.join(" ") === "backfill --sparse")).toBe(
        true,
      );
      const fetchCall = calls.find((call) => call[0] === "fetch") ?? [];
      expect(fetchCall).toContain("--filter=blob:none");
      expect(fetchCall).toContain("--depth=4");
      const missing = await missingIds(source, dir);
      // The four fetched commits are the last four: 3 to 6 (index 2 to 5).
      for (const index of [2, 3, 4, 5]) {
        const commit = source.commits[index] ?? "";
        expect(missing.has(await blobIdOf(source, commit, "docs/a.md"))).toBe(
          false,
        );
        expect(missing.has(await blobIdOf(source, commit, "other/x.md"))).toBe(
          true,
        );
      }
    },
    30_000,
  );

  it("is up to date on a second run and downloads nothing", async () => {
    const source = await makeSource();
    const cache = join(tempDir(), "cache");
    const entry = entryFor(source);
    await fetchHistoryCorpus(entry, cache, {
      git: localGit,
      log: () => undefined,
    });
    const { runner, calls } = recorder();
    const lines: string[] = [];
    const outcome = await fetchHistoryCorpus(entry, cache, {
      git: runner,
      log: (line) => lines.push(line),
    });
    expect(outcome).toBe("up-to-date");
    expect(lines.join("\n")).toContain("up to date");
    expect(calls.every((call) => call[0] === "rev-parse")).toBe(true);
  }, 30_000);

  it("deletes and redoes a folder without a marker", async () => {
    const source = await makeSource();
    const cache = join(tempDir(), "cache");
    const dir = join(cache, "sample");
    mkdirSync(join(dir, ".git"), { recursive: true });
    writeFileSync(join(dir, "stale.txt"), "left over");
    const outcome = await fetchHistoryCorpus(entryFor(source), cache, {
      git: localGit,
      log: () => undefined,
    });
    expect(outcome).toBe("fetched");
    expect(existsSync(join(dir, "stale.txt"))).toBe(false);
    expect(existsSync(join(dir, ".git", HISTORY_MARKER))).toBe(true);
  }, 30_000);

  it("redoes a folder whose marker names another commit", async () => {
    const source = await makeSource();
    const cache = join(tempDir(), "cache");
    const entry = entryFor(source);
    await fetchHistoryCorpus(entry, cache, {
      git: localGit,
      log: () => undefined,
    });
    const marker = join(cache, "sample", ".git", HISTORY_MARKER);
    writeFileSync(marker, `${"0".repeat(40)}\n`);
    const { runner, calls } = recorder();
    const outcome = await fetchHistoryCorpus(entry, cache, {
      git: runner,
      log: () => undefined,
    });
    expect(outcome).toBe("fetched");
    expect(calls.some((call) => call[0] === "fetch")).toBe(true);
    expect(readFileSync(marker, "utf8").trim()).toBe(entry.corpus.commit);
  }, 30_000);

  it("stops a step that passes the size cap and writes no marker", async () => {
    const source = await makeSource();
    const cache = join(tempDir(), "cache");
    const entry = entryFor(source, { maxDownloadMB: 1 });
    const slowGit: HistoryGitRunner = (args, cwd, timeoutMs, signal) => {
      if (args[0] !== "fetch") {
        return localGit(args, cwd, timeoutMs, signal);
      }
      return new Promise<string>((_resolve, reject) => {
        signal?.addEventListener("abort", () => {
          reject(new Error("git fetch stopped"));
        });
      });
    };
    await expect(
      fetchHistoryCorpus(entry, cache, {
        git: slowGit,
        log: () => undefined,
        sizeOf: () => 5 * 1024 * 1024 + 10,
        pollMs: 5,
      }),
    ).rejects.toThrow("sample: stopped at 5 MB, over the 1 MB cap");
    expect(existsSync(join(cache, "sample", ".git", HISTORY_MARKER))).toBe(
      false,
    );
  }, 30_000);

  it("does not stop a step that stays under the cap", async () => {
    const source = await makeSource();
    const cache = join(tempDir(), "cache");
    await expect(
      fetchHistoryCorpus(entryFor(source), cache, {
        git: localGit,
        log: () => undefined,
        sizeOf: () => 1024,
        pollMs: 1,
      }),
    ).resolves.toBe("fetched");
  }, 30_000);

  it("fails with a git 2.49 message when backfill is missing", async () => {
    const source = await makeSource();
    const cache = join(tempDir(), "cache");
    const noBackfill: HistoryGitRunner = (args, cwd, timeoutMs, signal) =>
      args[0] === "backfill"
        ? Promise.reject(new Error("git: 'backfill' is not a git command."))
        : localGit(args, cwd, timeoutMs, signal);
    await expect(
      fetchHistoryCorpus(entryFor(source, { depth: 4 }), cache, {
        git: noBackfill,
        log: () => undefined,
      }),
    ).rejects.toThrow(/git 2\.49 or newer is needed/i);
  }, 30_000);

  it.each(["../escape", "a/b", "a\\b", "..", ""])(
    "refuses the corpus name %j",
    async (name) => {
      const source = await makeSource();
      const base = entryFor(source);
      const cache = join(tempDir(), "cache");
      const { runner, calls } = recorder();
      await expect(
        fetchHistoryCorpus(
          { ...base, corpus: { ...base.corpus, name } },
          cache,
          { git: runner, log: () => undefined },
        ),
      ).rejects.toThrow(/must be inside the cache/);
      expect(calls).toHaveLength(0);
    },
  );
});

describe("folderSizeBytes", () => {
  it("adds up files in nested folders", () => {
    const dir = tempDir();
    mkdirSync(join(dir, "a", "b"), { recursive: true });
    writeFileSync(join(dir, "one"), "12345");
    writeFileSync(join(dir, "a", "b", "two"), "123");
    expect(folderSizeBytes(dir)).toBe(8);
  });

  it("does not follow links to files or folders outside", () => {
    const outside = tempDir();
    writeFileSync(join(outside, "big"), "x".repeat(100_000));
    const dir = tempDir();
    writeFileSync(join(dir, "small"), "ab");
    symlinkSync(join(outside, "big"), join(dir, "link-to-file"));
    symlinkSync(outside, join(dir, "link-to-dir"), "junction");
    expect(folderSizeBytes(dir)).toBe(2);
  });

  it("returns 0 for a missing folder", () => {
    expect(folderSizeBytes(join(tempDir(), "missing"))).toBe(0);
  });
});
