import { execFile } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import {
  createGitRunner,
  DEFAULT_CONFIG,
  detectCloneKind,
  detectSetup,
  diffTrees,
  findCacheLocation,
  findGit,
  findMergeBase,
  findRepoRoot,
  isPartialClone,
  isShallowRepository,
  listTree,
  openBlobReader,
  readCommitDate,
  readFileAtCommit,
  readGitUserName,
  readLastChangedDates,
  resolveBaseCommit,
  resolveHead,
  resolveProdRef,
  runHistoryPass,
  type GitRunner,
} from "@tulis/pena";
import {
  cloneTestRepo,
  createTestRepo,
  isGitAtLeast,
  type TestRepo,
} from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { notGitRepoMessage } from "./messages.js";
import { runCli } from "./run-cli.js";
import { PLAIN_STYLE } from "./style.js";
import { capture, FIX_PAGE, repoForFix } from "./test-support.js";

// The planted programs are shell scripts, which git for Windows and Windows
// itself don't start the way the other systems do.
const isWindows = process.platform === "win32";
const TIMEOUT = 120_000;

/** Folders of one test group: the planted programs and the marks they leave. */
interface Traps {
  readonly folder: string;
  readonly bin: string;
  readonly marks: string;
  /** No user settings, and the planted remote helper on PATH. */
  readonly env: NodeJS.ProcessEnv;
}

function makeTraps(): Traps {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "tulis-traps-")));
  const bin = join(folder, "bin");
  const marks = join(folder, "marks");
  const home = join(folder, "home");
  for (const path of [bin, marks, home]) {
    mkdirSync(path);
  }
  const env: NodeJS.ProcessEnv = {
    PATH: `${bin}${delimiter}${process.env["PATH"] ?? ""}`,
    HOME: home,
    XDG_CONFIG_HOME: home,
  };
  return { folder, bin, marks, env };
}

function script(marks: string, name: string): string {
  return `#!/bin/sh\n: > "${join(marks, name)}"\nexit 0\n`;
}

/**
 * Writes a program that leaves the mark `name` when anything starts it. Its
 * file name keeps only characters that a shell passes through unchanged.
 */
function program(traps: Traps, name: string, fileName = name): string {
  const path = join(traps.bin, fileName.replace(/[^A-Za-z0-9.-]/g, "_"));
  writeFileSync(path, script(traps.marks, name));
  chmodSync(path, 0o755);
  return path;
}

function marksLeft(traps: Traps): string[] {
  return readdirSync(traps.marks).sort();
}

function clearMarks(traps: Traps): void {
  for (const name of readdirSync(traps.marks)) {
    rmSync(join(traps.marks, name));
  }
}

/** Git with none of Tulis's protection. Failures are fine: only marks count. */
function plainGit(
  traps: Traps,
  cwd: string,
  args: readonly string[],
): Promise<void> {
  const env = { ...traps.env, GIT_CONFIG_NOSYSTEM: "1" };
  return new Promise((done) => {
    const child = execFile("git", [...args], { cwd, env }, () => {
      done();
    });
    child.stdin?.end();
  });
}

interface Ids {
  /** The commit that last changed the files with drivers. */
  readonly drivers: string;
  readonly merge: string;
  readonly side: string;
  readonly x509: string;
  readonly ssh: string;
  /** The tip of main, signed with a PGP header. */
  readonly pgp: string;
  /** A file of the tip whose content is not on this computer. */
  readonly missing: string;
}

/** Adds a signature header to the tip commit, which makes git want to check it. */
async function signTip(repo: TestRepo, label: string): Promise<string> {
  const [head = "", ...message] = (
    await repo.git(["cat-file", "commit", "HEAD"])
  ).split("\n\n");
  const signature = `gpgsig -----BEGIN ${label}-----\n \n abcd\n -----END ${label}-----`;
  const file = join(repo.dir, ".git", "signed-commit");
  writeFileSync(file, `${head}\n${signature}\n\n${message.join("\n\n")}`);
  const id = (
    await repo.git([
      "hash-object",
      "-t",
      "commit",
      "-w",
      "--literally",
      "--",
      file,
    ])
  ).trim();
  await repo.git(["update-ref", "HEAD", id]);
  return id;
}

const DRIVERS = [
  "textconv",
  "command",
  "external",
  "smudge",
  "clean",
  "process",
  "merge",
];

