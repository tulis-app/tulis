import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Corpus } from "./corpus-list.ts";
import {
  buildGitArgs,
  buildGitEnv,
  createGitRunner,
  DEFAULT_RETRY_POLICY,
  fetchAllCorpora,
  fetchCorpus,
  isRetryableGitError,
  type GitRunner,
  type RetryNotice,
  type RetryPolicy,
} from "./fetch-corpus.ts";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function commitAll(cwd: string, message: string): string {
  git(cwd, "add", "-A");
  git(
    cwd,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--quiet",
    "-m",
    message,
  );
  return git(cwd, "rev-parse", "HEAD");
}

describe("buildGitArgs", () => {
  it("puts the hardening flags before the caller's args", () => {
    expect(buildGitArgs(["status"], ["https"])).toEqual([
      "--no-pager",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.symlinks=false",
      "-c",
      "protocol.allow=never",
      "-c",
      "protocol.https.allow=always",
      "status",
    ]);
  });

  it("rejects an invalid protocol name", () => {
    expect(() => buildGitArgs(["status"], ["ht tp"])).toThrow(/protocol/);
    expect(() => buildGitArgs(["status"], ["https=always -c x"])).toThrow();
  });
});

describe("buildGitEnv", () => {
  it("drops GIT_ variables, keeps others, sets the two safety variables", () => {
    const input: NodeJS.ProcessEnv = {
      GIT_DIR: "/somewhere",
      git_ssh_command: "evil",
      PATH: "/bin",
    };
    const result = buildGitEnv(input);
    expect(result["GIT_DIR"]).toBeUndefined();
    expect(result["git_ssh_command"]).toBeUndefined();
    expect(result["PATH"]).toBe("/bin");
    expect(result["GIT_TERMINAL_PROMPT"]).toBe("0");
    expect(result["GIT_LFS_SKIP_SMUDGE"]).toBe("1");
    expect(input).toEqual({
      GIT_DIR: "/somewhere",
      git_ssh_command: "evil",
      PATH: "/bin",
    });
  });
});

function errorOf(value: unknown): Error {
  if (!(value instanceof Error)) {
    throw new Error("Expected an Error");
  }
  return value;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) {
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }
}

async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error("Timed out waiting for the fetch to reach this point");
    }
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }
}

const GITLAB_BUSY_FETCH =
  "git fetch failed in /home/runner/work/tulis/tulis/.cache/corpora/gitlab: fatal: remote error: GitLab is currently unable to handle this request due to load (ID a6a6d2429a26a1e2-MSP).";
const GITLAB_BUSY_CHECKOUT =
  "git checkout failed in /home/runner/work/tulis/tulis/.cache/corpora/gitlab: fatal: remote error: GitLab is currently unable to handle this request due to load (ID a6a6f37febd37543-SJC).\nfatal: could not fetch 2d3fc13 from promisor remote";

