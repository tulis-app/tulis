import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "./run-cli.js";
import { capture, checkPageText } from "./test-support.js";

const repos: TestRepo[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
});

const VARIANTS =
  'version: 1\ngroups:\n  - id: sign-in\n    kind: synonym\n    variants: ["log in", "login"]\n';
const PAGE = "docs/guides/fresh.md";

/** One group of prod docs written the same way, committed on one date. */
interface Batch {
  readonly word: "log in" | "login";
  readonly count: number;
  readonly date: string;
}

/**
 * A repo whose prod branch holds the batches (in order, each one commit) and
 * a work branch with one new page that says "login". Returns the flag's
 * confidence and level from `tulis check --format json`.
 */
async function flagFor(
  batches: readonly Batch[],
  config?: string,
): Promise<{ confidence: number; level: string }> {
  const repo = await createTestRepo();
  repos.push(repo);
  let next = 0;
  for (const [position, batch] of batches.entries()) {
    const files: Record<string, string> = {};
    if (position === 0) {
      files[".tulis/variants.yaml"] = VARIANTS;
      if (config !== undefined) {
        files[".tulis/config.yaml"] = config;
      }
    }
    for (let i = 0; i < batch.count; i++) {
      next += 1;
      files[`docs/guides/g${String(next)}.md`] = checkPageText(batch.word);
    }
    await repo.commit({
      message: `batch ${String(position)}`,
      files,
      date: new Date(batch.date),
    });
  }
  await repo.createBranch("work");
  await repo.checkout("work");
  await repo.commit({
    message: "new page",
    files: { [PAGE]: checkPageText("login") },
    date: new Date("2026-02-01T12:00:00Z"),
  });

  const run = capture(repo.dir);
  expect(await runCli(["check", PAGE, "--format", "json"], run.io)).toBe(0);
  const parsed: unknown = JSON.parse(run.stdout());
  const flags =
    typeof parsed === "object" && parsed !== null && "flags" in parsed
      ? parsed.flags
      : undefined;
  if (!Array.isArray(flags)) {
    throw new Error("expected flags");
  }
  const flag: unknown = flags[0];
  if (
    typeof flag !== "object" ||
    flag === null ||
    !("confidence" in flag) ||
    !("level" in flag) ||
    typeof flag.confidence !== "number" ||
    typeof flag.level !== "string"
  ) {
    throw new Error("expected a flag with a confidence");
  }
  return { confidence: flag.confidence, level: flag.level };
}

/** Only the recency input counts, so nothing else can move the score. */
const RECENCY_ONLY =
  "version: 1\ntuning:\n  confidenceWeights:\n    share: 0\n    docs: 0\n    recency: 1\n    history: 0\n";

const RECENT = "2025-12-01T12:00:00Z";
const LATER = "2025-12-02T12:00:00Z";

// Each test builds and indexes a few helper repos, so it gets 30 seconds.
describe("tulis check: what moves a flag's confidence", () => {
  it(
    "share: a winner on 100% of uses is surer than one on 85%",
    { timeout: 30_000 },
    async () => {
      // Two commits each, so both repos weigh docs by date the same way.
      const all = await flagFor([
        { word: "log in", count: 10, date: RECENT },
        { word: "log in", count: 10, date: LATER },
      ]);
      const most = await flagFor([
        { word: "login", count: 4, date: RECENT },
        { word: "log in", count: 20, date: LATER },
      ]);
      // Same 20 docs for the winner in both repos; only the share differs.
      expect(all.confidence).toBeGreaterThan(most.confidence);
      expect(all.level).toBe("strong");
      expect(most.level).toBe("hint");
    },
  );

  it(
    "docs: the same 100% share over 60 docs is surer than over 6",
    { timeout: 30_000 },
    async () => {
      const few = await flagFor([{ word: "log in", count: 6, date: RECENT }]);
      const many = await flagFor([{ word: "log in", count: 60, date: RECENT }]);
      expect(many.confidence).toBeGreaterThan(few.confidence);
      expect(few.level).toBe("hint");
      expect(many.level).toBe("strong");
    },
  );

  it(
    "recency: the winner is surer when the losing docs are years old",
    { timeout: 30_000 },
    async () => {
      const winners: Batch = { word: "log in", count: 20, date: LATER };
      const oldLosers = await flagFor(
        [{ word: "login", count: 4, date: "2018-01-01T12:00:00Z" }, winners],
        RECENCY_ONLY,
      );
      const newLosers = await flagFor(
        [{ word: "login", count: 4, date: RECENT }, winners],
        RECENCY_ONLY,
      );
      // With only the recency input counting, equal trends give 0.5.
      expect(newLosers.confidence).toBeCloseTo(0.5, 1);
      expect(oldLosers.confidence).toBeGreaterThan(newLosers.confidence);
    },
  );
});
