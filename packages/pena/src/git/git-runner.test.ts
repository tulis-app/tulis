import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { cloneTestRepo, createTestRepo, type TestRepo } from "@tulis/testkit";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { findGit, type GitExecutable } from "./find-git.js";
import {
  GIT_COMMANDS,
  GIT_CONFIG_QUERIES,
  GitCommandError,
  buildGitArgs,
  buildStopCommand,
  createGitRunner,
  isGitCommand,
  type GitCommand,
} from "./git-runner.js";

/** A git with this path is played by a Node process that follows a plan. */
const standIn = vi.hoisted(
  (): {
    readonly path: string;
    /** One entry for each run, the last one repeating. */
    plans: {
      /** The outputs that something else keeps open. */
      hold?: ("stdout" | "stderr")[];
      out?: string;
      code?: number;
    }[];
    /** Where each holder of an output notes its number. */
    notes: string;
    /** The arguments of each run. */
    runs: string[][];
    /** Unset, the product's own. */
    graceMs: number | undefined;
  } => ({
    path: "stand-in-git",
    plans: [],
    notes: "",
    runs: [],
    graceMs: undefined,
  }),
);

vi.mock("./output-end.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("./output-end.js")>();
  return {
    ...real,
    watchOutputEnd: (
      ...[child, onEnd]: Parameters<typeof real.watchOutputEnd>
    ) => real.watchOutputEnd(child, onEnd, standIn.graceMs),
    runToWholeOutput: (options: Parameters<typeof real.runToWholeOutput>[0]) =>
      real.runToWholeOutput(
        standIn.graceMs === undefined
          ? options
          : { ...options, graceMs: standIn.graceMs },
      ),
  };
});

vi.mock("node:child_process", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:child_process")>();
  // The program ends at once; a holder is a process of its own that lives on.
  const program = `
    const { hold = [], out = "", code = 0 } = JSON.parse(process.argv[1]);
    if (hold.length > 0) {
      const holder = require("node:child_process").spawn(
        process.execPath, ["-e", "setTimeout(() => {}, 60000)"],
        {
          detached: true,
          stdio: ["ignore", hold.includes("stdout") ? 1 : "ignore",
            hold.includes("stderr") ? 2 : "ignore"],
        },
      );
      holder.unref();
      require("node:fs").appendFileSync(process.argv[2], holder.pid + " ");
    }
    process.stdout.write(out);
    process.stderr.write("said");
    process.exitCode = code;
  `;
  const instead = (args: readonly string[]): string[] => {
    const plan =
      standIn.plans[standIn.runs.length] ?? standIn.plans.at(-1) ?? {};
    standIn.runs.push([...args]);
    return ["-e", program, "--", JSON.stringify(plan), standIn.notes];
  };
  return {
    ...real,
    execFile: (
      file: string,
      args: string[],
      options: object,
      done: (error: Error | null, stdout: string, stderr: string) => void,
    ) =>
      file === standIn.path
        ? real.execFile(process.execPath, instead(args), options, done)
        : real.execFile(file, args, options, done),
    spawn: (file: string, args: string[], options: object) =>
      file === standIn.path
        ? real.spawn(process.execPath, instead(args), options)
        : real.spawn(file, args, options),
  };
});

const HARDENING = [
  "--no-pager",
  "--no-replace-objects",
  "--literal-pathspecs",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "protocol.allow=never",
  "-c",
  "safe.bareRepository=explicit",
  "-c",
  "core.precomposeUnicode=false",
  "-c",
  "diff.relative=false",
  "-c",
  "log.diffMerges=separate",
];

function build(command: GitCommand, args: string[], paths?: string[]) {
  return buildGitArgs(command, args, paths);
}