describe("isRetryableGitError", () => {
  const retried: [string, string][] = [
    ["the GitLab fetch line", GITLAB_BUSY_FETCH],
    ["the GitLab checkout line", GITLAB_BUSY_CHECKOUT],
    ["the busy line in upper case", GITLAB_BUSY_FETCH.toUpperCase()],
    ["the busy line in lower case", GITLAB_BUSY_FETCH.toLowerCase()],
    [
      "HTTP 503 as the server returned it",
      "fatal: unable to access 'https://x/': The requested URL returned error: 503",
    ],
    [
      "HTTP 429",
      "fatal: unable to access 'https://x/': The requested URL returned error: 429",
    ],
    [
      "HTTP 599",
      "fatal: unable to access 'https://x/': The requested URL returned error: 599",
    ],
    ["an HTTP 502 in an RPC failure", "error: RPC failed; HTTP 502 curl 22"],
    ["an HTTP 429 in an RPC failure", "error: RPC failed; HTTP 429 curl 22"],
    ["an unknown host", "fatal: Could not resolve host: gitlab.com"],
    ["a failed connection", "fatal: Failed to connect to gitlab.com port 443"],
    ["a connection time-out", "fatal: Connection timed out"],
    ["a connection reset", "fatal: Connection reset by peer"],
    ["a refused connection", "fatal: Connection refused"],
    ["an operation time-out", "fatal: Operation timed out after 300000 ms"],
    [
      "a hang-up",
      "fatal: the remote end hung up unexpectedly\nfatal: early EOF",
    ],
    ["an early end of file", "fatal: early EOF"],
    ["an unexpected disconnect", "fatal: unexpected disconnect while reading"],
    ["a curl 56 failure", "error: RPC failed; curl 56 OpenSSL SSL_read"],
    ["a curl 18 failure", "error: RPC failed; curl 18 transfer closed"],
    ["a curl 92 failure", "error: RPC failed; curl 92 HTTP/2 stream 5"],
    ["a TLS handshake failure", "error: gnutls_handshake() failed: Error"],
    ["an SSL read failure", "OpenSSL SSL_ERROR_SYSCALL in connection"],
    ["an SSL time-out", "fatal: SSL connection timeout"],
    [
      "the runner's own time-out",
      "git fetch timed out after 1200 seconds in /x",
    ],
  ];

  it.each(retried)("retries %s", (_name, message) => {
    expect(isRetryableGitError(new Error(message))).toBe(true);
  });

  const notRetried: [string, unknown][] = [
    [
      "a commit the server does not have",
      new Error("fatal: remote error: upload-pack: not our ref 2d3fc13abc"),
    ],
    [
      "a missing remote ref",
      new Error("fatal: couldn't find remote ref refs/heads/x"),
    ],
    ["a missing repository", new Error("remote: Repository not found.")],
    ["a refused login", new Error("fatal: Authentication failed for 'x'")],
    ["HTTP 403", new Error("The requested URL returned error: 403 Forbidden")],
    ["HTTP 404", new Error("The requested URL returned error: 404")],
    ["HTTP 401", new Error("error: RPC failed; HTTP 401 curl 22")],
    ["a status with extra digits", new Error("returned error: 5030")],
    [
      "a head mismatch",
      new Error("gitlab: HEAD is abc1234 after checkout, expected 2d3fc13"),
    ],
    ["an empty message", new Error("")],
    ["a string", GITLAB_BUSY_FETCH],
    ["undefined", undefined],
  ];

  it.each(notRetried)("does not retry %s", (_name, value) => {
    expect(isRetryableGitError(value)).toBe(false);
  });

  it("only looks at the first 8 KiB of the message", () => {
    const filler = "x".repeat(8 * 1024);
    expect(
      isRetryableGitError(new Error(`${filler}${GITLAB_BUSY_FETCH}`)),
    ).toBe(false);
    expect(
      isRetryableGitError(new Error(`${GITLAB_BUSY_FETCH}${filler}`)),
    ).toBe(true);
    expect(isRetryableGitError(new Error(filler.repeat(2)))).toBe(false);
  });
});

