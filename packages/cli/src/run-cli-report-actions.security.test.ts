import type * as PenaModule from "@tulis/pena";
import type { TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { commandsIn } from "./github-rule-test-support.js";
import { runCli } from "./run-cli.js";
import { capture, repoWithDocs } from "./test-support.js";

// The report escapes every value from the repo, so no repo text can make a
// command today. A stand-in report shows what the output goes through.
const REPORT = "# House style\n\n::error::x\n  ::warning::y\nsee ##[error]z\n";

vi.mock("@tulis/pena", async (importOriginal) => ({
  ...(await importOriginal<typeof PenaModule>()),
  renderReportMarkdown: () => REPORT,
}));

const T = { timeout: 30_000 };
let repo: TestRepo;

beforeAll(async () => {
  repo = await repoWithDocs();
}, 30_000);

afterAll(() => {
  repo.cleanup();
});

async function report(actions: string): Promise<string> {
  const run = capture(repo.dir, {
    env: { ...process.env, GITHUB_ACTIONS: actions },
  });
  expect(await runCli(["report", "--format", "markdown"], run.io)).toBe(0);
  return run.stdout();
}

describe("tulis report --format markdown", () => {
  it("is printed as it is outside GitHub Actions", T, async () => {
    const printed = await report("");
    expect(printed).toBe(REPORT);
    // The control for the test below.
    expect(commandsIn(printed)).toHaveLength(3);
  });

  it("can't run a command in GitHub Actions", T, async () => {
    const printed = await report("true");
    expect(commandsIn(printed)).toEqual([]);
    expect(printed).toBe(
      "# House style\n\n: :error::x\n  : :warning::y\nsee ## [error]z\n",
    );
  });
});
