import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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
          "Dismissed Wording: Sign in (term.sign-in)",
          "",
          "  Team total  1. At 5, these flags are hidden.",
          "  Saved in    .tulis/decisions/ada-writer.yaml. Commit it to share.",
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
        "  Team total  2. At 5, these flags are hidden.\n",
      );
      expect(second.run.stdout()).toContain(
        "  Saved in    .tulis/decisions/ben-writer.yaml.",
      );

      repo.writeFile(
        PAGE,
        "# Set up the agent\n\n## Next steps\n\nYou login first.\n",
      );
      const shown = capture(repo.dir);
      expect(await runCli(["check", PAGE, "--scope", "file"], shown.io)).toBe(
        0,
      );
      expect(shown.stdout()).toContain("  term.sign-in\n");
      expect(shown.stdout()).toContain("    Dismissed    2 times\n");

      // Three more, 5 in all.
      let last = second;
      for (let n = 0; n < 3; n += 1) {
        last = await dismiss(repo, [SIGN_IN]);
        expect(last.code).toBe(0);
      }
      expect(last.run.stdout().split("\n")[2]).toBe(
        "  Team total  5. These flags are now hidden.",
      );

      const hidden = capture(repo.dir);
      expect(await runCli(["check", PAGE, "--scope", "file"], hidden.io)).toBe(
        0,
      );
      expect(hidden.stdout()).not.toContain("term.sign-in");
      expect(hidden.stdout()).toContain("No flags.");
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
        `Not saved: your git user name isn't set. Run git config --global user.name "Your Name".\n`,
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
          `No check named "${name}". Copy the name from a flag in tulis check.\n`,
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
        "Not saved: fix the problems above in .tulis/decisions/ada.yaml first.",
      );
      expect(readFileSync(decisionsPath(repo, "ada.yaml"), "utf8")).toBe(bad);
    },
  );

  // Refusals that nothing printed before explains, so the reason is given.
  const unexplained = (reason: string): string =>
    `Not saved in .tulis/decisions/ada.yaml: ${reason}`;

  it.each([
    [
      "a list written as an alias",
      "version: 1\nx: &a []\ndismissals: *a\n",
      "The change could not be written safely.",
    ],
    [
      "a file too full to grow",
      `version: 1\ndismissals: []\n# ${"x".repeat(64 * 1024 - 40)}\n`,
      "The change would make the file larger than 64 KB, so it was not written.",
    ],
  ])(
    "gives the reason when a save is refused: %s",
    { timeout: 120_000 },
    async (_name, text, reason) => {
      const repo = await newRepo("Ada");
      mkdirSync(join(repo.dir, ".tulis", "decisions"), { recursive: true });
      writeFileSync(decisionsPath(repo, "ada.yaml"), text);
      const { code, run } = await dismiss(repo, [SIGN_IN]);
      expect(code).toBe(2);
      expect(run.stderr().trimEnd().split("\n").pop()).toBe(
        unexplained(reason),
      );
      const json = await dismiss(repo, [SIGN_IN, "--format", "json"]);
      expect(JSON.parse(json.run.stdout())).toMatchObject({
        error: { code: "not-saved", message: unexplained(reason) },
      });
      expect(readFileSync(decisionsPath(repo, "ada.yaml"), "utf8")).toBe(text);
    },
  );

  it(
    "gives the reason when the problems above are another writer's",
    { timeout: 120_000 },
    async () => {
      const repo = await newRepo("Ada");
      mkdirSync(join(repo.dir, ".tulis", "decisions"), { recursive: true });
      writeFileSync(decisionsPath(repo, "bob.yaml"), "dismissals: 1\n");
      writeFileSync(
        decisionsPath(repo, "ada.yaml"),
        "version: 1\nx: &a []\ndismissals: *a\n",
      );
      const { code, run } = await dismiss(repo, [SIGN_IN]);
      expect(code).toBe(2);
      expect(run.stderr()).toContain(".tulis/decisions/bob.yaml");
      expect(run.stderr().trimEnd().split("\n").pop()).toBe(
        unexplained("The change could not be written safely."),
      );
    },
  );

  it(
    "gives the reason when the file's problem is past the warnings shown",
    { timeout: 120_000 },
    async () => {
      const repo = await newRepo("Zed");
      mkdirSync(join(repo.dir, ".tulis", "decisions"), { recursive: true });
      for (let i = 0; i < 50; i += 1) {
        writeFileSync(decisionsPath(repo, `a${String(i)}.yaml`), "nope: 1\n");
      }
      writeFileSync(decisionsPath(repo, "zed.yaml"), "dismissals: 1\n");
      const { code, run } = await dismiss(repo, [SIGN_IN]);
      expect(code).toBe(2);
      expect(run.stderr()).not.toContain("decisions/zed.yaml line");
      expect(run.stderr().trimEnd().split("\n").pop()).toBe(
        "Not saved in .tulis/decisions/zed.yaml: The file has errors, so Tulis won't change it. Fix them first.",
      );
    },
  );

  it.skipIf(process.platform === "win32")(
    "gives the reason for a file that is a link out of the repo",
    { timeout: 120_000 },
    async () => {
      // A file link needs a right that Windows accounts often lack.
      const repo = await newRepo("Ada");
      const outside = join(mkdtempSync(join(tmpdir(), "tulis-out-")), "a.yaml");
      folders.push(dirname(outside));
      writeFileSync(outside, "version: 1\n");
      mkdirSync(join(repo.dir, ".tulis", "decisions"), { recursive: true });
      symlinkSync(outside, decisionsPath(repo, "ada.yaml"));
      const { code, run } = await dismiss(repo, [SIGN_IN]);
      expect(code).toBe(2);
      expect(run.stderr()).toBe(
        `${unexplained("The file points outside the repository, so it was not read.")}\n`,
      );
      expect(readFileSync(outside, "utf8")).toBe("version: 1\n");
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
        "Which check? Copy the name from a flag in tulis check.\n",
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
      "dismiss <check> Say a check is wrong for your docs",
    );
    const sub = capture(tmpdir());
    expect(await runCli(["dismiss", "--help"], sub.io)).toBe(0);
    expect(sub.stdout()).toBe(
      "tulis dismiss <check>\n\nSay a check is wrong for your docs. 5 dismissals hide it\n\n  --format <format>   text (default) or json\n",
    );
  });
});
