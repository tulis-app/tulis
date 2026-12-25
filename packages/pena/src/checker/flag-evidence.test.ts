import { existsSync } from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import type { TulisConfig } from "../config/config-types.js";
import type { VariantGroup } from "../config/variants-types.js";
import { findGit } from "../git/find-git.js";
import { createGitRunner } from "../git/git-runner.js";
import { buildIndex, type BuiltIndex } from "../indexer/build-index.js";
import type { ReportValue } from "../report/report-model.js";
import { flagOf, rewriteOf } from "../test-support/fix-fixtures.js";
import type { CheckFlag, CheckVerdict, CountsScope } from "./check-model.js";
import { checkPage } from "./check-page.js";
import { collectCheckEvidence } from "./collect-check-evidence.js";
import {
  collectFlagEvidence,
  countValues,
  evidenceSubjectFor,
  readExampleDoc,
  type EvidenceExample,
  type EvidenceSubject,
} from "./flag-evidence.js";
import type { PageCheckRepo } from "./page-session.js";

// Each repo is indexed through git and a worker thread.
const T = 60_000;
const BOM = String.fromCodePoint(0xfeff);
const H2 = "heading.case.h2plus";
const TERM = "term.sign-in";
const PAGE = "learn/page.md";

const CONFIG: TulisConfig = {
  ...DEFAULT_CONFIG,
  docTypes: { frontmatterKey: "type", rules: [] },
};
const GROUPS: VariantGroup[] = [
  {
    id: "sign-in",
    kind: "synonym",
    variants: ["log in", "login"],
    source: "team",
  },
];

/** A guide or reference page using every habit the tests ask about. */
function doc(type: string, name: string): string {
  return [
    "---",
    `type: ${type}`,
    "---",
    "",
    "# Title",
    "",
    "You log in first.",
    "",
    `To begin, open the \`${name}\` and wait.`,
    "",
    "## Install the agent",
    "",
  ].join("\n");
}

const CRLF_DOC = BOM + doc("guide", "crlf").replaceAll("\n", "\r\n");

const FILES: Record<string, string> = {
  [PAGE]: doc("guide", "page"),
  "learn/a.md": doc("guide", "a"),
  "learn/b.md": CRLF_DOC,
  "learn/c.md": doc("ref", "c"),
  "docs/d.md": doc("guide", "d"),
  "docs/e.md": doc("guide", "e"),
  "docs/f.md": doc("guide", "f"),
  "docs/g.md": doc("guide", "g"),
  "docs/h.md": doc("ref", "h"),
};

let repo: TestRepo;
let pageRepo: PageCheckRepo;
let index: BuiltIndex;
let templateHash: string;

beforeAll(async () => {
  repo = await createTestRepo();
  await repo.commit({ message: "docs", files: FILES });
  pageRepo = {
    root: repo.dir,
    runner: createGitRunner(await findGit(), repo.dir),
    config: CONFIG,
    groups: GROUPS,
  };
  index = await buildIndex({
    runner: pageRepo.runner,
    config: CONFIG,
    groups: GROUPS,
    workers: 1,
  });
  const template = [...index.templates.repo].find(([, count]) =>
    count.text.startsWith("To begin, open the"),
  );
  if (template === undefined) throw new Error("fixture template missing");
  templateHash = template[0];
}, T);

afterAll(() => {
  repo.cleanup();
});

function value(name: string, docs: number): ReportValue {
  return {
    value: name,
    observations: docs,
    docs,
    share: 0,
    evidence: [],
    spelling: undefined,
  };
}

/** A flag where the page has `written` and the house style is `winner`. */
function termFlag(
  written: string,
  winner: string,
  values: readonly ReportValue[],
  otherValues = 0,
  verdict: Partial<CheckVerdict> = {},
): CheckFlag {
  const base = flagOf(TERM, written, winner, 0, 5);
  return {
    ...base,
    verdict: {
      ...base.verdict,
      decision: { ...base.verdict.decision, values, otherValues },
      ...verdict,
    },
  };
}

describe("evidenceSubjectFor", () => {
  it("names the check, the house style and the doc type of a flag", () => {
    const flag = termFlag("login", "log in", [], 0, {
      scope: { kind: "doc-type", docType: "guide" },
    });
    expect(evidenceSubjectFor(flag)).toEqual({
      kind: "value",
      dimension: TERM,
      value: "log in",
      docType: "guide",
    });
  });

  it("has no doc type when the docs of every type count", () => {
    expect(evidenceSubjectFor(termFlag("login", "log in", []))).toEqual({
      kind: "value",
      dimension: TERM,
      value: "log in",
      docType: undefined,
    });
  });

  it("names the sentence pattern of a rewrite", () => {
    expect(evidenceSubjectFor(rewriteOf(0, 1, "a", "b"))).toEqual({
      kind: "template",
      hash: "h",
    });
  });
});