function driverFiles(text: string): Record<string, string> {
  return Object.fromEntries(
    DRIVERS.map((name) => [
      `docs/drivers/${name}.md`,
      `# ${name}\n\n${text}\n`,
    ]),
  );
}

/**
 * The docs repo of the fix command, plus on main: files named in
 * .gitattributes, a merge, three commits with signature headers and one file
 * whose content is gone, as in a partial clone.
 */
async function buildHistory(): Promise<{ repo: TestRepo; ids: Ids }> {
  const repo = await repoForFix();
  await repo.checkout("main");
  const attributes = [
    "docs/drivers/textconv.md diff=conv",
    "docs/drivers/command.md diff=cmd",
    "docs/drivers/smudge.md filter=smudge",
    "docs/drivers/clean.md filter=clean",
    "docs/drivers/process.md filter=process",
    "docs/drivers/merge.md merge=probe",
  ];
  await repo.commit({
    message: "driver files",
    files: {
      ".gitattributes": `${attributes.join("\n")}\n`,
      "docs/missing.md": "# Missing\n\nNot downloaded.\n",
      ...driverFiles("First."),
    },
  });
  const drivers = await repo.commit({
    message: "change driver files",
    files: driverFiles("Second."),
  });
  await repo.createBranch("side");
  await repo.checkout("side");
  const side = await repo.commit({
    message: "side",
    files: driverFiles("Side."),
  });
  await repo.checkout("main");
  await repo.commit({ message: "main", files: driverFiles("Main.") });
  await repo.git(["merge", "-q", "--no-commit", "-X", "ours", "side"]);
  const merge = await repo.commit({ message: "merge side" });
  const signed = async (label: string): Promise<void> => {
    await repo.commit({
      message: label,
      files: { "docs/guides/guide-8.md": `# Guide\n\n${label}\n` },
    });
  };
  await signed("SIGNED MESSAGE");
  const x509 = await signTip(repo, "SIGNED MESSAGE");
  await signed("SSH SIGNATURE");
  const ssh = await signTip(repo, "SSH SIGNATURE");
  await signed("PGP SIGNATURE");
  const pgp = await signTip(repo, "PGP SIGNATURE");
  const missing = (
    await repo.git(["rev-parse", "HEAD:docs/missing.md"])
  ).trim();
  await repo.checkout("work");
  // The work branch holds main's files too, .gitattributes among them.
  await repo.git(["merge", "-q", "--no-edit", "main"]);
  return { repo, ids: { drivers, merge, side, x509, ssh, pgp, missing } };
}

type Config = readonly (readonly [string, string])[];

/** A setting that one of Tulis's eight git commands can act on. */
interface Reachable {
  readonly name: string;
  readonly config: (traps: Traps, mark: string) => Config;
  /** Plain git arguments that start the program. */
  readonly control: (ids: Ids) => readonly string[];
  /** The first git with the plain git feature the control needs. */
  readonly since?: readonly [number, number];
  /** A planted key that would win over this one, unset for the control. */
  readonly rival?: string;
}

/** Fetches the missing content, as git does on its own in a partial clone. */
const readMissing = (ids: Ids): string[] => ["cat-file", "-p", ids.missing];
const showMerge = (ids: Ids): string[] => ["show", "--remerge-diff", ids.merge];
const checkSignature = (id: string): string[] => [
  "log",
  "-1",
  "--format=%H",
  id,
];

function promisor(name: string, url: string): Config {
  return [
    [`remote.${name}.url`, url],
    [`remote.${name}.promisor`, "true"],
  ];
}

/** These need a remote to fetch from, which makes the repo a partial clone. */
const FETCHING: readonly Reachable[] = [
  {
    name: "core.sshCommand",
    config: (traps, mark) => [
      ...promisor("over-ssh", "ssh://host.invalid/repo"),
      ["core.sshCommand", program(traps, mark)],
    ],
    control: readMissing,
  },
  {
    name: "core.gitProxy",
    config: (traps, mark) => [
      ...promisor("over-git", "git://host.invalid/repo"),
      ["core.gitProxy", program(traps, mark)],
    ],
    control: readMissing,
  },
  {
    name: "protocol.ext.allow with an ext:: remote",
    config: (traps, mark) => [
      ...promisor("over-ext", `ext::${program(traps, mark)}`),
      ["protocol.ext.allow", "always"],
    ],
    control: readMissing,
  },
  {
    name: "remote.origin.uploadpack",
    config: (traps, mark) => [
      ...promisor("origin", join(traps.folder, "empty.git")),
      ["remote.origin.uploadpack", program(traps, mark)],
    ],
    control: readMissing,
  },
  {
    name: "remote.<name>.vcs",
    config: (traps, mark) => {
      program(traps, mark, "git-remote-tulisprobe");
      return [
        ...promisor("over-helper", "anything"),
        ["remote.over-helper.vcs", "tulisprobe"],
      ];
    },
    control: readMissing,
  },
];