describe("buildGitArgs", () => {
  it("builds the full list for rev-parse", () => {
    expect(build("rev-parse", ["HEAD"])).toEqual([
      "--no-pager",
      "--no-replace-objects",
      "--literal-pathspecs",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "protocol.allow=never",
      "-c",
      "safe.bareRepository=explicit",
      "-c",
      "core.precomposeUnicode=false",
      "-c",
      "diff.relative=false",
      "-c",
      "log.diffMerges=separate",
      "rev-parse",
      "HEAD",
    ]);
  });

  it("adds the fixed diff and log flags only to the commands they fit", () => {
    const diff = ["--no-ext-diff", "--no-textconv", "--ignore-submodules=none"];
    const log = [
      "--no-show-signature",
      "--root",
      "-O/dev/null",
      "--encoding=UTF-8",
    ];
    for (const command of GIT_COMMANDS) {
      const args =
        command === "config"
          ? [...GIT_CONFIG_QUERIES.partialCloneExtension]
          : ["x"];
      const added = [
        ...(["diff-tree", "log", "show"].includes(command) ? diff : []),
        ...(["log", "show"].includes(command) ? log : []),
      ];
      expect(build(command, args)).toEqual([
        ...HARDENING,
        command,
        ...added,
        ...args,
      ]);
    }
  });

  it("starts with the hardening items for every command", () => {
    for (const command of GIT_COMMANDS) {
      const args =
        command === "config"
          ? [...GIT_CONFIG_QUERIES.partialCloneExtension]
          : [];
      expect(build(command, args).slice(0, HARDENING.length)).toEqual(
        HARDENING,
      );
    }
  });

  it("adds --literal-pathspecs before the command for every command", () => {
    for (const command of GIT_COMMANDS) {
      const args =
        command === "config"
          ? [...GIT_CONFIG_QUERIES.partialCloneExtension]
          : [];
      const result = build(command, args);
      const flagIndex = result.indexOf("--literal-pathspecs");
      expect(flagIndex).toBeGreaterThanOrEqual(0);
      expect(flagIndex).toBeLessThan(result.indexOf(command));
    }
  });

  it("puts paths after a single -- at the end", () => {
    const result = build("ls-tree", ["HEAD"], ["a.md", "--output=x.md"]);
    expect(result.filter((arg) => arg === "--")).toHaveLength(1);
    expect(result.slice(-3)).toEqual(["--", "a.md", "--output=x.md"]);
  });

  it("adds no -- for empty paths", () => {
    expect(build("ls-tree", ["HEAD"], [])).not.toContain("--");
  });

  it("throws for -- in args", () => {
    expect(() => build("log", ["--"])).toThrow(
      'Pass file paths in "paths", not after "--" in args',
    );
  });

  it("throws for NUL in an arg or a path", () => {
    expect(() => build("log", ["a\0b"])).toThrow(
      "Git arguments must not contain NUL characters",
    );
    expect(() => build("log", [], ["a\0b"])).toThrow(
      "Git arguments must not contain NUL characters",
    );
  });

  it("recognises git commands", () => {
    expect(isGitCommand("push")).toBe(false);
    expect(isGitCommand("log")).toBe(true);
  });

  it("throws at runtime for an unknown command", () => {
    expect(() => {
      Reflect.apply(buildGitArgs, undefined, ["push", []]);
    }).toThrow('Unknown git command "push"');
  });
});

const CONFIG_REFUSED =
  "git config is allowed only for Tulis's fixed read-only lookups";

describe("buildGitArgs config", () => {
  it("accepts each fixed query and keeps it unchanged", () => {
    for (const query of Object.values(GIT_CONFIG_QUERIES)) {
      const result = build("config", [...query]);
      expect(result.slice(result.indexOf("config") + 1)).toEqual([...query]);
      expect(result).not.toContain("--no-ext-diff");
      expect(result).not.toContain("--no-textconv");
    }
  });

  it("refuses every other form with a message that hides the arguments", () => {
    const [ext, remotes] = [
      GIT_CONFIG_QUERIES.partialCloneExtension,
      GIT_CONFIG_QUERIES.promisorRemotes,
    ];
    const refused: string[][] = [
      [],
      ["extensions.partialclone", "evil"],
      ["--get", "extensions.partialclone"],
      ["-z", "--get", "core.secretkey"],
      ["-z", "--get", "extensions.partialclone", "extra"],
      [...ext, "--unset"],
      ["--unset", "extensions.partialclone"],
      ["--add", "extensions.partialclone", "evil"],
      ["--replace-all", "extensions.partialclone", "evil"],
      ["--edit"],
      ["--file", "evil.cfg", "--get", "extensions.partialclone"],
      ["--global", ...ext],
      ["--system", ...remotes],
      [...remotes].reverse(),
      [...remotes.slice(0, 3)],
      ["-z", "--get", "EXTENSIONS.PARTIALCLONE"],
      ["-z", "--get", "user.email"],
      ["-z", "--get", "user.name", "extra"],
      ["-z", "--get", "user.name.x"],
      ["-z", "--get", "user.nam"],
      ["-z", "--get", "USER.NAME"],
      ["--get", "user.name"],
      ["-z", "user.name"],
      ["-z", "--get-all", "user.name"],
      ["-z", "--global", "--get", "user.name"],
      [...GIT_CONFIG_QUERIES.userName, "--unset"],
      ["user.name", "-z", "--get"],
    ];
    for (const args of refused) {
      expect(() => build("config", args)).toThrow(CONFIG_REFUSED);
      try {
        build("config", args);
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
        const message = error instanceof Error ? error.message : "";
        expect(message).toBe(CONFIG_REFUSED);
        expect(message).not.toContain("evil");
        expect(message).not.toContain("secretkey");
      }
    }
  });

  it("accepts the user name lookup with exactly its arguments", () => {
    const result = build("config", ["-z", "--get", "user.name"]);
    expect(result.slice(result.indexOf("config") + 1)).toEqual([
      "-z",
      "--get",
      "user.name",
    ]);
  });

  it("refuses a fixed query when paths are given", () => {
    expect(() =>
      build("config", [...GIT_CONFIG_QUERIES.partialCloneExtension], ["a.md"]),
    ).toThrow(CONFIG_REFUSED);
  });
});

