import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { runCli } from "./run-cli.js";
import { firstPage, capture } from "./test-support.js";

const BOM = String.fromCodePoint(0xfeff);
const PAGE = "docs/guides/new.md";

const repos: TestRepo[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
});

/**
 * Prod has eight pages that say "log in to the SAP portal" and use a sentence
 * case "Next steps" heading. The work branch adds `PAGE` with the given bytes.
 */
async function repoWithPage(page: string): Promise<TestRepo> {
  const repo = await createTestRepo();
  repos.push(repo);
  const files: Record<string, string> = {
    ".tulis/variants.yaml":
      "version: 1\ngroups:\n  - id: log-in\n    kind: verb-noun\n    noun: login\n    verb: log in\n",
  };
  for (let i = 1; i <= 8; i++) {
    files[`docs/guides/guide-${String(i)}.md`] = [
      "# Set up the agent",
      "",
      "## Next steps",
      "",
      "To begin, log in to the SAP portal.",
      "",
      `Then read part ${"x".repeat(i)} of the guide.`,
      "",
    ].join("\n");
  }
  await repo.commit({
    message: "prod docs",
    files,
    date: new Date("2026-01-01T12:00:00Z"),
  });
  await repo.createBranch("work");
  await repo.checkout("work");
  await repo.commit({
    message: "new page",
    files: { [PAGE]: page },
    date: new Date("2026-01-02T12:00:00Z"),
  });
  return repo;
}

async function run(repo: TestRepo, args: readonly string[]) {
  const out = capture(repo.dir);
  const code = await runCli([...args], out.io);
  return { code, stdout: out.stdout(), stderr: out.stderr() };
}

function pageBytes(repo: TestRepo): string {
  return readFileSync(join(repo.dir, PAGE), "utf8");
}

const LF_PAGE = [
  "# New page",
  "",
  "## Next Steps",
  "",
  "Next, login to the app.",
  "",
  "login to the SAP portal to begin",
  "",
].join("\n");

const LF_FIXED = [
  "# New page",
  "",
  "## Next Steps",
  "",
  "Next, log in to the app.",
  "",
  "To begin, log in to the SAP portal.",
  "",
].join("\n");

const SEE = `tulis check ${PAGE} --scope file`;
const LEFT_TEXT = `1 flag needs a person: ${SEE}`;

const SHOWN = [
  PAGE,
  "2 fixes, not saved yet",
  "",
  "  Line 5    - Next, login to the app.",
  "            + Next, log in to the app.",
  "  Line 7    - login to the SAP portal to begin",
  "            + To begin, log in to the SAP portal.",
  "",
  `  Save them     tulis fix ${PAGE} --scope file --write`,
  `  See the rest  ${SEE}  (1 flag needs a person)`,
  "",
].join("\n");

describe("tulis fix end to end", () => {
  it(
    "shows the exact diff and leaves the page alone",
    { timeout: 30_000 },
    async () => {
      const repo = await repoWithPage(LF_PAGE);
      const result = await run(repo, ["fix", "--scope", "file", PAGE]);
      expect(result.code).toBe(0);
      expect(result.stdout).toBe(SHOWN);
      expect(result.stderr).toBe("");
      expect(pageBytes(repo)).toBe(LF_PAGE);
    },
  );

  it(
    "saves the fixes and leaves only the heading flag",
    { timeout: 30_000 },
    async () => {
      const repo = await repoWithPage(LF_PAGE);
      const result = await run(repo, [
        "fix",
        "--scope",
        "file",
        "--write",
        PAGE,
      ]);
      expect(result.code).toBe(0);
      expect(result.stdout).toBe(`${PAGE}\n2 fixes saved. ${LEFT_TEXT}\n`);
      expect(pageBytes(repo)).toBe(LF_FIXED);

      const check = await run(repo, [
        "check",
        "--scope",
        "file",
        "--format",
        "json",
        PAGE,
      ]);
      const flags = firstPage(check.stdout)["flags"];
      const ids = Array.isArray(flags)
        ? flags.map((flag: unknown) =>
            typeof flag === "object" && flag !== null && "checkId" in flag
              ? String(flag.checkId)
              : "",
          )
        : [];
      expect(ids).toEqual(["heading.case.h2plus"]);
    },
  );

  it(
    "keeps the byte order mark and every CRLF line ending",
    { timeout: 30_000 },
    async () => {
      const crlf = (text: string): string =>
        `${BOM}${text.replace(/\n/g, "\r\n")}`;
      const repo = await repoWithPage(crlf(LF_PAGE));
      const shown = await run(repo, ["fix", "--scope", "file", PAGE]);
      expect(shown.code).toBe(0);
      expect(shown.stdout).toBe(SHOWN);
      expect(shown.stdout).not.toContain("\r");
      expect(pageBytes(repo)).toBe(crlf(LF_PAGE));

      const saved = await run(repo, [
        "fix",
        "--scope",
        "file",
        "--write",
        PAGE,
      ]);
      expect(saved.code).toBe(0);
      const after = pageBytes(repo);
      expect(after).toBe(crlf(LF_FIXED));
      expect(after.startsWith(BOM)).toBe(true);
      expect(after.slice(1).split("\r\n")).toHaveLength(
        LF_FIXED.split("\n").length,
      );
      expect(after.replace(/\r\n/g, "")).not.toContain("\n");
    },
  );

  it(
    "leaves a sentence wrapped over two lines and counts it",
    { timeout: 30_000 },
    async () => {
      const wrapped = [
        "# New page",
        "",
        "## Next steps",
        "",
        "Next, login to the app.",
        "",
        "login to the SAP",
        "portal to begin",
        "",
      ].join("\n");
      const repo = await repoWithPage(wrapped);
      const result = await run(repo, [
        "fix",
        "--scope",
        "file",
        "--write",
        PAGE,
      ]);
      expect(result.code).toBe(0);
      const out = result.stdout;
      expect(out).toContain(`${PAGE}\n2 fixes saved.`);
      expect(out).toContain("1 flag needs a person");
      // The wrapped sentence keeps its line break; only the words changed.
      expect(pageBytes(repo)).toBe(
        [
          "# New page",
          "",
          "## Next steps",
          "",
          "Next, log in to the app.",
          "",
          "log in to the SAP",
          "portal to begin",
          "",
        ].join("\n"),
      );
    },
  );

  it(
    "finds nothing to fix on a second run and leaves the file as it was",
    { timeout: 30_000 },
    async () => {
      const repo = await repoWithPage(LF_PAGE);
      await run(repo, ["fix", "--scope", "file", "--write", PAGE]);
      const first = pageBytes(repo);
      const second = await run(repo, [
        "fix",
        "--scope",
        "file",
        "--write",
        PAGE,
      ]);
      expect(second.code).toBe(0);
      expect(second.stdout).toBe(`${PAGE}\nNothing to fix. ${LEFT_TEXT}\n`);
      expect(pageBytes(repo)).toBe(first);
      expect(first).toBe(LF_FIXED);
    },
  );
});

