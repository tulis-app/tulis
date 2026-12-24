import { execFile } from "node:child_process";
import { fileURLToPath, URL } from "node:url";
import { promisify } from "node:util";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const CHILD = fileURLToPath(
  new URL("../test-support/first-check-child.ts", import.meta.url),
);
// Lets Node run Pena's source, as it does for the worker threads in tests.
const HOOK = new URL(
  "../../../../tests/setup/ts-source-hook.js",
  import.meta.url,
).href;
// Where to stop a first check, as parts of the time a whole one takes. The
// last is early enough to stop on any machine.
const STOPS = [0.95, 0.85, 0.75, 0.65, 0.55, 0.25];

interface Report {
  readonly stopped: boolean;
  readonly firstMs: number;
  /** The analysis of the page after the first check. */
  readonly later: string;
}

let repo: TestRepo;

beforeAll(async () => {
  repo = await createTestRepo();
  await repo.commit({ message: "start", files: { "a.txt": "x\n" } });
}, 30_000);

afterAll(() => {
  repo.cleanup();
});

/** Checks a page in a new process, with the time limit given. */
async function firstCheck(limitMs?: number): Promise<Report> {
  const { stdout } = await promisify(execFile)(process.execPath, [
    "--experimental-transform-types",
    "--disable-warning=ExperimentalWarning",
    "--import",
    HOOK,
    CHILD,
    repo.dir,
    limitMs === undefined ? "" : String(limitMs),
  ]);
  const report: unknown = JSON.parse(stdout);
  if (
    typeof report !== "object" ||
    report === null ||
    !("kind" in report) ||
    !("firstMs" in report) ||
    !("later" in report) ||
    typeof report.firstMs !== "number" ||
    typeof report.later !== "string"
  ) {
    throw new Error("unexpected output: " + stdout);
  }
  const { firstMs, later } = report;
  return { stopped: report.kind === "skipped", firstMs, later };
}

describe("a time limit that stops the first check of a process", () => {
  // The tagger's library builds its tables on first use. A stop during that
  // build would leave every later read in the process wrong.
  it("leaves later reads as they are", { timeout: 120_000 }, async () => {
    const whole = await firstCheck();
    expect(whole.stopped).toBe(false);
    let fastest = whole.firstMs;
    let stopped = 0;
    // One at a time: processes side by side would all run slower.
    for (const part of STOPS) {
      const report = await firstCheck(Math.max(1, Math.round(fastest * part)));
      expect(report.later, `stopped at ${String(part)}`).toBe(whole.later);
      if (report.stopped) {
        stopped += 1;
      } else {
        // The first process starts cold, so its time may be far too long.
        fastest = Math.min(fastest, report.firstMs);
      }
    }
    expect(stopped).toBeGreaterThan(0);
  });
});
