import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCli } from "./run-cli.js";
import { capture, repoForCheck, type Captured } from "./test-support.js";
import { readCliVersion } from "./version.js";

const T = { timeout: 30_000 };
const folders: string[] = [];
const repos: TestRepo[] = [];
let plain: string;

beforeAll(() => {
  plain = mkdtempSync(join(tmpdir(), "tulis-json-errors-"));
  folders.push(plain);
});

afterAll(() => {
  for (const repo of repos) repo.cleanup();
  for (const folder of folders) {
    rmSync(folder, { recursive: true, force: true });
  }
});

function errorObject(command: string | null, code: string, message: string) {
  return {
    schemaVersion: 1,
    tulisVersion: readCliVersion(),
    command,
    warnings: [],
    error: { code, message },
  };
}

async function run(args: readonly string[], made: Captured = capture(plain)) {
  const code = await runCli([...args], made.io);
  return { code, stdout: made.stdout(), stderr: made.stderr() };
}

describe("usage errors with --format json", () => {
  it.each<[readonly string[], string | null]>([
    [["stats", "--format", "json", "--nope"], "stats"],
    [["stats", "--format=json", "--nope"], "stats"],
    [["stats", "--nope", "--format", "json"], "stats"],
    [["stats", "--format", "text", "--format=json", "--nope"], "stats"],
    [["stats", "now", "--format", "json"], "stats"],
    [["init", "now", "--format=json"], "init"],
    [["clean", "--al", "--format", "json"], "clean"],
    [["dismiss", "--format", "json"], "dismiss"],
    [["report", "--format", "json", "--nope"], "report"],
    [["variants", "--format", "json", "accept"], "variants accept"],
    [["variants", "accept", "--format", "json"], "variants accept"],
    [["foo", "--format", "json"], null],
    [["--format", "json", "stats"], null],
    [["--format=json"], null],
    [["--nope", "--format=json"], null],
  ])("give an error object for %j", T, async (args, command) => {
    const result = await run(args);
    expect(result.code).toBe(2);
    expect(result.stderr).not.toBe("");
    expect(JSON.parse(result.stdout)).toEqual(
      errorObject(command, "usage", result.stderr.slice(0, -1)),
    );
  });

  it.each<[readonly string[]]>([
    [["variants", "review", "--format", "json"]],
    [["variants", "--format", "json", "review"]],
    [["variants", "--format=json", "review"]],
  ])("refuse JSON from a command that asks questions: %j", T, async (args) => {
    const message = 'No option "--format". See tulis variants review --help';
    const result = await run(args);
    expect(result).toMatchObject({ code: 2, stderr: `${message}\n` });
    expect(JSON.parse(result.stdout)).toEqual(
      errorObject("variants review", "usage", message),
    );
  });

  it("lets --format text pass before variants review", T, async () => {
    const plainRun = await run(["variants", "review"]);
    const result = await run(["variants", "--format", "text", "review"]);
    expect(plainRun).toMatchObject({ code: 2, stdout: "" });
    expect(plainRun.stderr).not.toContain("No option");
    expect(result).toEqual(plainRun);
  });

  it("words the message as the text run does", T, async () => {
    const result = await run(["stats", "--nope", "--format", "json"]);
    expect(result.stderr).toBe('No option "--nope". See tulis stats --help\n');
  });

  it.each<[readonly string[]]>([
    [["stats", "--nope"]],
    [["stats", "--format", "text", "--nope"]],
    [["stats", "--format=json", "--format", "text", "--nope"]],
    [["stats", "--format", "x"]],
    [["stats", "--format"]],
    [["dismiss", "--", "--format", "json"]],
    [["foo", "--", "--format=json"]],
    [[]],
  ])("print nothing on stdout for %j", T, async (args) => {
    const result = await run(args);
    expect(result).toMatchObject({ code: 2, stdout: "" });
    expect(result.stderr).not.toBe("");
  });

  it("leaves --help as it is", T, async () => {
    const result = await run(["stats", "--format", "json", "--help"]);
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).toContain("tulis stats\n");
    expect(result.stdout).not.toContain('"error"');
  });
});

/** Checks a JSON run that threw: the same words on stderr and in the object. */
async function expectThrown(
  args: readonly string[],
  code: string,
  made: () => Captured,
): Promise<void> {
  const text = await run(args, made());
  expect(text).toMatchObject({ code: 2, stdout: "" });
  const json = await run([...args, "--format", "json"], made());
  expect(json.code).toBe(2);
  expect(json.stderr).toBe(text.stderr);
  expect(JSON.parse(json.stdout)).toEqual(
    errorObject(args[0] ?? null, code, text.stderr.slice(0, -1)),
  );
}

