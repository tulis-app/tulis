// A checkout made with core.autocrlf=true, as Git for Windows sets it up:
// git stores LF and writes CRLF to disk.
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { CodeActionKind } from "vscode";
import { createQuickFixes } from "../quick-fix.js";
import {
  CodeAction,
  openPage,
  Range,
  reset,
  workspace,
  type FakeDocument,
} from "../test-support/vscode.js";
import { createEvidenceFinder } from "./evidence-finder.js";
import { createFolderTurns } from "./folder-turns.js";
import type { CheckOutcome, PageFlag } from "./messages.js";
import { createPageChecker } from "./page-checker.js";

// Each check reads a repo through git, and the first one learns it.
const SLOW = { timeout: 30_000 };
const SETUP = { gitPath: undefined };
const PAGE = "docs/guides/page.md";

const TEAM_WORDS = `version: 1
groups:
  - id: log-in
    kind: verb-noun
    noun: login
    verb: log in
  - id: team-widget
    kind: synonym
    variants: [widget, gizmo]
    preferred: widget
`;

/** On main the page already has one line that drifts, on line 3. */
const COMMITTED = [
  "# New page",
  "",
  "Open the gizmo now.",
  "",
  "## Next",
  "",
  "Open the widget now.",
  "",
].join("\n");

const ADDED = "login to the SAP portal to begin";

/** The quick fix provider, as VS Code calls it with a stand-in page. */
interface Provider {
  provideCodeActions(
    page: FakeDocument,
    range: Range,
    context: { readonly only: CodeActionKind | undefined },
    token: unknown,
  ): unknown;
}

function guide(number: number): string {
  return [
    "# Set up the agent",
    "",
    "To begin, log in to the SAP portal.",
    "",
    `Then open the widget in part ${"x".repeat(number)}.`,
    "",
  ].join("\n");
}

async function houseRepo(autocrlf: "true" | "false"): Promise<TestRepo> {
  const repo = await createTestRepo({ config: { "core.autocrlf": autocrlf } });
  const files: Record<string, string> = {
    ".tulis/variants.yaml": TEAM_WORDS,
    [PAGE]: COMMITTED,
  };
  for (let number = 1; number <= 8; number += 1) {
    files[`docs/guides/guide-${String(number)}.md`] = guide(number);
  }
  await repo.commit({ message: "docs", files });
  await repo.createBranch("work");
  await repo.checkout("work");
  // Have git write every file again, with its own line endings.
  for (const folder of [".tulis", "docs"]) {
    rmSync(join(repo.dir, folder), { recursive: true });
  }
  await repo.git(["checkout", "-q", "--", "."]);
  return repo;
}

let crlf: TestRepo;
let lf: TestRepo;

beforeAll(async () => {
  crlf = await houseRepo("true");
  lf = await houseRepo("false");
  // Learn both repos once, so that no one test pays for it.
  for (const repo of [crlf, lf]) {
    checked(await check(repo, onDisk(repo)));
  }
}, 60_000);

// Nothing is counted and every call is awaited, so no git is still running.
afterAll(() => {
  crlf.cleanup();
  lf.cleanup();
});

afterEach(() => {
  reset();
});

const onDisk = (repo: TestRepo, path = PAGE): string =>
  repo.readFile(path).toString("utf8");

/** The page as on disk, with one line added above "## Next". */
function withAddedLine(repo: TestRepo): string {
  const text = onDisk(repo);
  const end = text.includes("\r\n") ? "\r\n" : "\n";
  return text.replace(`## Next`, `${ADDED}${end}${end}## Next`);
}

const turns = () =>
  createFolderTurns({ settled: () => Promise.resolve(undefined) });

function check(
  repo: TestRepo,
  text: string,
  whole = false,
): Promise<CheckOutcome> {
  return createPageChecker(SETUP, turns()).check({
    folder: repo.dir,
    file: join(repo.dir, PAGE),
    text,
    count: false,
    whole,
  });
}

