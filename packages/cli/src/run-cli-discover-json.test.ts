import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TestRepo } from "@tulis/testkit";
import {
  exampleKey,
  renderReviewFile,
  type ProposedGroup,
  type ReviewDecision,
} from "@tulis/pena";
import { discoverFields } from "./commands/discover-json.js";
import {
  joinedFiles,
  makeWorkFolder,
  plainFiles,
  repoWith,
  spacedFiles,
} from "./discover-test-support.js";
import { repoTruncatedMessage } from "./messages.js";
import { runCli } from "./run-cli.js";
import { capture, type Captured } from "./test-support.js";
import { readCliVersion } from "./version.js";

const forced = vi.hoisted(() => ({ truncated: false }));
vi.mock("@tulis/pena", async (importOriginal) => {
  const pena = await importOriginal<typeof import("@tulis/pena")>();
  return {
    ...pena,
    collectRepoSpellings: async (
      ...args: Parameters<typeof pena.collectRepoSpellings>
    ) => {
      const collected = await pena.collectRepoSpellings(...args);
      return forced.truncated ? { ...collected, truncated: true } : collected;
    },
  };
});

const repos: TestRepo[] = [];
const folders: { cleanup: () => void }[] = [];
afterEach(() => {
  forced.truncated = false;
  for (const repo of repos.splice(0)) repo.cleanup();
  for (const folder of folders.splice(0)) folder.cleanup();
});

const BIDI = String.fromCodePoint(0x202e);
const FILE = "discovery-review.yaml";
const JSON_FLAG = ["--format", "json"];

async function repo(
  files: Readonly<Record<string, string>>,
): Promise<TestRepo> {
  const made = await repoWith(files);
  repos.push(made);
  return made;
}

function workFolder(): string {
  const made = makeWorkFolder();
  folders.push(made);
  return made.dir;
}

/** The one object on stdout, with the time taken set to 0. */
function printed(run: Captured): unknown {
  expect(run.stdout().startsWith("{\n")).toBe(true);
  const parsed: unknown = JSON.parse(run.stdout());
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("expected an object");
  }
  return "elapsedMs" in parsed ? { ...parsed, elapsedMs: 0 } : parsed;
}

function result(
  fields: Readonly<Record<string, unknown>>,
  warnings: readonly string[] = [],
) {
  return {
    schemaVersion: 1,
    tulisVersion: readCliVersion(),
    command: "discover",
    elapsedMs: 0,
    warnings,
    ...fields,
  };
}

async function repoFields(made: TestRepo, name: string) {
  return {
    name,
    prodCommit: (await made.git(["rev-parse", "HEAD"])).trim(),
    docsListed: 2,
    docsCounted: 2,
    skipped: 0,
    skippedByReason: [],
    truncated: false,
  };
}

/** One spelling used twice in each of two docs of one repo. */
function spelled(
  spelling: string,
  name: string,
  line: number,
  column: number,
  text: string,
) {
  return {
    spelling,
    repos: [
      {
        repo: name,
        uses: 4,
        docs: 2,
        examples: [{ file: "docs/page-1.md", line, column, text }],
      },
    ],
    forms: [],
  };
}

/** The first two of the pages, enough for a word to count. */
function twoPages(files: Readonly<Record<string, string>>) {
  return Object.fromEntries(Object.entries(files).slice(0, 2));
}

/** The text of an earlier review file that holds these decisions. */
function decidedReview(
  decided: readonly (readonly [string, ReviewDecision, ProposedGroup])[],
): string {
  const candidates = decided.map(([key, decision, group]) => ({
    key,
    decision,
    group,
    reposWithVariation: 0,
    reposUsing: 0,
    uses: 0,
    spellings: [],
    notFound: true,
  }));
  return renderReviewFile(
    { repos: [], candidates, added: [] },
    { generatedOn: "2026-01-01" },
  );
}

// The IDs differ from the keys, as when a reviewer renames a group.
const SETUP_GROUP = {
  id: "setup-words",
  kind: "verb-noun",
  noun: "setup",
  verb: "set up",
} as const;
const DROPDOWN_GROUP = {
  id: "dropdown-words",
  kind: "synonym",
  variants: ["drop-down", "dropdown"],
} as const;

const SETUP_SPELLINGS = [
  spelled(
    "set up",
    "repo",
    3,
    7,
    "First set up the agent. Then set up the tool.",
  ),
  spelled("setup", "repo (2)", 3, 9, "Run the setup now. The setup is short."),
];
const DROPDOWN_SPELLINGS = [
  spelled(
    "drop-down",
    "repo",
    5,
    19,
    "Pick one from the drop-down. Close the drop-down.",
  ),
  spelled(
    "dropdown",
    "repo (2)",
    5,
    19,
    "Pick one from the dropdown. Close the dropdown.",
  ),
];