async function repoOf(
  extra: Readonly<Record<string, string>> = {},
): Promise<TestRepo> {
  const repo = await repoForCheck(extra);
  repos.push(repo);
  return repo;
}

const COMMANDS: readonly (readonly string[])[] = [
  ["stats"],
  ["init"],
  ["clean"],
  ["dismiss", "term.sign-in"],
];

describe("errors that stop a command, with --format json", () => {
  it.each(COMMANDS)("outside a git repo: tulis %s", T, async (...args) => {
    await expectThrown(args, "not-a-git-repo", () => capture(plain));
  });

  it.each(COMMANDS)("with no git: tulis %s", T, async (...args) => {
    await expectThrown(args, "git-not-usable", () =>
      capture(plain, { env: { PATH: "" } }),
    );
  });

  it.each<[readonly string[], boolean]>([
    [["variants", "--format", "json", "accept", "x"], true],
    [["variants", "--format=json", "accept", "x", "--format=text"], false],
    [["variants", "--format=text", "accept", "x", "--format=json"], true],
  ])("reads the last --format of %j", T, async (args, json) => {
    const { code, stdout } = await run(args);
    expect(code).toBe(2);
    expect(stdout.includes('"not-a-git-repo"')).toBe(json);
    expect(stdout === "").toBe(!json);
  });

  it("with no folder", T, async () => {
    await expectThrown(["stats"], "folder-not-usable", () =>
      capture(join(plain, "gone")),
    );
  });

  it("with a team file it can't use", T, async () => {
    const repo = await repoOf({ ".tulis/variants.yaml": "version: [\n" });
    for (const args of [["stats"], ["dismiss", "term.sign-in"]]) {
      await expectThrown(args, "team-file-problem", () => capture(repo.dir));
    }
  });

  it("with an unclear prod branch", T, async () => {
    const repo = await createTestRepo({ branch: "dev" });
    repos.push(repo);
    await repo.commit({ message: "docs", files: { "a.md": "A." } });
    await repo.createBranch("next");
    await expectThrown(["init"], "unclear-prod-branch", () =>
      capture(repo.dir),
    );
  });

  it("with a linked cache folder", T, async () => {
    const repo = await repoOf();
    mkdirSync(join(plain, "target"), { recursive: true });
    writeFileSync(join(plain, "target", "stats.json"), "keep");
    symlinkSync(
      join(plain, "target"),
      join(repo.dir, ".git", "tulis"),
      "junction",
    );
    for (const args of [["stats"], ["clean"]]) {
      await expectThrown(args, "cache-problem", () => capture(repo.dir));
    }
  });

  it("when something is thrown before a command starts", T, async () => {
    const made = capture(plain);
    let writes = 0;
    const stderr = {
      write: (text: string): unknown => {
        writes += 1;
        if (writes === 1) throw new Error("no stream");
        return made.io.stderr.write(text);
      },
    };
    const args = ["foo", "--format", "json"];
    expect(await runCli(args, { ...made.io, stderr })).toBe(2);
    const message = "Unexpected error: no stream";
    expect(made.stderr()).toBe(`${message}\n`);
    expect(JSON.parse(made.stdout())).toEqual(
      errorObject(null, "unexpected", message),
    );
  });

  it("when something unexpected is thrown, after the notes", T, async () => {
    const repo = await repoOf();
    mkdirSync(join(repo.dir, ".tulis"), { recursive: true });
    writeFileSync(
      join(repo.dir, ".tulis", "config.yaml"),
      "version: 1\nnot-a-setting: true\n",
    );
    const stopped = async (args: readonly string[]) => {
      const made = capture(repo.dir);
      const io = {
        ...made.io,
        now: (): never => {
          throw new Error("no clock");
        },
      };
      expect(await runCli([...args], io)).toBe(2);
      return { stdout: made.stdout(), stderr: made.stderr() };
    };
    const text = await stopped(["dismiss", "term.sign-in"]);
    const json = await stopped(["dismiss", "term.sign-in", "--format", "json"]);
    expect(json.stderr).toBe(text.stderr);
    const lines = text.stderr.trimEnd().split("\n");
    const message = "Unexpected error: no clock";
    expect(lines.pop()).toBe(message);
    expect(lines.join("\n")).toContain("not-a-setting");
    expect(JSON.parse(json.stdout)).toEqual({
      ...errorObject("dismiss", "unexpected", message),
      warnings: lines,
    });
  });
});