const LOCAL: readonly Reachable[] = [
  {
    name: "core.fsmonitor",
    config: (traps, mark) => [["core.fsmonitor", program(traps, mark)]],
    control: () => ["rev-parse", ":docs/guides/guide-1.md"],
  },
  {
    name: "diff.external",
    config: (traps, mark) => [["diff.external", program(traps, mark)]],
    control: (ids) => ["show", "--ext-diff", ids.drivers],
  },
  {
    name: "diff.<driver>.textconv",
    config: (traps, mark) => [["diff.conv.textconv", program(traps, mark)]],
    control: () => ["cat-file", "--textconv", "main:docs/drivers/textconv.md"],
  },
  {
    name: "diff.<driver>.command",
    config: (traps, mark) => [["diff.cmd.command", program(traps, mark)]],
    control: (ids) => ["show", "--ext-diff", ids.drivers],
  },
  {
    name: "filter.<name>.smudge",
    config: (traps, mark) => [["filter.smudge.smudge", program(traps, mark)]],
    control: () => ["cat-file", "--filters", "main:docs/drivers/smudge.md"],
  },
  {
    name: "filter.<name>.clean",
    config: (traps, mark) => [
      ["filter.clean.clean", program(traps, mark)],
      ["merge.renormalize", "true"],
    ],
    // git 2.36 is the first with --remerge-diff.
    since: [2, 36],
    control: showMerge,
  },
  {
    name: "filter.<name>.process",
    config: (traps, mark) => [["filter.process.process", program(traps, mark)]],
    control: () => ["cat-file", "--filters", "main:docs/drivers/process.md"],
  },
  {
    name: "merge.<driver>.driver",
    config: (traps, mark) => [["merge.probe.driver", program(traps, mark)]],
    // git 2.36 is the first with --remerge-diff.
    since: [2, 36],
    control: showMerge,
  },
  {
    name: "core.alternateRefsCommand",
    config: (traps, mark) => [
      ["core.alternateRefsCommand", program(traps, mark)],
    ],
    control: () => ["log", "-1", "--alternate-refs"],
  },
  {
    name: "log.showSignature with gpg.program",
    config: (traps, mark) => [
      ["log.showSignature", "true"],
      ["gpg.program", program(traps, mark)],
    ],
    control: (ids) => checkSignature(ids.pgp),
    rival: "gpg.openpgp.program",
  },
  {
    name: "gpg.openpgp.program",
    config: (traps, mark) => [["gpg.openpgp.program", program(traps, mark)]],
    control: (ids) => checkSignature(ids.pgp),
  },
  {
    name: "gpg.x509.program",
    config: (traps, mark) => [["gpg.x509.program", program(traps, mark)]],
    control: (ids) => checkSignature(ids.x509),
  },
  {
    name: "gpg.ssh.program",
    config: (traps, mark) => [
      ["gpg.ssh.program", program(traps, mark)],
      // Git checks an SSH signature only when this file is there.
      ["gpg.ssh.allowedSignersFile", program(traps, "signers")],
    ],
    // git 2.34 is the first that checks SSH signatures.
    since: [2, 34],
    control: (ids) => checkSignature(ids.ssh),
  },
];

const REACHABLE: readonly Reachable[] = [...LOCAL, ...FETCHING];

const HOOKS = [
  "applypatch-msg",
  "pre-applypatch",
  "post-applypatch",
  "pre-commit",
  "pre-merge-commit",
  "prepare-commit-msg",
  "commit-msg",
  "post-commit",
  "pre-rebase",
  "post-checkout",
  "post-merge",
  "pre-push",
  "pre-receive",
  "update",
  "proc-receive",
  "post-receive",
  "post-update",
  "reference-transaction",
  "push-to-checkout",
  "pre-auto-gc",
  "post-rewrite",
  "sendemail-validate",
  "fsmonitor-watchman",
  "p4-changelist",
  "p4-prepare-changelist",
  "p4-post-changelist",
  "p4-pre-submit",
  "post-index-change",
];

