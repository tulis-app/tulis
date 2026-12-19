import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "./run-cli.js";
import { capture, repoForCheck, type Captured } from "./test-support.js";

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

const SIGN_IN = "term.sign-in";
const PAGE = "docs/guides/new-page.md";

/** A prod repo, on a branch, with git user name `name` (none when undefined). */
async function newRepo(
  name: string | undefined,
  extra: Record<string, string> = {},
): Promise<TestRepo> {
  const repo = await repoForCheck(extra);
  repos.push(repo);
  if (name !== undefined) {
    await repo.git(["config", "user.name", name]);
  }
  return repo;
}

/** The environment of a writer whose own git config is empty. */
function emptyHome(): NodeJS.ProcessEnv {
  const home = mkdtempSync(join(tmpdir(), "tulis-home-"));
  folders.push(home);
  return {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: home,
  };
}

function dismiss(
  repo: TestRepo,
  args: readonly string[],
  now?: Date,
): Promise<{ code: number; run: Captured }> {
  const run = capture(repo.dir, { env: emptyHome() });
  const io = now === undefined ? run.io : { ...run.io, now: () => now };
  return runCli(["dismiss", ...args], io).then((code) => ({ code, run }));
}

function decisionsPath(repo: TestRepo, fileName: string): string {
  return join(repo.dir, ".tulis", "decisions", fileName);
}