describe("buildStopCommand", () => {
  const args = ["/PID", "1234", "/T", "/F"];

  it("uses taskkill under SystemRoot on win32", () => {
    expect(
      buildStopCommand(1234, "win32", { SystemRoot: "C:\\Windows" }),
    ).toEqual({ file: "C:\\Windows\\System32\\taskkill.exe", args });
  });

  it("matches the SystemRoot key case-insensitively", () => {
    expect(buildStopCommand(1234, "win32", { SYSTEMROOT: "D:\\Win" })).toEqual({
      file: "D:\\Win\\System32\\taskkill.exe",
      args,
    });
  });

  it("falls back to C:\\Windows for a missing, empty or relative root", () => {
    const expected = {
      file: "C:\\Windows\\System32\\taskkill.exe",
      args,
    };
    expect(buildStopCommand(1234, "win32", {})).toEqual(expected);
    expect(buildStopCommand(1234, "win32", { SystemRoot: "" })).toEqual(
      expected,
    );
    expect(buildStopCommand(1234, "win32", { SystemRoot: "Windows" })).toEqual(
      expected,
    );
  });

  it("returns undefined on other platforms", () => {
    expect(buildStopCommand(1234, "linux", {})).toBeUndefined();
    expect(buildStopCommand(1234, "darwin", {})).toBeUndefined();
  });
});

describe("createGitRunner", () => {
  it("throws for a relative repoDir", () => {
    const git: GitExecutable = {
      path: "git",
      version: { major: 2, minor: 50, patch: 0 },
    };
    expect(() => createGitRunner(git, "relative/dir")).toThrow();
  });
});