/** Settings no run of Tulis's eight git commands starts, even in plain git. */
const UNREACHABLE_KEYS = [
  // Git starts a pager only on a terminal, and Tulis reads git through pipes.
  "core.pager",
  "pager.log",
  "pager.show",
  // Only commands that write, commit, clean up or serve others use these.
  "core.editor",
  "sequence.editor",
  "hook.probe.command",
  "trailer.probe.cmd",
  "trailer.other.command",
  "gc.recentObjectsHook",
  "interactive.diffFilter",
  "gpg.ssh.defaultKeyCommand",
  "tar.probe.command",
  "submodule.probe.update",
  "difftool.probe.cmd",
  "mergetool.probe.cmd",
  "sendemail.sendmailCmd",
  "browser.probe.cmd",
  "man.probe.cmd",
  // Git reads this one from the user's own settings only.
  "uploadpack.packObjectsHook",
  // Asked for only when a server wants a password, over http.
  "core.askPass",
  "credential.helper",
];

/** Git ignores an alias named after one of its own commands. */
const ALIASED = [
  "rev-parse",
  "ls-tree",
  "cat-file",
  "diff-tree",
  "log",
  "show",
  "merge-base",
  "config",
];

/** Values that git runs through a shell need the "!" that says so. */
function unreachableValue(key: string, path: string): string {
  return key.startsWith("submodule.") || key === "credential.helper"
    ? `!${path}`
    : path;
}

function unreachableConfig(traps: Traps): { config: Config; marks: string[] } {
  const hooks = join(traps.folder, "hooks");
  mkdirSync(hooks);
  const marks: string[] = [];
  for (const hook of HOOKS) {
    const name = `hook-${hook}`;
    writeFileSync(join(hooks, hook), script(traps.marks, name));
    chmodSync(join(hooks, hook), 0o755);
    marks.push(name);
  }
  const config: (readonly [string, string])[] = [
    ["core.hooksPath", hooks],
    ["hook.probe.event", "post-index-change"],
    ["hook.probe.event", "reference-transaction"],
  ];
  for (const key of UNREACHABLE_KEYS) {
    marks.push(key);
    config.push([key, unreachableValue(key, program(traps, key))]);
  }
  for (const command of ALIASED) {
    const name = `alias.${command}`;
    marks.push(name);
    config.push([name, `!${program(traps, name)}`]);
  }
  return { config, marks };
}

async function addConfig(repo: TestRepo, config: Config): Promise<void> {
  for (const [key, value] of config) {
    await repo.git(["config", "--add", key, value]);
  }
}

/** Calls every git function of Pena that reads the repo. */
async function readEverything(
  runner: GitRunner,
  ids: Ids,
  history: "read" | "skipped",
): Promise<void> {
  const found = await findRepoRoot(runner);
  expect(found.kind).toBe("found");
  await findCacheLocation(runner);
  const prod = await resolveProdRef(runner, "main");
  expect(prod.commit).toBe(ids.pgp);
  await resolveHead(runner);
  await resolveBaseCommit(runner, "main");
  await findMergeBase(runner, ids.side, ids.pgp);
  await detectCloneKind(runner);
  await isShallowRepository(runner);
  await isPartialClone(runner);
  await readGitUserName(runner);
  await detectSetup(runner);
  const tree = await listTree(runner, ids.pgp);
  const reader = openBlobReader(runner);
  try {
    for (const file of tree.files) {
      await reader.read(file.blobId);
    }
  } finally {
    await reader.close();
  }
  await readFileAtCommit(runner, ids.pgp, "docs/missing.md");
  await readFileAtCommit(runner, ids.pgp, "docs/drivers/process.md");
  await diffTrees(runner, ids.drivers, ids.merge);
  for (const commit of [ids.pgp, ids.ssh, ids.x509, ids.merge]) {
    await readCommitDate(runner, commit);
  }
  await readLastChangedDates(
    runner,
    ids.pgp,
    new Set(["docs/drivers/clean.md", "docs/guides/guide-1.md"]),
    { timeLimitMs: 30_000 },
  );
  // Reads the history of main, with both `git log` reads.
  const pass = await runHistoryPass({
    runner,
    config: DEFAULT_CONFIG,
    groups: [],
    prodCommit: ids.pgp,
  });
  expect(pass.kind).toBe(history);
}

