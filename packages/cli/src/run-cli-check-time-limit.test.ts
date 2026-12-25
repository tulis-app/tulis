import type * as PenaModule from "@tulis/pena";
import type { TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { runCli } from "./run-cli.js";
import { capture, FIX_PAGE, repoForFix } from "./test-support.js";

// Short enough that the crafted page runs over it on any machine, and long
// enough that an ordinary short page never does.
const SHORT_MS = 1000;

// Writers have no setting for the limit, so the tests pass a short one here.
vi.mock("../../pena/src/checker/check-page.js", async (importOriginal) => {
  const original = await importOriginal<typeof PenaModule>();
  return {
    ...original,
    checkPage: (options: PenaModule.CheckPageOptions) =>
      original.checkPage({ ...options, timeLimitMs: SHORT_MS }),
  };
});

const T = { timeout: 60_000 };
const CRAFTED_PAGE = "docs/guides/slow.md";

let repo: TestRepo;

beforeAll(async () => {
  repo = await repoForFix();
  // The parser's time grows with the square of the size of this page: several
  // seconds at this size, hours at the size limit.
  repo.writeFile(CRAFTED_PAGE, "> :::note\n".repeat(1600));
}, 60_000);

afterAll(() => {
  repo.cleanup();
});

async function tulis(args: readonly string[]) {
  const run = capture(repo.dir);
  const code = await runCli([...args], run.io);
  return { code, stdout: run.stdout(), stderr: run.stderr() };
}

function pagesOf(stdout: string): unknown {
  const parsed: unknown = JSON.parse(stdout);
  return typeof parsed === "object" && parsed !== null && "pages" in parsed
    ? parsed.pages
    : undefined;
}

describe("a page that takes too long to read", () => {
  it("does not stop tulis check from checking the other page", T, async () => {
    const run = await tulis(["check", CRAFTED_PAGE, FIX_PAGE]);
    expect(run.code).toBe(0);
    expect(run.stdout).toContain(
      `${CRAFTED_PAGE}\nNot checked: took too long to read.`,
    );
    expect(run.stdout).toContain(`${FIX_PAGE}\n`);
    expect(run.stdout).toContain("  Line 5 ");
  });

  it("is reported as not checked in JSON", T, async () => {
    const run = await tulis([
      "check",
      "--format",
      "json",
      CRAFTED_PAGE,
      FIX_PAGE,
    ]);
    expect(run.code).toBe(0);
    expect(pagesOf(run.stdout)).toMatchObject([
      {
        file: CRAFTED_PAGE,
        checked: false,
        notChecked: {
          reason: "skipped",
          message: "Not checked: took too long to read.",
        },
      },
      { file: FIX_PAGE, checked: true },
    ]);
  });

  it("is left alone by tulis fix", T, async () => {
    const before = repo.readFile(CRAFTED_PAGE);
    const run = await tulis(["fix", "--write", CRAFTED_PAGE]);
    expect(run.code).toBe(0);
    expect(run.stdout).toContain("Not checked: took too long to read.");
    expect(repo.readFile(CRAFTED_PAGE).equals(before)).toBe(true);
  });
});