describe("GitRunner.run", () => {
  let git: GitExecutable;
  let repo: TestRepo | undefined;
  let extraRepos: TestRepo[] = [];

  beforeAll(async () => {
    git = await findGit();
  });

  afterEach(() => {
    repo?.cleanup();
    repo = undefined;
    for (const extra of extraRepos) {
      extra.cleanup();
    }
    extraRepos = [];
  });

  async function setup(): Promise<{
    runner: ReturnType<typeof createGitRunner>;
    sha: string;
  }> {
    repo = await createTestRepo();
    const sha = await repo.commit({
      message: "first",
      files: { "a.md": "hello\n" },
    });
    return { runner: createGitRunner(git, repo.dir), sha };
  }

  async function failureOf(promise: Promise<string>): Promise<GitCommandError> {
    try {
      await promise;
    } catch (error) {
      if (error instanceof GitCommandError) {
        return error;
      }
      throw error;
    }
    throw new Error("Expected the command to fail");
  }

  it("rev-parse HEAD returns the commit SHA", async () => {
    const { runner, sha } = await setup();
    expect((await runner.run("rev-parse", ["HEAD"])).trim()).toBe(sha);
  });

  it("ls-tree lists a path given in paths", async () => {
    const { runner } = await setup();
    const out = await runner.run("ls-tree", ["--name-only", "HEAD"], {
      paths: ["a.md"],
    });
    expect(out.trim()).toBe("a.md");
  });

  it("reports a non-zero exit", async () => {
    const { runner } = await setup();
    const error = await failureOf(
      runner.run("rev-parse", ["--verify", "--quiet", "refs/heads/missing"]),
    );
    expect(error.failure).toBe("exit");
    expect(error.exitCode).toBe(1);
    expect(error.name).toBe("GitCommandError");
    expect(
      error.message.startsWith("git rev-parse failed with exit code 1"),
    ).toBe(true);
  });

  it("includes cleaned stderr for show of a missing file", async () => {
    const { runner } = await setup();
    const error = await failureOf(runner.run("show", ["HEAD:missing.md"]));
    expect(error.failure).toBe("exit");
    expect(error.stderr).not.toBe("");
    expect(error.message.startsWith("git show failed")).toBe(true);
  });

  it("stops a command that runs too long", async () => {
    const { runner } = await setup();
    const error = await failureOf(
      runner.run("cat-file", ["--batch"], { timeoutMs: 500 }),
    );
    expect(error.failure).toBe("timeout");
    expect(error.message).toBe(
      "git cat-file took longer than 500 ms and was stopped.",
    );
    // The whole git process tree must be gone, or Windows keeps the folder locked.
    expect(() => {
      repo?.cleanup();
    }).not.toThrow();
    expect(existsSync(runner.repoDir)).toBe(false);
  });

  it("stops a command with too much output", async () => {
    const { runner } = await setup();
    const error = await failureOf(
      runner.run("log", ["--format=%H%n%H%n%H"], { maxOutputBytes: 10 }),
    );
    expect(error.failure).toBe("output-too-large");
  });

  it("reports a git program that cannot start", async () => {
    const { runner } = await setup();
    const missing = createGitRunner(
      {
        path: join(tmpdir(), `no-such-git-${randomUUID()}`),
        version: { major: 2, minor: 50, patch: 0 },
      },
      runner.repoDir,
    );
    const error = await failureOf(missing.run("rev-parse", ["HEAD"]));
    expect(error.failure).toBe("spawn");
  });

  it("rejects bad limits before running", async () => {
    const { runner } = await setup();
    await expect(
      runner.run("rev-parse", ["HEAD"], { timeoutMs: 0 }),
    ).rejects.toThrow("timeoutMs must be an integer of 1 or more");
    await expect(
      runner.run("rev-parse", ["HEAD"], { maxOutputBytes: 1.5 }),
    ).rejects.toThrow("maxOutputBytes must be an integer of 1 or more");
    await expect(runner.run("log", ["--"])).rejects.toThrow(
      'Pass file paths in "paths", not after "--" in args',
    );
  });

  it("refuses a config write before starting git", async () => {
    const { runner } = await setup();
    const args = ["extensions.partialclone", "evil"];
    expect(() => build("config", args)).toThrow(CONFIG_REFUSED);
    await expect(runner.run("config", args)).rejects.toThrow(CONFIG_REFUSED);
    expect(() => runner.start("config", args)).toThrow(CONFIG_REFUSED);
    expect(
      await repo
        ?.git(["config", "--get", "extensions.partialclone"])
        .catch(() => ""),
    ).toBe("");
  });

  it("config lookups fail with exit 1 in a normal repo", async () => {
    const { runner } = await setup();
    // The user name lookup is left out: it answers from the machine's own git
    // config, so it is tested with an empty HOME in writer-name.test.ts.
    const queries = [
      GIT_CONFIG_QUERIES.partialCloneExtension,
      GIT_CONFIG_QUERIES.promisorRemotes,
    ];
    for (const query of queries) {
      const error = await failureOf(runner.run("config", [...query]));
      expect(error.failure).toBe("exit");
      expect(error.exitCode).toBe(1);
    }
  });

  it("config lookups find a partial clone", async () => {
    await setup();
    if (repo === undefined) {
      throw new Error("no repo");
    }
    const clone = await cloneTestRepo(repo, { partial: true });
    extraRepos.push(clone);
    const cloneRunner = createGitRunner(git, clone.dir);
    // Modern git marks a partial clone with the promisor setting only.
    const extension = await failureOf(
      cloneRunner.run("config", [...GIT_CONFIG_QUERIES.partialCloneExtension]),
    );
    expect(extension.exitCode).toBe(1);
    const remotes = await cloneRunner.run("config", [
      ...GIT_CONFIG_QUERIES.promisorRemotes,
    ]);
    expect(remotes).toContain("remote.origin.promisor");
    expect(remotes).toContain("true");
  });

  it("config reads extensions.partialclone when it is set", async () => {
    const { runner } = await setup();
    await repo?.git(["config", "extensions.partialclone", "origin"]);
    expect(
      await runner.run("config", [...GIT_CONFIG_QUERIES.partialCloneExtension]),
    ).toContain("origin");
  });
});

