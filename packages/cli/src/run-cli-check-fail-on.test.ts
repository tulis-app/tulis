import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCli } from "./run-cli.js";
import { capture } from "./test-support.js";

const T = { timeout: 30_000 };
const CLEAN = "docs/guides/clean.md";
const WORD = "docs/guides/word.md";
const PATTERN = "docs/guides/pattern.md";
const NOTES = "notes.txt";
const LEVELS = ["none", "strong", "hint"] as const;

function guide(signIn: string, part: string): string {
  return [
    "# Set up the agent",
    "",
    "## Next steps",
    "",
    `You ${signIn} first.`,
    "",
    "To begin, open the SAP portal.",
    "",
    `Then read part ${part} of the guide.`,
    "",
  ].join("\n");
}

let repo: TestRepo;

beforeAll(async () => {
  repo = await createTestRepo();
  const files: Record<string, string> = {
    ".tulis/variants.yaml":
      'version: 1\ngroups:\n  - id: sign-in\n    kind: synonym\n    variants: ["log in", "login"]\n',
  };
  // Thirty pages say "log in" and one "login": the word flag is just strong.
  for (let i = 1; i <= 31; i++) {
    files[`docs/guides/guide-${String(i)}.md`] = guide(
      i === 31 ? "login" : "log in",
      "x".repeat(i),
    );
  }
  await repo.commit({ message: "prod docs", files });
  await repo.createBranch("work");
  await repo.checkout("work");
  repo.writeFile(CLEAN, guide("log in", "one"));
  repo.writeFile(WORD, guide("login", "two"));
  repo.writeFile(PATTERN, "# New page\n\nOpen the SAP portal to begin.\n");
  repo.writeFile(NOTES, "login\n");
}, 60_000);

afterAll(() => {
  repo.cleanup();
});

/** Replaces the team's dismissals with the given counts by check name. */
function dismiss(counts: Readonly<Record<string, number>>): void {
  const folder = join(repo.dir, ".tulis", "decisions");
  rmSync(folder, { recursive: true, force: true });
  const entries = Object.entries(counts).map(
    ([check, count]) =>
      `  - check: ${check}\n    count: ${String(count)}\n    last: "2026-12-01"\n`,
  );
  if (entries.length === 0) {
    return;
  }
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "ada.yaml"),
    `version: 1\ndismissals:\n${entries.join("")}`,
  );
}

/** Hides the Layer 1 checks on PATTERN, leaving its sentence rewrite. */
const REWRITE_ONLY = { "shape.intro": 5, "phrasing.purpose-clause": 5 };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The exit code, `failed` and `failOn`, and each flag as "check level". */
async function failOn(
  level: string,
  pages: readonly string[],
): Promise<{ code: number; failed: unknown; flags: string[] }> {
  const run = capture(repo.dir);
  const code = await runCli(
    ["check", ...pages, "--fail-on", level, "--format", "json"],
    run.io,
  );
  const json: unknown = JSON.parse(run.stdout());
  if (!isRecord(json) || !Array.isArray(json["pages"])) {
    throw new Error("expected pages");
  }
  expect(json["failOn"]).toBe(level);
  const flags = json["pages"]
    .flatMap((page: unknown): unknown[] => {
      const list: unknown = isRecord(page) ? page["flags"] : undefined;
      return Array.isArray(list) ? list : [];
    })
    .map((flag: unknown) =>
      isRecord(flag)
        ? `${String(flag["checkId"])} ${String(flag["level"])}`
        : "",
    );
  return { code, failed: json["failed"], flags };
}

/** Exit codes for none, strong and hint, in that order. */
async function expectCodes(
  pages: readonly string[],
  flags: readonly string[],
  codes: readonly [number, number, number],
): Promise<void> {
  for (const [index, level] of LEVELS.entries()) {
    const code = codes[index];
    expect(await failOn(level, pages), level).toEqual({
      code,
      failed: code === 1,
      flags,
    });
  }
}

describe("tulis check --fail-on", () => {
  it("exits 0 at every level with no flags or nothing checked", T, async () => {
    dismiss({});
    await expectCodes([CLEAN], [], [0, 0, 0]);
    await expectCodes([NOTES], [], [0, 0, 0]);
  });

  it("exits 1 for a strong flag at strong and hint", T, async () => {
    dismiss({});
    await expectCodes([WORD], ["term.sign-in strong"], [0, 1, 1]);
    // A flag on any page counts.
    await expectCodes([CLEAN, WORD, NOTES], ["term.sign-in strong"], [0, 1, 1]);
  });

  it("exits 1 for hints only at hint", T, async () => {
    dismiss({ "term.sign-in": 1 });
    await expectCodes([WORD], ["term.sign-in hint"], [0, 0, 1]);
  });

  it("counts a sentence rewrite by its level", T, async () => {
    dismiss(REWRITE_ONLY);
    await expectCodes([PATTERN], ["template.rewrite strong"], [0, 1, 1]);
    dismiss({ ...REWRITE_ONLY, "template.rewrite": 2 });
    await expectCodes([PATTERN], ["template.rewrite hint"], [0, 0, 1]);
  });

  it("is off by default, and leaves the text unchanged", T, async () => {
    dismiss({});
    const plain = capture(repo.dir);
    expect(await runCli(["check", WORD], plain.io)).toBe(0);
    const strict = capture(repo.dir);
    expect(await runCli(["check", WORD, "--fail-on", "hint"], strict.io)).toBe(
      1,
    );
    expect(strict.stdout()).toBe(plain.stdout());
    expect(strict.stderr()).toBe(plain.stderr());
  });
});