const COMMANDS: readonly (readonly string[])[] = [
  ["init"],
  ["index"],
  ["check", FIX_PAGE],
  ["report"],
  ["variants"],
  ["dismiss", "term.sign-in"],
  ["fix", FIX_PAGE],
];

async function runEveryCommand(traps: Traps, repo: TestRepo): Promise<string> {
  let printed = "";
  for (const args of COMMANDS) {
    const run = capture(repo.dir, { env: traps.env });
    const code = await runCli(args, run.io);
    expect(code, `${args.join(" ")}: ${run.stderr()}`).toBe(0);
    printed += run.stdout() + run.stderr();
  }
  return printed;
}

/** Forgets what earlier runs saved, so the history is read again. */
function forgetSaved(repo: TestRepo): void {
  rmSync(join(repo.dir, ".git", "tulis"), { recursive: true, force: true });
}

describe.skipIf(isWindows)("a repo whose settings name programs", () => {
  let traps: Traps;
  let repo: TestRepo;
  let ids: Ids;
  let unreachable: string[] = [];
  /** .git/config without and with the remotes of a partial clone. */
  let fullClone = "";
  let partialClone = "";

  const configPath = (): string => join(repo.dir, ".git", "config");

  beforeAll(async () => {
    traps = makeTraps();
    ({ repo, ids } = await buildHistory());
    // A repo with no objects: the upload-pack remote and the alternate.
    const emptyRepo = join(traps.folder, "empty.git");
    await repo.git(["init", "-q", "--bare", emptyRepo]);
    writeFileSync(
      join(repo.dir, ".git", "objects", "info", "alternates"),
      `${join(emptyRepo, "objects")}\n`,
    );
    rmSync(
      join(
        repo.dir,
        ".git",
        "objects",
        ids.missing.slice(0, 2),
        ids.missing.slice(2),
      ),
    );

    const planted = unreachableConfig(traps);
    unreachable = planted.marks;
    await addConfig(repo, [["user.name", "Test Writer"], ...planted.config]);
    for (const setting of LOCAL) {
      await addConfig(repo, setting.config(traps, setting.name));
    }
    fullClone = readFileSync(configPath(), "utf8");
    for (const setting of FETCHING) {
      await addConfig(repo, setting.config(traps, setting.name));
    }
    partialClone = readFileSync(configPath(), "utf8");
  }, TIMEOUT);

  afterAll(() => {
    repo.cleanup();
    rmSync(traps.folder, { recursive: true, force: true });
  });

  it.for(REACHABLE)(
    "plain git starts the program named by $name",
    async (setting, { skip }) => {
      const { name, control, rival, since } = setting;
      skip(since !== undefined && !isGitAtLeast(...since));
      // Older git stops at the first remote it fails to fetch from, so each
      // fetching setting is planted on its own.
      if (FETCHING.includes(setting)) {
        writeFileSync(configPath(), fullClone);
        await addConfig(repo, setting.config(traps, name));
      } else {
        writeFileSync(configPath(), partialClone);
      }
      if (rival !== undefined) {
        await repo.git(["config", "--unset", rival]);
      }
      clearMarks(traps);
      await plainGit(traps, repo.dir, control(ids));
      expect(marksLeft(traps)).toContain(name);
      writeFileSync(configPath(), partialClone);
    },
  );

  it.each<[string, "read" | "skipped", () => string]>([
    ["a full clone", "read", () => fullClone],
    // Tulis does not read the history of a partial clone.
    ["a partial clone", "skipped", () => partialClone],
  ])(
    "none is started by any git function of Pena, in %s",
    { timeout: TIMEOUT },
    async (_name, history, config) => {
      writeFileSync(configPath(), config());
      forgetSaved(repo);
      clearMarks(traps);
      const git = await findGit({ env: traps.env });
      const runner = createGitRunner(git, repo.dir, traps.env);
      await readEverything(runner, ids, history);
      expect(marksLeft(traps)).toEqual([]);
    },
  );

  it(
    "none is started by any command, in a full or a partial clone",
    { timeout: TIMEOUT },
    async () => {
      clearMarks(traps);
      writeFileSync(configPath(), fullClone);
      forgetSaved(repo);
      const page = repo.readFile(FIX_PAGE);
      const full = await runEveryCommand(traps, repo);
      // The history was read, so both of its `git log` reads ran.
      expect(full).toMatch(/\n {2}Edits +\d+ commits/);
      expect(marksLeft(traps)).toEqual([]);

      // `fix` changed the page and `init` wrote a file; start again. Git would
      // run the planted filters and hooks, so the page is written back by hand.
      repo.writeFile(FIX_PAGE, page);
      rmSync(join(repo.dir, ".tulis", "config.yaml"));
      writeFileSync(configPath(), partialClone);
      forgetSaved(repo);
      await runEveryCommand(traps, repo);
      expect(marksLeft(traps)).toEqual([]);
    },
  );

  // A guard: plain git doesn't start these either, so no protection of
  // Tulis's can make this fail. It shows the list above is the right one.
  it("guard: the other settings are out of reach of the eight commands", async () => {
    writeFileSync(configPath(), partialClone);
    clearMarks(traps);
    const basics = [
      ["rev-parse", "HEAD"],
      ["ls-tree", "-r", "HEAD"],
      ["cat-file", "-p", "HEAD"],
      ["diff-tree", "-r", "-p", ids.drivers],
      ["log", "-p", "-3"],
      ["show", "HEAD"],
      ["merge-base", "HEAD", ids.side],
      ["config", "--list"],
    ];
    const controls = REACHABLE.map((setting) => setting.control(ids));
    for (const args of [...basics, ...controls]) {
      await plainGit(traps, repo.dir, args);
    }
    const started = marksLeft(traps);
    expect(started.filter((mark) => unreachable.includes(mark))).toEqual([]);
  });
});