describe("tulis dismiss", () => {
  it(
    "saves a dismissal, adds writers up, and hides the flag at 5",
    { timeout: 120_000 },
    async () => {
      const repo = await newRepo("Ada Writer");
      expect(existsSync(decisionsPath(repo, "ada-writer.yaml"))).toBe(false);

      const first = await dismiss(repo, [SIGN_IN]);
      expect(first.code).toBe(0);
      expect(first.run.stdout()).toBe(
        [
          'Tulis saved your dismissal of "Wording: Sign in" (term.sign-in).',
          "Your team has dismissed it 1 time, so its flags show as less sure. At 5, Tulis stops showing them.",
          "Saved in .tulis/decisions/ada-writer.yaml. Commit that file to share it with your team.",
          "",
        ].join("\n"),
      );
      expect(first.run.stderr()).toBe("");
      expect(
        readFileSync(decisionsPath(repo, "ada-writer.yaml"), "utf8"),
      ).toContain("count: 1");

      // A second writer: the total adds up.
      await repo.git(["config", "user.name", "Ben Writer"]);
      const second = await dismiss(repo, [SIGN_IN]);
      expect(second.code).toBe(0);
      expect(second.run.stdout()).toContain(
        "Your team has dismissed it 2 times, so its flags show as less sure.",
      );
      expect(second.run.stdout()).toContain(
        "Saved in .tulis/decisions/ben-writer.yaml.",
      );

      repo.writeFile(
        PAGE,
        "# Set up the agent\n\n## Next steps\n\nYou login first.\n",
      );
      const shown = capture(repo.dir);
      expect(await runCli(["check", PAGE, "--scope", "file"], shown.io)).toBe(
        0,
      );
      expect(shown.stdout()).toContain("Check name: term.sign-in");
      expect(shown.stdout()).toContain("Your team dismissed this 2 times.");

      // Three more, 5 in all.
      let last = second;
      for (let n = 0; n < 3; n += 1) {
        last = await dismiss(repo, [SIGN_IN]);
        expect(last.code).toBe(0);
      }
      expect(last.run.stdout().split("\n")[1]).toBe(
        "Your team has dismissed it 5 times, so Tulis no longer shows these flags.",
      );

      const hidden = capture(repo.dir);
      expect(await runCli(["check", PAGE, "--scope", "file"], hidden.io)).toBe(
        0,
      );
      expect(hidden.stdout()).not.toContain("Check name: term.sign-in");
      expect(hidden.stdout()).toContain("nothing that differs");
    },
  );

  it(
    "takes the day from the clock, in local time, whatever the time zone",
    { timeout: 120_000 },
    async () => {
      const before = process.env["TZ"];
      try {
        // Each instant falls on a different day in UTC than in its zone, so
        // reading the UTC day would give the wrong answer.
        const cases: readonly (readonly [string, string, string])[] = [
          ["Pacific/Auckland", "2026-12-31T23:30:00Z", "2027-01-01"],
          ["America/Los_Angeles", "2027-01-01T03:00:00Z", "2026-12-31"],
        ];
        for (const [zone, instant, day] of cases) {
          process.env["TZ"] = zone;
          const repo = await newRepo("Ada");
          expect((await dismiss(repo, [SIGN_IN], new Date(instant))).code).toBe(
            0,
          );
          expect(
            readFileSync(decisionsPath(repo, "ada.yaml"), "utf8"),
          ).toContain(`last: "${day}"`);
        }
      } finally {
        if (before === undefined) {
          delete process.env["TZ"];
        } else {
          process.env["TZ"] = before;
        }
      }
    },
  );

  it(
    "says so when the git user name is not set, and writes nothing",
    { timeout: 120_000 },
    async () => {
      const repo = await newRepo(undefined);
      const { code, run } = await dismiss(repo, [SIGN_IN]);
      expect(code).toBe(2);
      expect(run.stdout()).toBe("");
      expect(run.stderr()).toBe(
        `Tulis couldn't save this dismissal because your git user name isn't set. Set it with git config --global user.name "Your Name" and dismiss again.\n`,
      );
      expect(existsSync(join(repo.dir, ".tulis", "decisions"))).toBe(false);
    },
  );

  it(
    "refuses a name Tulis does not know, and writes nothing",
    { timeout: 120_000 },
    async () => {
      const repo = await newRepo("Ada");
      for (const name of [
        "term.sign-on",
        "../x",
        "--help-me",
        "Term.Sign-In",
      ]) {
        // "--" makes sure a name that looks like an option reaches the command.
        const { code, run } = await dismiss(repo, ["--", name]);
        expect(code).toBe(2);
        expect(run.stdout()).toBe("");
        expect(run.stderr()).toBe(
          `Tulis doesn't know a check named "${name}". Copy the name from the "Check name:" line of a flag in tulis check.\n`,
        );
      }
      expect(existsSync(join(repo.dir, ".tulis", "decisions"))).toBe(false);
    },
  );

  it(
    "accepts a word check from a group in the team's variants file",
    { timeout: 120_000 },
    async () => {
      const repo = await newRepo("Ada", {
        ".tulis/variants.yaml":
          'version: 1\ngroups:\n  - id: data-store\n    kind: synonym\n    variants: ["data store", "datastore"]\n',
      });
      const { code, run } = await dismiss(repo, ["term.data-store"]);
      expect(code).toBe(0);
      expect(run.stdout()).toContain("(term.data-store)");
      const unknown = await dismiss(repo, ["term.sign-in-nope"]);
      expect(unknown.code).toBe(2);
    },
  );

  it(
    "stops with exit 2 on a broken variants file, as check does",
    { timeout: 120_000 },
    async () => {
      const repo = await newRepo("Ada", {
        ".tulis/variants.yaml": "version: [\n",
      });
      const { code, run } = await dismiss(repo, [SIGN_IN]);
      expect(code).toBe(2);
      expect(run.stdout()).toBe("");
      expect(existsSync(join(repo.dir, ".tulis", "decisions"))).toBe(false);
    },
  );

  it(
    "prints file warnings first, then refuses a writer's file with errors",
    { timeout: 120_000 },
    async () => {
      const repo = await newRepo("Ada");
      mkdirSync(join(repo.dir, ".tulis", "decisions"), { recursive: true });
      const bad =
        "version: 1\ndismissals:\n  - check: Not A Check\n    count: 1\n";
      writeFileSync(decisionsPath(repo, "ada.yaml"), bad);
      const { code, run } = await dismiss(repo, [SIGN_IN]);
      expect(code).toBe(2);
      expect(run.stdout()).toBe("");
      const lines = run.stderr().split("\n");
      expect(lines[0]).toContain(".tulis/decisions/ada.yaml");
      expect(run.stderr().trimEnd().split("\n").pop()).toBe(
        "Tulis can't save to .tulis/decisions/ada.yaml because the file has problems (listed above). Fix them and dismiss again.",
      );
      expect(readFileSync(decisionsPath(repo, "ada.yaml"), "utf8")).toBe(bad);
    },
  );

  it(
    "tells the writer how to use it when the name is missing or there are too many",
    { timeout: 120_000 },
    async () => {
      const repo = await newRepo("Ada");
      const none = await dismiss(repo, []);
      expect(none.code).toBe(2);
      expect(none.run.stderr()).toBe(
        "Tell Tulis which check to dismiss, for example: tulis dismiss term.sign-in\n",
      );
      const many = await dismiss(repo, ["a.b", "c.d"]);
      expect(many.code).toBe(2);
      expect(many.run.stderr()).toBe(
        `tulis dismiss dismisses one check at a time, but got "a.b c.d".\n`,
      );
      expect(existsSync(join(repo.dir, ".tulis", "decisions"))).toBe(false);
    },
  );

  it("is listed in the help", { timeout: 30_000 }, async () => {
    const run = capture(tmpdir());
    expect(await runCli(["--help"], run.io)).toBe(0);
    expect(run.stdout().replace(/\s+/g, " ")).toContain(
      "dismiss <check name> Stop showing a check you disagree with as often",
    );
    const sub = capture(tmpdir());
    expect(await runCli(["dismiss", "--help"], sub.io)).toBe(0);
    expect(sub.stdout().replace(/\s+/g, " ")).toContain(
      "Usage: tulis dismiss [options] <check name>",
    );
  });
});