describe("countValues", () => {
  const VALUES = [
    value("log on", 9),
    value("sign in", 4),
    value("log in", 3),
    value("login", 2),
  ];

  it("lists the winner, then the writer's value, then the others", () => {
    expect(countValues(termFlag("login", "log in", VALUES), 9)).toEqual([
      { text: '"log in"', docs: 3 },
      { text: '"login"', docs: 2 },
      { text: '"log on"', docs: 9 },
      { text: '"sign in"', docs: 4 },
    ]);
  });

  it("gives at most as many as asked", () => {
    const flag = termFlag("login", "log in", VALUES);
    expect(countValues(flag, 3).map((c) => c.text)).toEqual([
      '"log in"',
      '"login"',
      '"log on"',
    ]);
    expect(countValues(flag, 0)).toEqual([]);
  });

  it("counts 0 docs for a chosen term or a written value no doc uses", () => {
    const flag = termFlag("login", "log in", [value("log on", 9)]);
    expect(countValues(flag, 9)).toEqual([
      { text: '"log in"', docs: 0 },
      { text: '"login"', docs: 0 },
      { text: '"log on"', docs: 9 },
    ]);
  });

  it("leaves out an unknown count when the list was shortened", () => {
    const flag = termFlag("login", "log in", [value("log on", 9)], 1);
    expect(countValues(flag, 1)).toEqual([{ text: '"log on"', docs: 9 }]);
    expect(countValues(flag, 9)).toEqual([{ text: '"log on"', docs: 9 }]);
  });

  it("never lists a value twice", () => {
    const flag = termFlag("log in", "log in", [value("log in", 3)]);
    expect(countValues(flag, 9)).toEqual([{ text: '"log in"', docs: 3 }]);
  });

  it("keeps two values that are shown the same", () => {
    const esc = String.fromCodePoint(0x1b);
    const bell = String.fromCodePoint(0x07);
    const flag = termFlag(`a${esc}`, `a${bell}`, []);
    expect(countValues(flag, 9)).toEqual([
      { text: '"a?"', docs: 0 },
      { text: '"a?"', docs: 0 },
    ]);
  });

  it("words a style value by its name", () => {
    const flag = flagOf(H2, "title", "sentence", 0, 5);
    const [first] = countValues(flag, 1);
    expect(first?.text).toBe("Sentence case");
  });
});

function pageText(type: string): string {
  return [
    "---",
    `type: ${type}`,
    "---",
    "",
    "# Title",
    "",
    "You login first.",
    "",
    "## Plugin Hook Names",
    "",
  ].join("\n");
}

function flagFor(dimension: string, type = "guide"): CheckFlag {
  const result = checkPage({
    index,
    config: CONFIG,
    groups: GROUPS,
    path: PAGE,
    text: pageText(type),
    syntax: "markdown",
  });
  if (result.kind !== "checked") throw new Error("expected checked");
  const flag = result.outcome.flags.find((f) =>
    f.observation.dimension.startsWith(dimension),
  );
  if (flag === undefined) throw new Error(`expected a ${dimension} flag`);
  return flag;
}

function collect(
  subject: EvidenceSubject,
): Promise<readonly EvidenceExample[]> {
  return collectFlagEvidence({
    repo: pageRepo,
    index,
    pagePath: PAGE,
    subject,
  });
}

function withoutBlobIds(examples: readonly EvidenceExample[]): unknown[] {
  return examples.map(({ file, line, text }) => ({ file, line, text }));
}

const WHOLE_REPO: CountsScope = { kind: "repo", reason: "no-doc-type" };

/** The subject gives the lines the check's own collection gives for `scope`. */
async function expectSameAsCheck(
  subject: EvidenceSubject,
  scope: CountsScope = WHOLE_REPO,
): Promise<readonly EvidenceExample[]> {
  const common = {
    runner: pageRepo.runner,
    groups: GROUPS,
    index,
    pagePath: PAGE,
  };
  let expected;
  if (subject.kind === "template") {
    const evidence = await collectCheckEvidence({
      ...common,
      requests: [],
      templates: { hashes: [subject.hash], maxFileSize: CONFIG.maxFileSize },
    });
    expected = evidence.getTemplate(subject.hash);
  } else {
    const request = {
      dimension: subject.dimension,
      value: subject.value,
      scope,
    };
    const evidence = await collectCheckEvidence({
      ...common,
      requests: [request],
    });
    expected = evidence.get(request);
  }
  const examples = await collect(subject);
  expect(examples.length).toBeGreaterThan(0);
  expect(withoutBlobIds(examples)).toEqual(expected);
  for (const example of examples) {
    expect(example.file).not.toBe(PAGE);
    const read = await readExampleDoc({
      repo: pageRepo,
      file: example.file,
      blobId: example.blobId,
    });
    const line = read?.text.split(/\r?\n/)[example.line - 1];
    expect(line).toContain(example.text);
  }
  return examples;
}