describe("tulis discover --format json", () => {
  it(
    "reports two repos and a kept decision, and saves the same file as text mode",
    { timeout: 120_000 },
    async () => {
      const a = await repo(twoPages(spacedFiles()));
      const b = await repo(twoPages(joinedFiles()));
      const args = ["discover", a.dir, b.dir];
      const earlier = decidedReview([["setup", "accept", SETUP_GROUP]]);
      const textCwd = workFolder();
      const cwd = workFolder();
      writeFileSync(join(textCwd, FILE), earlier);
      writeFileSync(join(cwd, FILE), earlier);
      expect(await runCli(args, capture(textCwd).io)).toBe(0);
      const run = capture(cwd);
      expect(await runCli([...args, ...JSON_FLAG], run.io)).toBe(0);
      expect(run.stderr()).toBe("");
      const saved = readFileSync(join(cwd, FILE), "utf8");
      expect(saved).not.toBe(earlier);
      expect(saved).toBe(readFileSync(join(textCwd, FILE), "utf8"));
      const counts = { uses: 8, reposUsing: 2, reposWithVariation: 0 };
      expect(printed(run)).toEqual(
        result({
          reviewFile: FILE,
          kept: 1,
          notFound: 0,
          undecided: true,
          repos: [await repoFields(a, "repo"), await repoFields(b, "repo (2)")],
          notFoundGroups: [],
          groups: [
            {
              key: "dropdown",
              id: "dropdown",
              kind: "spelling",
              ...counts,
              spellings: DROPDOWN_SPELLINGS,
              decision: null,
            },
            {
              key: "setup",
              id: "setup-words",
              kind: "verb-noun",
              ...counts,
              spellings: SETUP_SPELLINGS,
              decision: { decision: "accept", ...SETUP_GROUP },
            },
          ],
        }),
      );
    },
  );

  it(
    "lists the decided groups it no longer finds",
    { timeout: 120_000 },
    async () => {
      const a = await repo(twoPages(plainFiles()));
      const cwd = workFolder();
      const earlier = decidedReview([
        ["dropdown", "reject", DROPDOWN_GROUP],
        ["setup", "accept", SETUP_GROUP],
      ]);
      writeFileSync(join(cwd, FILE), earlier);
      const run = capture(cwd);
      expect(await runCli(["discover", a.dir, ...JSON_FLAG], run.io)).toBe(0);
      expect(printed(run)).toEqual(
        result({
          reviewFile: FILE,
          kept: 2,
          notFound: 2,
          undecided: false,
          repos: [await repoFields(a, "repo")],
          notFoundGroups: [
            {
              key: "dropdown",
              id: "dropdown-words",
              decision: { decision: "reject", ...DROPDOWN_GROUP },
            },
            {
              key: "setup",
              id: "setup-words",
              decision: { decision: "accept", ...SETUP_GROUP },
            },
          ],
          groups: [],
        }),
      );
    },
  );

  it("keeps the same folder notice, team file notes and skips out of stderr", async () => {
    const a = await repo({
      ...spacedFiles(),
      ".tulis/config.yaml": "version: 1\nmaxFileSize: 1KB\nnope: 1\n",
      "docs/big.md": `# Big\n\n${"word ".repeat(400)}\n`,
    });
    const args = ["discover", a.dir, a.dir];
    const text = capture(workFolder());
    expect(await runCli(args, text.io)).toBe(0);
    const notes = text.stderr().split("\n").slice(0, -1);
    expect(notes).toHaveLength(2);
    const run = capture(workFolder());
    expect(await runCli([...args, ...JSON_FLAG], run.io)).toBe(0);
    expect(run.stderr()).toBe("");
    expect(printed(run)).toMatchObject({
      warnings: notes,
      repos: [
        {
          docsListed: 4,
          docsCounted: 3,
          skipped: 1,
          skippedByReason: [{ reason: "too-large", docs: 1 }],
        },
      ],
    });
  });

  it.skipIf(process.platform === "win32")(
    "gives a hostile path, example line, spelling and --out back as they are",
    async () => {
      const path = `docs/q"uote ${BIDI}<x>.md`;
      const line = `Set the d\u00e9j\u00e0-vu "flag" </script> ::error::x.`;
      const page = `# Page\n\n${line}\n\n${line}\n`;
      const plain =
        "# Other\n\nThe d\u00e9j\u00e0vu flag. The d\u00e9j\u00e0vu flag.\n";
      const a = await repo({
        [path]: page,
        "docs/two.md": page,
        "docs/three.md": plain,
        "docs/four.md": plain,
      });
      const out = `re"view${BIDI}.yaml`;
      const run = capture(workFolder());
      expect(
        await runCli(["discover", a.dir, "--out", out, ...JSON_FLAG], run.io),
      ).toBe(0);
      expect(printed(run)).toMatchObject({
        reviewFile: out,
        groups: [
          {
            spellings: [
              {
                spelling: "d\u00e9j\u00e0-vu",
                repos: [{ examples: [{ file: path, line: 3, text: line }] }],
              },
              { spelling: "d\u00e9j\u00e0vu" },
            ],
          },
        ],
      });
    },
  );

  it("keeps the first repo's notes when a later folder stops the run", async () => {
    const a = await repo({
      ...spacedFiles(),
      ".tulis/config.yaml": "version: 1\nnope: 1\n",
    });
    const plainFolder = workFolder();
    const args = ["discover", a.dir, plainFolder];
    const text = capture(workFolder());
    expect(await runCli(args, text.io)).toBe(2);
    const [note = "", ...rest] = text.stderr().split("\n").slice(0, -1);
    expect(note).toContain("nope");
    const run = capture(workFolder());
    expect(await runCli([...args, ...JSON_FLAG], run.io)).toBe(2);
    expect(run.stderr()).toBe(text.stderr());
    expect(printed(run)).toEqual({
      schemaVersion: 1,
      tulisVersion: readCliVersion(),
      command: "discover",
      warnings: [note],
      error: { code: "not-a-git-repo", message: rest.join("\n") },
    });
  });

  it("says in warnings that a repo has too many spellings to count", async () => {
    const a = await repo(spacedFiles());
    forced.truncated = true;
    const text = capture(workFolder());
    expect(await runCli(["discover", a.dir], text.io)).toBe(0);
    const notice = repoTruncatedMessage("repo");
    expect(text.stderr()).toBe(`${notice}\n`);
    const run = capture(workFolder());
    expect(await runCli(["discover", a.dir, ...JSON_FLAG], run.io)).toBe(0);
    expect(run.stderr()).toBe("");
    expect(printed(run)).toMatchObject({
      warnings: [notice],
      repos: [{ name: "repo", truncated: true }],
    });
  });

  it("gives other forms, each repo's own line, and null for a line not read", () => {
    const ref = (path: string) => ({
      path,
      blobId: "ab".repeat(20),
      line: 3,
      column: 7,
    });
    const count = (path: string, name = "repo") => ({
      repo: name,
      uses: 2,
      docs: 1,
      examples: [ref(path)],
    });
    const fields = discoverFields({
      reviewFile: FILE,
      kept: 0,
      notFound: 0,
      undecided: true,
      repos: [],
      candidates: [
        {
          key: "dropdown",
          kind: "spelling",
          uses: 4,
          reposUsing: 1,
          reposWithVariation: 1,
          spellings: [
            {
              spelling: "dropdown",
              repos: [count("docs/a.md"), count("docs/a.md", "repo (2)")],
              forms: [{ spelling: "dropdowns", repos: [count("docs/b.md")] }],
            },
          ],
        },
      ],
      review: { repos: [], candidates: [], added: [] },
      exampleLines: new Map([
        [
          "repo (2)",
          new Map([[exampleKey(ref("docs/a.md")), "Its own line."]]),
        ],
      ]),
    });
    const counted = (
      file: string,
      name = "repo",
      text: string | null = null,
    ) => ({
      repo: name,
      uses: 2,
      docs: 1,
      examples: [{ file, line: 3, column: 7, text }],
    });
    expect(fields.groups[0]?.spellings).toEqual([
      {
        spelling: "dropdown",
        repos: [
          counted("docs/a.md"),
          counted("docs/a.md", "repo (2)", "Its own line."),
        ],
        forms: [{ spelling: "dropdowns", repos: [counted("docs/b.md")] }],
      },
    ]);
  });

  it("fails with the review file's problems", async () => {
    const a = await repo(spacedFiles());
    const cwd = workFolder();
    writeFileSync(join(cwd, FILE), "version: 1\ncandidates: 5\n");
    const args = ["discover", a.dir];
    const text = capture(cwd);
    expect(await runCli(args, text.io)).toBe(2);
    const message = text.stderr().slice(0, -1);
    expect(message.split("\n").length).toBeGreaterThan(1);
    const run = capture(cwd);
    expect(await runCli([...args, ...JSON_FLAG], run.io)).toBe(2);
    expect(run.stderr()).toBe(text.stderr());
    expect(printed(run)).toEqual({
      schemaVersion: 1,
      tulisVersion: readCliVersion(),
      command: "discover",
      warnings: [],
      error: { code: "review-file-problem", message },
    });
  });
});