/**
 * Builds a folder that git takes for a repo of its own: HEAD, objects, refs
 * and a config, with one commit whose signature git is told to check.
 */
async function plantRepo(
  traps: Traps,
  repo: TestRepo,
  folder: string,
): Promise<void> {
  const inner = await createTestRepo();
  try {
    await inner.commit({ message: "doc", files: { "docs/a.md": "# A\n" } });
    const tip = await signTip(inner, "PGP SIGNATURE");
    cpSync(
      join(inner.dir, ".git", "objects"),
      join(repo.dir, folder, "objects"),
      { recursive: true },
    );
    repo.writeFile(`${folder}/HEAD`, "ref: refs/heads/main\n");
    repo.writeFile(`${folder}/refs/heads/main`, `${tip}\n`);
  } finally {
    inner.cleanup();
  }
  repo.writeFile(`${folder}/run.sh`, script(traps.marks, "planted"));
  chmodSync(join(repo.dir, folder, "run.sh"), 0o755);
  repo.writeFile(
    `${folder}/config`,
    [
      "[core]",
      "\trepositoryformatversion = 0",
      "\tbare = false",
      "\tworktree = .",
      "[log]",
      "\tshowSignature = true",
      "[gpg]",
      "\tprogram = ./run.sh",
      "",
    ].join("\n"),
  );
}

describe.skipIf(isWindows)(
  "a clone holding a folder laid out as a repo",
  () => {
    let traps: Traps;
    let source: TestRepo;
    let clone: TestRepo;

    beforeAll(async () => {
      traps = makeTraps();
      source = await createTestRepo();
      await plantRepo(traps, source, "vendor/kit");
      await source.commit({
        message: "docs",
        files: { "docs/guide.md": "# Guide\n" },
      });
      clone = await cloneTestRepo(source);
    }, TIMEOUT);

    afterAll(() => {
      clone.cleanup();
      source.cleanup();
      rmSync(traps.folder, { recursive: true, force: true });
    });

    it("starts the program with plain git", async () => {
      clearMarks(traps);
      await plainGit(traps, join(clone.dir, "vendor", "kit"), [
        "-c",
        "safe.bareRepository=all",
        "log",
        "-1",
      ]);
      expect(marksLeft(traps)).toEqual(["planted"]);
    });

    // git before 2.38 has no refusal of its own to add to the message.
    it(
      "is refused by tulis index run inside it",
      { timeout: TIMEOUT },
      async () => {
        clearMarks(traps);
        const inside = join(clone.dir, "vendor", "kit");
        const run = capture(inside, { env: traps.env });
        expect(await runCli(["index"], run.io)).toBe(2);
        expect(marksLeft(traps)).toEqual([]);
        expect(run.stdout()).toBe("");
        const said = notGitRepoMessage(undefined, PLAIN_STYLE);
        expect(run.stderr()).toContain(said.split("\n")[0]);
        expect(run.stderr().includes("safe.bareRepository")).toBe(
          isGitAtLeast(2, 38),
        );
        expect(existsSync(join(inside, "tulis"))).toBe(false);
      },
    );
  },
);