/**
 * Prod has eight pages with the same habits: a `shell` language name, fences
 * made of backticks, no `$ ` prompts, steps that end with a period, headings
 * without a colon, bold labels and `**Note:**` notes. The work branch adds
 * `PAGE` with the given bytes.
 */
async function repoWithHabits(page: string): Promise<TestRepo> {
  const repo = await createTestRepo();
  repos.push(repo);
  const files: Record<string, string> = {};
  for (let i = 1; i <= 8; i++) {
    files[`docs/guides/guide-${String(i)}.md`] = [
      "# Set up the agent",
      "",
      "## Next steps",
      "",
      "> **Note:** Back up your data.",
      "",
      "1. Open the **Settings** menu.",
      "2. Select **Save** in the menu.",
      "",
      "```shell",
      "npm install",
      "npm test",
      "```",
      "",
      `Then read part ${"x".repeat(i)} of the guide.`,
      "",
    ].join("\n");
  }
  await repo.commit({
    message: "prod docs",
    files,
    date: new Date("2026-01-01T12:00:00Z"),
  });
  await repo.createBranch("work");
  await repo.checkout("work");
  await repo.commit({
    message: "new page",
    files: { [PAGE]: page },
    date: new Date("2026-01-02T12:00:00Z"),
  });
  return repo;
}

/** One flag for each of the seven small checks. */
const HABITS_PAGE = [
  "# New page",
  "",
  "## Install the tool:",
  "",
  "> **NOTE:** Back up your data.",
  "",
  "1. Open the **Settings** menu.",
  '2. Select "Save" in the menu',
  "",
  "```sh",
  "$ npm install",
  "$ npm test",
  "```",
  "",
  "Then run the tests:",
  "",
  "~~~",
  "npm run build",
  "~~~",
  "",
].join("\n");

const HABITS_FIXED = [
  "# New page",
  "",
  "## Install the tool",
  "",
  "> **Note:** Back up your data.",
  "",
  "1. Open the **Settings** menu.",
  "2. Select **Save** in the menu.",
  "",
  "```shell",
  "npm install",
  "npm test",
  "```",
  "",
  "Then run the tests:",
  "",
  "```",
  "npm run build",
  "```",
  "",
].join("\n");

const HABITS_SHOWN = [
  PAGE,
  "7 fixes, not saved yet",
  "",
  "  Line 3    - ## Install the tool:",
  "            + ## Install the tool",
  "  Line 5    - > **NOTE:** Back up your data.",
  "            + > **Note:** Back up your data.",
  '  Line 8    - 2. Select "Save" in the menu',
  "            + 2. Select **Save** in the menu.",
  "  Line 10   - ```sh",
  "            + ```shell",
  "  Line 11   - $ npm install",
  "            + npm install",
  "  Line 12   - $ npm test",
  "            + npm test",
  "  Line 17   - ~~~",
  "            + ```",
  "  Line 19   - ~~~",
  "            + ```",
  "",
  `  Save them  tulis fix ${PAGE} --scope file --write`,
  "",
].join("\n");

const SMALL_CHECKS = [
  "heading.end-punct",
  "admonition.label-format",
  "ui.format",
  "procedure.step-end-punct",
  "code.lang-name.shell",
  "code.shell-prompt",
  "code.fence",
];