describe("collectFlagEvidence", () => {
  it("gives the examples of a word choice", { timeout: T }, async () => {
    const flag = flagFor(TERM);
    const { scope } = flag.verdict;
    expect(scope).toEqual({ kind: "doc-type", docType: "guide" });
    const subject = evidenceSubjectFor(flag);
    expect(subject).toMatchObject({ value: "log in" });
    await expectSameAsCheck(subject, scope);
  });

  it("gives the examples of a style value", { timeout: T }, async () => {
    const flag = flagFor(H2);
    const { scope } = flag.verdict;
    expect(scope).toEqual({ kind: "doc-type", docType: "guide" });
    await expectSameAsCheck(evidenceSubjectFor(flag), scope);
  });

  it.each([
    ["ref", "too-few-docs-in-doc-type"],
    ["blog", "doc-type-not-in-prod"],
  ])(
    "uses every doc for a page of type %s, as the check did",
    { timeout: T },
    async (type, reason) => {
      const flag = flagFor(H2, type);
      const { scope } = flag.verdict;
      expect(scope).toEqual({ kind: "repo", reason });
      await expectSameAsCheck(evidenceSubjectFor(flag), scope);
    },
  );

  it("keeps to one doc type when asked", { timeout: T }, async () => {
    const subject: EvidenceSubject = {
      kind: "value",
      dimension: H2,
      value: "sentence",
      docType: "ref",
    };
    const examples = await expectSameAsCheck(subject, {
      kind: "doc-type",
      docType: "ref",
    });
    expect(examples.map((e) => e.file)).toEqual(["learn/c.md", "docs/h.md"]);
  });

  it("looks at every doc type without one", { timeout: T }, async () => {
    const examples = await expectSameAsCheck({
      kind: "value",
      dimension: H2,
      value: "sentence",
      docType: undefined,
    });
    expect(examples).toHaveLength(5);
  });

  it("gives the examples of a sentence pattern", { timeout: T }, async () => {
    const examples = await expectSameAsCheck({
      kind: "template",
      hash: templateHash,
    });
    expect(examples).toHaveLength(5);
  });

  it("reads no sentence from a doc over the size limit", async () => {
    const config = { ...CONFIG, maxFileSize: 10 };
    await expect(
      collectFlagEvidence({
        repo: { ...pageRepo, config },
        index,
        pagePath: PAGE,
        subject: { kind: "template", hash: templateHash },
      }),
    ).resolves.toEqual([]);
  });

  it("gives nothing for a subject the docs never use", async () => {
    await expect(
      collect({ kind: "template", hash: "unknown" }),
    ).resolves.toEqual([]);
    await expect(
      collect({
        kind: "value",
        dimension: "term.other",
        value: "x",
        docType: undefined,
      }),
    ).resolves.toEqual([]);
  });
});

describe("readExampleDoc", () => {
  async function blobIdOf(file: string): Promise<string> {
    return (await repo.git(["rev-parse", `HEAD:${file}`])).trim();
  }

  async function read(
    file: string,
    blobFrom = file,
  ): ReturnType<typeof readExampleDoc> {
    return readExampleDoc({
      repo: pageRepo,
      file,
      blobId: await blobIdOf(blobFrom),
    });
  }

  it("drops the byte order mark and keeps CRLF", async () => {
    await expect(read("learn/b.md")).resolves.toEqual({
      text: CRLF_DOC.slice(BOM.length),
      ownCopy: join(repo.dir, "learn", "b.md"),
    });
  });

  it("gives the main branch's text for a doc changed on disk", async () => {
    repo.writeFile("docs/d.md", "Changed.\n");
    const found = await read("docs/d.md");
    repo.writeFile("docs/d.md", doc("guide", "d"));
    expect(found?.text).toBe(doc("guide", "d"));
    expect(found?.ownCopy).toBe(join(repo.dir, "docs", "d.md"));
  });

  it("has no own copy for a doc the working tree lacks", async () => {
    await expect(read("docs/gone.md", "docs/e.md")).resolves.toEqual({
      text: doc("guide", "e"),
      ownCopy: undefined,
    });
  });

  it.skipIf(!existsSync(import.meta.filename.toUpperCase()))(
    "uses the spelling on disk where the disk ignores case",
    async () => {
      const found = await read("DOCS/E.md", "docs/e.md");
      expect(found?.ownCopy).toBe(join(repo.dir, "docs", "e.md"));
    },
  );
});