function checked(
  outcome: CheckOutcome,
): Extract<CheckOutcome, { kind: "checked" }> {
  if (outcome.kind !== "checked") {
    throw new Error(`not checked: ${JSON.stringify(outcome)}`);
  }
  return outcome;
}

/** The flags of the added line: the same page checked in both checkouts. */
async function addedLineFlags(): Promise<readonly PageFlag[]> {
  return checked(await check(crlf, withAddedLine(crlf))).flags;
}

describe("a checkout with CRLF line endings", SLOW, () => {
  it("has CRLF on disk where the other checkout has LF", () => {
    for (const path of [
      PAGE,
      ".tulis/variants.yaml",
      "docs/guides/guide-1.md",
    ]) {
      const text = onDisk(crlf, path);
      expect(text).toContain("\r\n");
      expect(text.replaceAll("\r\n", "")).not.toContain("\n");
      expect(onDisk(lf, path)).not.toContain("\r");
    }
  });

  it("flags nothing on a page that was not changed", async () => {
    const text = onDisk(crlf);
    expect(await check(crlf, text)).toMatchObject({
      kind: "checked",
      lines: "changed",
      flags: [],
    });
    // The page does hold a line that would be flagged.
    expect(checked(await check(crlf, text, true)).flags).toMatchObject([
      { start: { line: 2 } },
    ]);
  });

  it("flags an added line exactly as the LF checkout does", async () => {
    const inCrlf = checked(await check(crlf, withAddedLine(crlf)));
    const inLf = checked(await check(lf, withAddedLine(lf)));
    expect(inCrlf.lines).toBe("changed");
    expect(inCrlf.flags.length).toBeGreaterThan(0);
    expect(inCrlf.flags.map(({ start }) => start.line)).toEqual(
      inCrlf.flags.map(() => 4),
    );
    expect(inCrlf).toStrictEqual(inLf);
  });

  it("applies a fix and leaves every other line and ending alone", async () => {
    const text = withAddedLine(crlf);
    const flags = await addedLineFlags();
    const provider: Provider = createQuickFixes({ flags: () => flags });
    const page = openPage(text);
    const line = new Range(4, 0, 4, ADDED.length);
    const found = provider.provideCodeActions(
      page,
      line,
      { only: undefined },
      undefined,
    );
    const actions: unknown[] = Array.isArray(found) ? found : [];
    const action = actions.find((item) => item instanceof CodeAction);
    if (action?.edit === undefined) throw new Error("no flag has a fix");

    expect(await workspace.applyEdit(action.edit)).toBe(true);

    // The capture keeps each line's ending in the list.
    const before = text.split(/(\r\n|\n|\r)/);
    const after = page.getText().split(/(\r\n|\n|\r)/);
    expect(after).toHaveLength(before.length);
    const differs = before.flatMap((part, at) =>
      part === after[at] ? [] : [at],
    );
    expect(differs).toEqual([before.indexOf(ADDED)]);
    expect(after[before.indexOf(ADDED)]).toBe(
      "log in to the SAP portal to begin",
    );
  });

  it("gives the same examples, at the lines of the files on disk", async () => {
    const subject = (await addedLineFlags()).find(
      (flag) => flag.evidence !== undefined,
    )?.evidence?.subject;
    if (subject === undefined) throw new Error("no flag has examples");
    const find = (repo: TestRepo) =>
      createEvidenceFinder(SETUP, turns()).find({
        folder: repo.dir,
        file: join(repo.dir, PAGE),
        subject,
      });

    const inCrlf = await find(crlf);

    expect(inCrlf).toStrictEqual(await find(lf));
    if (inCrlf.kind !== "found") throw new Error("the search failed");
    expect(inCrlf.examples.length).toBeGreaterThan(0);
    for (const { file, line, text } of inCrlf.examples) {
      const lines = readFileSync(join(crlf.dir, file), "utf8").split("\r\n");
      expect(lines[line]).toBe(text);
    }
  });
});