async function flaggedChecks(repo: TestRepo): Promise<string[]> {
  const check = await run(repo, [
    "check",
    "--scope",
    "file",
    "--format",
    "json",
    PAGE,
  ]);
  const flags = firstPage(check.stdout)["flags"];
  return Array.isArray(flags)
    ? flags.map((flag: unknown) =>
        typeof flag === "object" && flag !== null && "checkId" in flag
          ? String(flag.checkId)
          : "",
      )
    : [];
}

const INDENTED_PAGE = [
  "# New page",
  "",
  "## Install the tool",
  "",
  "```shell",
  "npm install",
  "```",
  "",
  "Then run the tests:",
  "",
  "    npm run build",
  "",
].join("\n");

describe("tulis fix end to end, small fixes", () => {
  it(
    "leaves an indented block alone and still flags it",
    { timeout: 30_000 },
    async () => {
      const repo = await repoWithHabits(INDENTED_PAGE);
      expect(await flaggedChecks(repo)).toEqual(["code.fence"]);

      const shown = await run(repo, ["fix", "--scope", "file", PAGE]);
      expect(shown.code).toBe(0);
      expect(shown.stdout).toContain(`${PAGE}\nNothing to fix.`);
      const saved = await run(repo, [
        "fix",
        "--scope",
        "file",
        "--write",
        PAGE,
      ]);
      expect(saved.code).toBe(0);
      expect(pageBytes(repo)).toBe(INDENTED_PAGE);
      expect(await flaggedChecks(repo)).toEqual(["code.fence"]);
    },
  );

  it(
    "flags the seven checks before, shows the exact diff, and leaves nothing flagged after saving",
    { timeout: 30_000 },
    async () => {
      const repo = await repoWithHabits(HABITS_PAGE);
      expect((await flaggedChecks(repo)).sort()).toEqual(
        [...SMALL_CHECKS].sort(),
      );

      const shown = await run(repo, ["fix", "--scope", "file", PAGE]);
      expect(shown.code).toBe(0);
      expect(shown.stdout).toBe(HABITS_SHOWN);
      expect(shown.stderr).toBe("");
      expect(pageBytes(repo)).toBe(HABITS_PAGE);

      const saved = await run(repo, [
        "fix",
        "--scope",
        "file",
        "--write",
        PAGE,
      ]);
      expect(saved.code).toBe(0);
      expect(saved.stdout).toBe(`${PAGE}\n7 fixes saved.\n`);
      expect(pageBytes(repo)).toBe(HABITS_FIXED);
      expect(await flaggedChecks(repo)).toEqual([]);
    },
  );

  it("keeps every CRLF line ending", { timeout: 30_000 }, async () => {
    const crlf = (text: string): string => text.replace(/\n/g, "\r\n");
    const repo = await repoWithHabits(crlf(HABITS_PAGE));
    expect((await flaggedChecks(repo)).sort()).toEqual(
      [...SMALL_CHECKS].sort(),
    );
    const shown = await run(repo, ["fix", "--scope", "file", PAGE]);
    expect(shown.stdout).toBe(HABITS_SHOWN);
    expect(shown.stdout).not.toContain("\r");

    const saved = await run(repo, ["fix", "--scope", "file", "--write", PAGE]);
    expect(saved.code).toBe(0);
    const after = pageBytes(repo);
    expect(after).toBe(crlf(HABITS_FIXED));
    expect(after.replace(/\r\n/g, "")).not.toContain("\n");
    expect(await flaggedChecks(repo)).toEqual([]);
  });
});

describe("tulis fix --format json on a page with a sentence rewrite", () => {
  it(
    "lists the word the rewrite covers as inside it, and check agrees",
    { timeout: 30_000 },
    async () => {
      const repo = await repoWithPage(LF_PAGE);
      const json = await run(repo, ["fix", PAGE, "--format", "json"]);
      const covered = {
        checkId: "term.log-in.verb",
        name: "Wording: Log in (verb)",
        range: { start: { line: 7, col: 1 }, end: { line: 7, col: 6 } },
      };
      expect(JSON.parse(json.stdout)).toMatchObject({
        fixed: 2,
        left: 1,
        insideRewrite: [covered],
        fixes: [
          { checkId: "term.log-in.verb" },
          {
            checkId: "template.rewrite",
            name: "Common sentence pattern",
            edits: [
              {
                oldText: "login to the SAP portal to begin",
                newText: "To begin, log in to the SAP portal.",
              },
            ],
          },
        ],
        notFixed: [{ reason: "no-automatic-fix" }],
      });
      const check = await run(repo, ["check", PAGE, "--format", "json"]);
      const flags = firstPage(check.stdout)["flags"] as {
        checkId: string;
        fixable: boolean;
      }[];
      expect(flags.map((flag) => [flag.checkId, flag.fixable])).toEqual([
        ["heading.case.h2plus", false],
        ["term.log-in.verb", true],
        ["term.log-in.verb", false],
        ["template.rewrite", true],
      ]);
    },
  );
});
