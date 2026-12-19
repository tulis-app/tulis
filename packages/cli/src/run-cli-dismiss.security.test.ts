import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "./run-cli.js";
import { capture, repoForCheck } from "./test-support.js";

const repos: TestRepo[] = [];
const folders: string[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

const ESC = String.fromCodePoint(0x1b);
const BIDI = String.fromCodePoint(0x202e);

function hasControl(text: string, keepNewline: boolean): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0x0a && keepNewline) continue;
    if (code < 0x20 || code === 0x7f || code === 0x202e) return true;
  }
  return false;
}

async function setup(): Promise<{ repo: TestRepo; env: NodeJS.ProcessEnv }> {
  const repo = await repoForCheck();
  repos.push(repo);
  await repo.git(["config", "user.name", "Ada"]);
  const home = mkdtempSync(join(tmpdir(), "tulis-home-"));
  folders.push(home);
  return {
    repo,
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: home,
    },
  };
}

describe("tulis dismiss: hostile names", () => {
  it(
    "refuses a name with terminal escapes or bidi characters and prints nothing raw",
    { timeout: 120_000 },
    async () => {
      const { repo, env } = await setup();
      const names = [
        `term.${ESC}[31msign-in`,
        `term.sign-in${BIDI}`,
        `term.sign-in\nterm.other`,
        `term.sign-in${String.fromCodePoint(0)}`,
      ];
      for (const name of names) {
        const run = capture(repo.dir, { env });
        expect(await runCli(["dismiss", "--", name], run.io)).toBe(2);
        expect(run.stdout()).toBe("");
        expect(hasControl(run.stderr(), true)).toBe(false);
        expect(
          run.stderr().startsWith("Tulis doesn't know a check named"),
        ).toBe(true);
      }
      expect(existsSync(join(repo.dir, ".tulis", "decisions"))).toBe(false);
    },
  );

  it(
    "never treats a name that starts with a dash as an option",
    { timeout: 120_000 },
    async () => {
      const { repo, env } = await setup();
      for (const name of ["-x", "--format", "--help-me", "-rf"]) {
        const bare = capture(repo.dir, { env });
        expect(await runCli(["dismiss", name], bare.io)).toBe(2);
        expect(bare.stdout()).toBe("");
        const after = capture(repo.dir, { env });
        expect(await runCli(["dismiss", "--", name], after.io)).toBe(2);
        expect(after.stderr()).toBe(
          `Tulis doesn't know a check named "${name}". Copy the name from the "Check name:" line of a flag in tulis check.\n`,
        );
      }
      expect(existsSync(join(repo.dir, ".tulis", "decisions"))).toBe(false);
    },
  );

  it(
    "keeps a hostile git user name inside the decisions folder and out of the output",
    { timeout: 120_000 },
    async () => {
      const { repo, env } = await setup();
      await repo.git(["config", "user.name", `../../x${ESC}${BIDI}`]);
      const run = capture(repo.dir, { env });
      expect(await runCli(["dismiss", "term.sign-in"], run.io)).toBe(0);
      const files = readdirSync(join(repo.dir, ".tulis", "decisions"));
      expect(files).toHaveLength(1);
      expect(files[0]).toMatch(/^[a-z0-9-]+\.yaml$/);
      expect(hasControl(run.stdout(), true)).toBe(false);
      expect(run.stdout()).toContain(`.tulis/decisions/${files[0] ?? ""}.`);
    },
  );
});
