import { readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { runCli } from "./run-cli.js";
import { capture, checkPageText, repoForCheck } from "./test-support.js";

const ESC = String.fromCodePoint(0x1b);
const isWindows = process.platform === "win32";

/** Runs just before the real save, so a test can change the page in between. */
const hook: { beforeSave: (() => void) | undefined } = vi.hoisted(() => ({
  beforeSave: undefined,
}));

vi.mock("@tulis/pena", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tulis/pena")>();
  return {
    ...actual,
    writePageFile: (
      options: Parameters<typeof actual.writePageFile>[0],
    ): ReturnType<typeof actual.writePageFile> => {
      hook.beforeSave?.();
      return actual.writePageFile(options);
    },
  };
});

const repos: TestRepo[] = [];
afterEach(() => {
  hook.beforeSave = undefined;
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
});

async function fixRepo(
  files: Readonly<Record<string, string>>,
): Promise<TestRepo> {
  const repo = await repoForCheck();
  repos.push(repo);
  await repo.commit({
    message: "pages",
    files,
    date: new Date("2026-01-02T12:00:00Z"),
  });
  return repo;
}

const LOGIN_PAGE = checkPageText("login", []);

describe("tulis fix: paths", () => {
  it(
    "refuses a page outside the repo and writes nothing there",
    { timeout: 30_000 },
    async () => {
      const repo = await fixRepo({});
      const outside = await createTestRepo();
      repos.push(outside);
      outside.writeFile("outside.md", "# Outside\n\nYou login first.\n");
      const run = capture(join(repo.dir, "docs"));
      expect(await runCli(["fix", "../../outside.md", "--write"], run.io)).toBe(
        2,
      );
      expect(run.stderr()).toContain("outside");
      expect(run.stdout()).toBe("");

      const absolute = capture(repo.dir);
      expect(
        await runCli(
          ["fix", join(outside.dir, "outside.md"), "--write"],
          absolute.io,
        ),
      ).toBe(2);
      expect(outside.readFile("outside.md").toString()).toBe(
        "# Outside\n\nYou login first.\n",
      );
    },
  );

  it.skipIf(isWindows)(
    "refuses a page that is a link",
    { timeout: 30_000 },
    async () => {
      const repo = await fixRepo({ "docs/guides/real.md": LOGIN_PAGE });
      symlinkSync(
        join(repo.dir, "docs", "guides", "real.md"),
        join(repo.dir, "docs", "guides", "link.md"),
      );
      const run = capture(repo.dir);
      expect(
        await runCli(["fix", "docs/guides/link.md", "--write"], run.io),
      ).toBe(2);
      expect(run.stderr()).toContain("link");
      expect(run.stdout()).toBe("");
      expect(readFileSync(join(repo.dir, "docs/guides/real.md"), "utf8")).toBe(
        LOGIN_PAGE,
      );
    },
  );

  it(
    "fixes a file named --write.md as itself, given after --",
    { timeout: 30_000 },
    async () => {
      const repo = await fixRepo({ "docs/guides/--write.md": LOGIN_PAGE });
      const run = capture(join(repo.dir, "docs", "guides"));
      expect(await runCli(["fix", "--write", "--", "--write.md"], run.io)).toBe(
        0,
      );
      expect(run.stdout()).toContain(
        "Tulis fixed 1 place in docs/guides/--write.md.",
      );
      expect(
        readFileSync(join(repo.dir, "docs/guides/--write.md"), "utf8"),
      ).toBe(checkPageText("log in", []));

      const noFlag = capture(join(repo.dir, "docs", "guides"));
      expect(await runCli(["fix", "--write.md"], noFlag.io)).toBe(2);
    },
  );
});

describe("tulis fix: what reaches the terminal and the disk", () => {
  it(
    "never prints a terminal code from a page line raw",
    { timeout: 30_000 },
    async () => {
      const page = checkPageText("log in", [
        `Then login ${ESC}[31mred${ESC}[0m again.`,
        "",
      ]);
      const repo = await fixRepo({ "docs/guides/codes.md": page });
      const run = capture(repo.dir);
      expect(await runCli(["fix", "docs/guides/codes.md"], run.io)).toBe(0);
      expect(run.stdout()).toContain("Tulis can fix 1 place");
      expect(run.stdout()).toContain("-Then login ");
      expect(run.stdout()).not.toContain(ESC);
      expect(run.stderr()).not.toContain(ESC);
    },
  );

  it(
    "writes only the page: git status shows nothing else",
    { timeout: 30_000 },
    async () => {
      const repo = await fixRepo({ "docs/guides/page.md": LOGIN_PAGE });
      expect((await repo.git(["status", "--porcelain"])).trim()).toBe("");
      const run = capture(repo.dir);
      expect(
        await runCli(["fix", "docs/guides/page.md", "--write"], run.io),
      ).toBe(0);
      expect((await repo.git(["status", "--porcelain"])).trim()).toBe(
        "M docs/guides/page.md",
      );
    },
  );

  it(
    "refuses to save a page that changed after it was checked",
    { timeout: 30_000 },
    async () => {
      const repo = await fixRepo({ "docs/guides/page.md": LOGIN_PAGE });
      const other = "# Someone else's edit\n\nYou login first.\n";
      hook.beforeSave = () => {
        writeFileSync(join(repo.dir, "docs/guides/page.md"), other);
      };
      const run = capture(repo.dir);
      expect(
        await runCli(["fix", "docs/guides/page.md", "--write"], run.io),
      ).toBe(2);
      expect(run.stderr()).toBe(
        "Tulis didn't save docs/guides/page.md because it changed while Tulis was checking it. Run the command again.\n",
      );
      expect(run.stdout()).toBe("");
      expect(readFileSync(join(repo.dir, "docs/guides/page.md"), "utf8")).toBe(
        other,
      );
    },
  );

  it(
    "refuses to save a page that is not valid UTF-8 and leaves its bytes",
    { timeout: 30_000 },
    async () => {
      const bytes = Buffer.concat([
        Buffer.from("# Set up the agent\n\nYou login first.\n\nBad: "),
        Buffer.from([0xff, 0xfe]),
        Buffer.from("\n"),
      ]);
      const repo = await repoForCheck();
      repos.push(repo);
      await repo.commit({
        message: "bad bytes",
        files: { "docs/guides/bad.md": bytes },
        date: new Date("2026-01-02T12:00:00Z"),
      });
      const run = capture(repo.dir);
      expect(
        await runCli(["fix", "docs/guides/bad.md", "--write"], run.io),
      ).toBe(2);
      expect(run.stderr()).toContain("aren't valid UTF-8");
      expect(
        readFileSync(join(repo.dir, "docs/guides/bad.md")).equals(bytes),
      ).toBe(true);
    },
  );
});