describe("fetchCorpus", () => {
  let tmp = "";
  let sourceDir = "";
  let cacheDir = "";
  let commit1 = "";
  let commit2 = "";

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "tulis-fetch-"));
    sourceDir = join(tmp, "source");
    cacheDir = join(tmp, "cache");
    mkdirSync(sourceDir);
    mkdirSync(cacheDir);
    git(sourceDir, "init", "--quiet", "--initial-branch=main");
    git(sourceDir, "config", "uploadpack.allowFilter", "true");
    mkdirSync(join(sourceDir, "docs"));
    mkdirSync(join(sourceDir, "other"));
    writeFileSync(join(sourceDir, "docs", "a.md"), "one");
    writeFileSync(join(sourceDir, "other", "b.md"), "other");
    commit1 = commitAll(sourceDir, "one");
    writeFileSync(join(sourceDir, "docs", "a.md"), "two");
    commit2 = commitAll(sourceDir, "two");
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  function corpus(overrides: Partial<Corpus> = {}): Corpus {
    return {
      name: "sample",
      url: pathToFileURL(sourceDir).href,
      branch: "main",
      commit: commit1,
      docsPath: "docs",
      ...overrides,
    };
  }

  const fileRunner = createGitRunner({ allowedProtocols: ["file"] });

  function recordingRunner(calls: string[][]): GitRunner {
    return (args, cwd, timeoutMs) => {
      calls.push([...args]);
      return fileRunner(args, cwd, timeoutMs);
    };
  }

  it("downloads only the docs folder at the pinned commit", async () => {
    const outcome = await fetchCorpus(corpus(), cacheDir, fileRunner);
    const repoDir = join(cacheDir, "sample");
    expect(outcome).toBe("fetched");
    expect(git(repoDir, "rev-parse", "HEAD")).toBe(commit1);
    expect(readFileSync(join(repoDir, "docs", "a.md"), "utf8").trim()).toBe(
      "one",
    );
    expect(existsSync(join(repoDir, "other", "b.md"))).toBe(false);
    expect(git(repoDir, "rev-parse", "refs/heads/main")).toBe(commit1);
    expect(git(repoDir, "rev-parse", "refs/remotes/origin/main")).toBe(commit1);
  });

  it("does nothing on a second run", async () => {
    await fetchCorpus(corpus(), cacheDir, fileRunner);
    const calls: string[][] = [];
    const outcome = await fetchCorpus(
      corpus(),
      cacheDir,
      recordingRunner(calls),
    );
    expect(outcome).toBe("up-to-date");
    const subcommands = calls.map((args) => args[0]);
    expect(subcommands).not.toContain("fetch");
    expect(subcommands).not.toContain("checkout");
  });

  it("moves to a new pinned commit", async () => {
    await fetchCorpus(corpus(), cacheDir, fileRunner);
    const outcome = await fetchCorpus(
      corpus({ commit: commit2 }),
      cacheDir,
      fileRunner,
    );
    expect(outcome).toBe("fetched");
    const repoDir = join(cacheDir, "sample");
    expect(git(repoDir, "rev-parse", "HEAD")).toBe(commit2);
    expect(readFileSync(join(repoDir, "docs", "a.md"), "utf8").trim()).toBe(
      "two",
    );
  });

  it("re-checks out when the docs path changes", async () => {
    await fetchCorpus(corpus(), cacheDir, fileRunner);
    const outcome = await fetchCorpus(
      corpus({ docsPath: "other" }),
      cacheDir,
      fileRunner,
    );
    expect(outcome).toBe("fetched");
    const repoDir = join(cacheDir, "sample");
    expect(readFileSync(join(repoDir, "other", "b.md"), "utf8").trim()).toBe(
      "other",
    );
  });

  it("logs fetched lines, then already-at lines", async () => {
    const corpora = [corpus({ name: "first" }), corpus({ name: "second" })];
    const short = commit1.slice(0, 7);

    const firstLog: string[] = [];
    await fetchAllCorpora(corpora, cacheDir, fileRunner, (line) =>
      firstLog.push(line),
    );
    expect(firstLog).toEqual([
      `first: fetching ${short}, docs only (docs)`,
      `first: fetched ${short}`,
      `second: fetching ${short}, docs only (docs)`,
      `second: fetched ${short}`,
    ]);

    const secondLog: string[] = [];
    await fetchAllCorpora(corpora, cacheDir, fileRunner, (line) =>
      secondLog.push(line),
    );
    expect(secondLog).toEqual([
      `first: already at ${short}`,
      `second: already at ${short}`,
    ]);
  });

  it("refuses a folder that is not a git repository", async () => {
    const repoDir = join(cacheDir, "sample");
    mkdirSync(repoDir);
    writeFileSync(join(repoDir, "keep.txt"), "keep");
    await expect(fetchCorpus(corpus(), cacheDir, fileRunner)).rejects.toThrow(
      /not a git repository/,
    );
    expect(readdirSync(repoDir)).toEqual(["keep.txt"]);
    expect(readFileSync(join(repoDir, "keep.txt"), "utf8")).toBe("keep");
  });

  it("never follows a symbolic link at the corpus path", async () => {
    const target = join(tmp, "target");
    mkdirSync(target);
    symlinkSync(target, join(cacheDir, "sample"), "junction");
    await expect(fetchCorpus(corpus(), cacheDir, fileRunner)).rejects.toThrow(
      /symbolic link/,
    );
    expect(readdirSync(target)).toEqual([]);
  });

  it("refuses a file:// source with the default runner", async () => {
    await expect(
      fetchCorpus(corpus(), cacheDir, createGitRunner()),
    ).rejects.toThrow(/not allowed/i);
  });

  describe("retries", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    /** Fails the first calls of one git subcommand, runs everything else for real. */
    function flakyRunner(
      step: string,
      failures: readonly string[],
      calls: string[] = [],
    ): GitRunner {
      let seen = 0;
      return (args, cwd, timeoutMs) => {
        calls.push(args[0] ?? "");
        if (args[0] === step) {
          const message = failures[seen];
          seen += 1;
          if (message !== undefined) {
            return Promise.reject(new Error(message));
          }
        }
        return fileRunner(args, cwd, timeoutMs);
      };
    }

    function recordingPolicy(waits: number[]): RetryPolicy {
      return {
        waitsMs: DEFAULT_RETRY_POLICY.waitsMs,
        sleep: (ms) => {
          waits.push(ms);
          return Promise.resolve();
        },
      };
    }

    function countOf(calls: readonly string[], step: string): number {
      return calls.filter((call) => call === step).length;
    }

    it("tries 4 times, waiting 1, 2 and 4 minutes", () => {
      expect(DEFAULT_RETRY_POLICY.waitsMs).toEqual([60_000, 120_000, 240_000]);
    });

    it("retries a busy fetch twice, then succeeds", async () => {
      const calls: string[] = [];
      const waits: number[] = [];
      const log: string[] = [];
      const runner = flakyRunner(
        "fetch",
        [GITLAB_BUSY_FETCH, GITLAB_BUSY_FETCH],
        calls,
      );
      await fetchAllCorpora(
        [corpus()],
        cacheDir,
        runner,
        (line) => log.push(line),
        recordingPolicy(waits),
      );
      const short = commit1.slice(0, 7);
      expect(log).toEqual([
        `sample: fetching ${short}, docs only (docs)`,
        "sample: the server was busy or refused the download. Trying again in 1 minute (try 2 of 4).",
        "sample: the server was busy or refused the download. Trying again in 2 minutes (try 3 of 4).",
        `sample: fetched ${short}`,
      ]);
      expect(waits).toEqual([60_000, 120_000]);
      expect(countOf(calls, "fetch")).toBe(3);
      expect(git(join(cacheDir, "sample"), "rev-parse", "HEAD")).toBe(commit1);
    });

    it("retries a busy checkout once, then succeeds", async () => {
      const calls: string[] = [];
      const waits: number[] = [];
      const notices: RetryNotice[] = [];
      const outcome = await fetchCorpus(
        corpus(),
        cacheDir,
        flakyRunner("checkout", [GITLAB_BUSY_CHECKOUT], calls),
        {
          onRetry: (notice) => notices.push(notice),
          retry: recordingPolicy(waits),
        },
      );
      expect(outcome).toBe("fetched");
      expect(notices).toEqual([
        { step: "checkout", nextTry: 2, tries: 4, waitMs: 60_000 },
      ]);
      expect(waits).toEqual([60_000]);
      expect(countOf(calls, "fetch")).toBe(1);
      expect(countOf(calls, "checkout")).toBe(2);
      expect(git(join(cacheDir, "sample"), "rev-parse", "HEAD")).toBe(commit1);
    });

    it("does not start the second try before a minute has passed", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const calls: string[] = [];
      const log: string[] = [];
      const runner = flakyRunner(
        "fetch",
        [GITLAB_BUSY_FETCH, GITLAB_BUSY_FETCH],
        calls,
      );
      const done = fetchAllCorpora([corpus()], cacheDir, runner, (line) =>
        log.push(line),
      );
      await until(() => log.length === 2);
      expect(countOf(calls, "fetch")).toBe(1);
      await vi.advanceTimersByTimeAsync(59_999);
      await settle();
      expect(countOf(calls, "fetch")).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await until(() => log.length === 3);
      expect(countOf(calls, "fetch")).toBe(2);
      await vi.advanceTimersByTimeAsync(119_999);
      await settle();
      expect(countOf(calls, "fetch")).toBe(2);
      await vi.advanceTimersByTimeAsync(1);
      await done;
      expect(countOf(calls, "fetch")).toBe(3);
      expect(log.filter((line) => line.includes("Trying again"))).toEqual([
        "sample: the server was busy or refused the download. Trying again in 1 minute (try 2 of 4).",
        "sample: the server was busy or refused the download. Trying again in 2 minutes (try 3 of 4).",
      ]);
      expect(git(join(cacheDir, "sample"), "rev-parse", "HEAD")).toBe(commit1);
    });

    it("gives up after 4 tries and keeps git's message", async () => {
      const calls: string[] = [];
      const waits: number[] = [];
      const log: string[] = [];
      const runner = flakyRunner(
        "fetch",
        Array(10).fill(GITLAB_BUSY_FETCH),
        calls,
      );
      const error: unknown = await fetchAllCorpora(
        [corpus()],
        cacheDir,
        runner,
        (line) => log.push(line),
        recordingPolicy(waits),
      ).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(Error);
      expect(errorOf(error).message).toBe(
        `${GITLAB_BUSY_FETCH} (gave up after 4 tries)`,
      );
      expect(errorOf(error).cause).toEqual(new Error(GITLAB_BUSY_FETCH));
      expect(countOf(calls, "fetch")).toBe(4);
      expect(waits).toEqual([60_000, 120_000, 240_000]);
      expect(waits.reduce((sum, ms) => sum + ms, 0)).toBe(7 * 60_000);
      expect(log.filter((line) => line.includes("Trying again"))).toHaveLength(
        3,
      );
      expect(calls).not.toContain("checkout");
    });

    it("does not retry a commit the server does not have", async () => {
      const calls: string[] = [];
      const waits: number[] = [];
      const message =
        "git fetch failed in /x: fatal: remote error: upload-pack: not our ref abc";
      const notices: RetryNotice[] = [];
      const error: unknown = await fetchCorpus(
        corpus(),
        cacheDir,
        flakyRunner("fetch", [message, message], calls),
        {
          onRetry: (notice) => notices.push(notice),
          retry: recordingPolicy(waits),
        },
      ).catch((caught: unknown) => caught);
      expect(error).toEqual(new Error(message));
      expect(errorOf(error).message).toBe(message);
      expect(countOf(calls, "fetch")).toBe(1);
      expect(waits).toEqual([]);
      expect(notices).toEqual([]);
    });

    it("throws a later non-retryable error unchanged", async () => {
      const waits: number[] = [];
      const other = "git fetch failed in /x: fatal: not our ref abc";
      const error: unknown = await fetchCorpus(
        corpus(),
        cacheDir,
        flakyRunner("fetch", [GITLAB_BUSY_FETCH, other]),
        { retry: recordingPolicy(waits) },
      ).catch((caught: unknown) => caught);
      expect(errorOf(error).message).toBe(other);
      expect(waits).toEqual([60_000]);
    });

    it.each(["init", "remote", "sparse-checkout", "update-ref"])(
      "does not retry the local step %s",
      async (step) => {
        const calls: string[] = [];
        const waits: number[] = [];
        const message = `git ${step} failed in /x: ${GITLAB_BUSY_FETCH}`;
        const error: unknown = await fetchCorpus(
          corpus(),
          cacheDir,
          flakyRunner(step, [message, message, message], calls),
          { retry: recordingPolicy(waits) },
        ).catch((caught: unknown) => caught);
        expect(errorOf(error).message).toBe(message);
        expect(countOf(calls, step)).toBe(1);
        expect(waits).toEqual([]);
      },
    );

    it("does not retry a head mismatch", async () => {
      const calls: string[] = [];
      const waits: number[] = [];
      const runner: GitRunner = (args, cwd, timeoutMs) => {
        calls.push(args[0] ?? "");
        if (args[0] === "rev-parse" && args[1] === "HEAD") {
          return Promise.resolve(`${commit2}\n`);
        }
        return fileRunner(args, cwd, timeoutMs);
      };
      await expect(
        fetchCorpus(corpus(), cacheDir, runner, {
          retry: recordingPolicy(waits),
        }),
      ).rejects.toThrow(/after checkout, expected/);
      expect(countOf(calls, "fetch")).toBe(1);
      expect(countOf(calls, "checkout")).toBe(1);
      expect(waits).toEqual([]);
    });

    it("never retries or sleeps for an up-to-date corpus", async () => {
      await fetchCorpus(corpus(), cacheDir, fileRunner);
      const waits: number[] = [];
      const notices: RetryNotice[] = [];
      const outcome = await fetchCorpus(corpus(), cacheDir, fileRunner, {
        onRetry: (notice) => notices.push(notice),
        retry: recordingPolicy(waits),
      });
      expect(outcome).toBe("up-to-date");
      expect(notices).toEqual([]);
      expect(waits).toEqual([]);
    });
  });
});