describe("a git whose output does not end", () => {
  let folder: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "tulis-held-"));
    standIn.notes = join(folder, "holders");
    standIn.runs = [];
  });

  afterEach(() => {
    standIn.graceMs = undefined;
    if (existsSync(standIn.notes)) {
      for (const pid of readFileSync(standIn.notes, "utf8").trim().split(" ")) {
        try {
          process.kill(Number(pid));
        } catch {
          // It has ended already.
        }
      }
    }
    rmSync(folder, { recursive: true, force: true });
  });

  /** A runner that waits only a short while for output after the exit. */
  function runnerWith(graceMs = 300): ReturnType<typeof createGitRunner> {
    const git: GitExecutable = {
      path: standIn.path,
      version: { major: 2, minor: 50, patch: 0 },
    };
    standIn.graceMs = graceMs;
    return createGitRunner(git, tmpdir());
  }

  async function failureOf(promise: Promise<string>): Promise<GitCommandError> {
    const error: unknown = await promise.then(
      (out) => new Error(`Gave ${out}`),
      (rejected: unknown) => rejected,
    );
    if (error instanceof GitCommandError) return error;
    throw error;
  }

  it.each(["stdout", "stderr"] as const)(
    "runs again when %s is held, and gives the whole answer",
    async (name) => {
      standIn.plans = [{ hold: [name], out: "part" }, { out: "whole" }];
      expect(await runnerWith().run("rev-parse", ["HEAD"])).toBe("whole");
      const args = buildGitArgs("rev-parse", ["HEAD"]);
      expect(standIn.runs).toEqual([args, args]);
    },
  );

  it.each([0, 1])(
    "gives up after three tries with exit code %i, never the part",
    async (code) => {
      standIn.plans = [{ hold: ["stdout"], out: "part", code }];
      const error = await failureOf(runnerWith().run("rev-parse", ["HEAD"]));
      expect(error.failure).toBe("timeout");
      expect(error.message).toBe(
        "git rev-parse did not finish sending its output.",
      );
      expect(standIn.runs).toHaveLength(3);
    },
  );

  it("counts the time limit over all the tries", async () => {
    standIn.plans = [{ hold: ["stdout"] }];
    const error = await failureOf(
      runnerWith(600).run("rev-parse", ["HEAD"], { timeoutMs: 900 }),
    );
    expect(error.failure).toBe("timeout");
    expect(error.message).toBe(
      "git rev-parse took longer than 900 ms and was stopped.",
    );
    expect(standIn.runs.length).toBeLessThan(3);
  });

  it("resolves exited soon after stop() when the output is held", async () => {
    standIn.plans = [{ hold: ["stdout"] }];
    // Without the stop it would take 4 seconds.
    const proc = runnerWith(4000).start("rev-parse", ["HEAD"]);
    await vi.waitFor(() => {
      expect(readFileSync(standIn.notes, "utf8")).not.toBe("");
    });
    const before = performance.now();
    proc.stop();
    proc.stop();
    expect((await proc.exited).exitCode).toBeNull();
    expect(performance.now() - before).toBeLessThan(3500);
  });

  it("keeps a failing exit that was heard in full", async () => {
    standIn.plans = [{ code: 1 }];
    const error = await failureOf(runnerWith().run("rev-parse", ["HEAD"]));
    expect(error.failure).toBe("exit");
    expect(error.exitCode).toBe(1);
    expect(standIn.runs).toHaveLength(1);
  });

  it.each([
    [[], 0, 0],
    [[], 3, 3],
    [["stdout"], 0, null],
    [["stderr"], 0, null],
    [["stdout"], 1, null],
  ] as const)(
    "start(): with %j held after exit code %i, gives %j",
    async (hold, code, exitCode) => {
      standIn.plans = [{ hold: [...hold], code, out: "part" }];
      const proc = runnerWith().start("rev-parse", ["HEAD"]);
      let out = "";
      proc.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
      expect(await proc.exited).toEqual({
        exitCode,
        signal: null,
        stderr: "said",
      });
      expect(out).toBe("part");
      expect(standIn.runs).toHaveLength(1);
    },
  );
});
