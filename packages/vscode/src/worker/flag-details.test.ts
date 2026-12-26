import { join } from "node:path";
import {
  applyFixEdits,
  createPageLocator,
  planFlagFix,
  type CheckFlag,
  type SessionPageCheck,
  type TemplateRewrite,
} from "@tulis/pena";
import {
  createTestRepo,
  expectLinearTime,
  type TestRepo,
} from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createFlagDescriber } from "./flag-details.js";
import { createFolderTurns } from "./folder-turns.js";
import { parseReply, type FlagFix, type PageFlag } from "./messages.js";
import { createPageChecker, pageFlags } from "./page-checker.js";

type Checked = Extract<SessionPageCheck, { kind: "checked" }>["page"];

/** Keeps what the engine found, so the edits can be compared with its own. */
const control = vi.hoisted((): { pages: unknown[] } => ({ pages: [] }));

vi.mock("@tulis/pena", async (importOriginal) => {
  const pena = await importOriginal<typeof import("@tulis/pena")>();
  return {
    ...pena,
    checkSessionPage: async (
      ...args: Parameters<typeof pena.checkSessionPage>
    ): ReturnType<typeof pena.checkSessionPage> => {
      const result = await pena.checkSessionPage(...args);
      if (result.kind === "checked") control.pages.push(result.page);
      return result;
    },
  };
});

// Each check reads a repo through git, and the first one learns it.
const SLOW = { timeout: 30_000 };

const BOM = String.fromCodePoint(0xfeff);
const BIDI = String.fromCodePoint(0x202e);
const BELL = String.fromCodePoint(7);
const FACE = String.fromCodePoint(0x1f600);
const LINK = "[x](command:evil)";
const LONG_WORD = "w".repeat(90);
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
  - id: team-long
    kind: synonym
    variants: [doodad, ${LONG_WORD}]
    preferred: ${LONG_WORD}
`;

const SENTENCE = "To begin, log in to the SAP portal.";
const HOSTILE_SENTENCE = `To begin, log in to the ${LINK} ${BIDI}SAP portal${BELL}.`;

function guide(number: number, sentence: string): string {
  return [
    "# Set up the agent",
    "",
    sentence,
    "",
    "## Save your work",
    "",
    "1. Click **Save**.",
    "2. Click **Close**.",
    "3. Wait.",
    "",
    "```bash",
    `$ npm run part${String(number)}`,
    "```",
    "",
  ].join("\n");
}

const DRIFT = [
  "# New page",
  "",
  "login to the SAP portal to begin",
  "",
  "## Save Your Work Now",
  "",
  '1. Click "Save" now',
  "",
  "Open the gizmo.",
  "",
  "```bash",
  "npm test",
  "```",
  "",
].join("\n");

const HOSTILE = [
  "# New page",
  "",
  `login to the SAP portal${BIDI}${BELL} to begin`,
  "",
  `## Save Your ${LINK}${BIDI} Work`,
  "",
  `1. Click "Save ${LINK}${BIDI}${BELL}" now`,
  "",
  `Open the gizmo ${LINK}${BIDI} and the doodad ${"y".repeat(30_000)}.`,
  "",
].join("\n");

/** A repo of eight guides that all hold `sentence`. */
async function houseRepo(sentence: string): Promise<TestRepo> {
  const made = await createTestRepo();
  const files: Record<string, string> = { ".tulis/variants.yaml": TEAM_WORDS };
  for (let number = 1; number <= 8; number += 1) {
    files[`docs/guides/guide-${String(number)}.md`] = guide(number, sentence);
  }
  await made.commit({ message: "docs", files });
  made.writeFile(PAGE, "# Saved\n");
  return made;
}

let repo: TestRepo;
let hostile: TestRepo;

beforeAll(async () => {
  repo = await houseRepo(SENTENCE);
  hostile = await houseRepo(HOSTILE_SENTENCE);
}, 60_000);

afterAll(() => {
  repo.cleanup();
  hostile.cleanup();
});

interface Result {
  readonly flags: readonly PageFlag[];
  readonly page: Checked;
}

async function check(text: string, docs = repo): Promise<Result> {
  const checker = createPageChecker(
    { gitPath: undefined },
    createFolderTurns({ settled: () => Promise.resolve() }),
  );
  control.pages.length = 0;
  const file = join(docs.dir, PAGE);
  const request = { folder: docs.dir, file, text, count: false, whole: false };
  const outcome = await checker.check(request);
  // The extension's own check accepts the answer, and changes nothing in it.
  const reply = { kind: "check-reply", id: 1, outcome };
  expect(parseReply(reply)).toStrictEqual(reply);
  const page = control.pages[0] as Checked | undefined;
  if (outcome.kind !== "checked" || page === undefined) {
    throw new Error(`not checked: ${outcome.kind}`);
  }
  return { flags: outcome.flags, page };
}

/** The page with a flag's edits put in, read the way the editor counts. */
function apply(text: string, fix: FlagFix): string {
  if (fix.kind !== "edits") throw new Error("no edits");
  const starts = [0];
  for (const line of text.split("\n")) {
    starts.push((starts.at(-1) ?? 0) + line.length + 1);
  }
  let out = text;
  for (const { start, end, before, after } of [...fix.edits].reverse()) {
    const from = (starts[start.line] ?? 0) + start.character;
    const to = (starts[end.line] ?? 0) + end.character;
    expect(text.slice(from, to)).toBe(before);
    out = out.slice(0, from) + after + out.slice(to);
  }
  return out;
}

function named(flags: readonly PageFlag[], name: string): PageFlag {
  const flag = flags.find((found) => found.details.name === name);
  if (flag === undefined) throw new Error(`no flag named ${name}`);
  return flag;
}

/** Each flag's edits give the page that the engine's own edits give. */
function sameAsEngine(text: string, { flags, page }: Result): void {
  const describe = createFlagDescriber({
    text,
    docType: undefined,
    locate: createPageLocator(text),
  });
  const subjects: (CheckFlag | TemplateRewrite)[] = [
    ...page.outcome.flags,
    ...page.rewrites,
  ];
  let fixed = 0;
  for (const subject of subjects) {
    const planned = planFlagFix(subject, text);
    const { fix } = describe(subject);
    if (planned === undefined) {
      expect(fix).toEqual({ kind: "none" });
      continue;
    }
    fixed += 1;
    expect(apply(text, fix)).toBe(applyFixEdits(text, planned));
  }
  expect(flags.filter((flag) => flag.fix.kind === "edits")).toHaveLength(fixed);
}

const SHOWN = [
  "Wording: Log in (verb)",
  "Common sentence pattern",
  "Lower heading case",
  "UI label format",
  "Step end punctuation",
  "Wording: Team widget",
  "Shell prompt",
];

describe("what a flag says and how it is fixed", SLOW, () => {
  it.each([
    ["LF", DRIFT],
    ["CRLF", DRIFT.replaceAll("\n", "\r\n")],
    ["a byte order mark", `${BOM}${DRIFT}`],
    ["a byte order mark and CRLF", `${BOM}${DRIFT.replaceAll("\n", "\r\n")}`],
  ])("matches the engine's edits with %s", async (_name, text) => {
    const result = await check(text);
    expect(result.flags.map((flag) => flag.details.name).sort()).toEqual(
      [...SHOWN].sort(),
    );
    sameAsEngine(text, result);
  });

  it("changes a word, and names the word it changes to", async () => {
    const { flags } = await check(DRIFT);
    const flag = named(flags, "Wording: Log in (verb)");
    expect(flag.details).toEqual({
      name: "Wording: Log in (verb)",
      youWrote: '"login"',
      target: { kind: "house-style", text: '"log in"' },
      usedIn: '8 of 8 "docs" docs',
    });
    expect(flag.fix).toMatchObject({
      kind: "edits",
      title: 'Tulis: change to "log in"',
    });
    expect(apply(DRIFT, flag.fix)).toContain("\n\nlog in to the SAP");
  });

  it("adds a step's full stop after the end of the flag", async () => {
    const { flags } = await check(DRIFT);
    const flag = named(flags, "Step end punctuation");
    const at = { line: 6, character: '1. Click "Save" now'.length };
    expect(flag.fix).toEqual({
      kind: "edits",
      title: "Tulis: change to house style (Period)",
      edits: [{ start: at, end: at, before: "", after: "." }],
      order: 3,
      check: "procedure.step-end-punct",
    });
    expect(at.character).toBeGreaterThanOrEqual(flag.end.character);
  });

  it("rewrites a sentence", async () => {
    const { flags } = await check(DRIFT);
    const flag = named(flags, "Common sentence pattern");
    expect(flag.details).toEqual({
      name: "Common sentence pattern",
      youWrote: "login to the SAP portal to begin",
      target: {
        kind: "suggestion",
        text: "To begin, log in to the SAP portal.",
      },
      usedIn: "8 docs",
    });
    expect(flag.fix).toMatchObject({
      title: "Tulis: use the common sentence",
    });
    expect(apply(DRIFT, flag.fix)).toContain(
      "\nTo begin, log in to the SAP portal.\n",
    );
  });

  it("describes each of several rewrites", async () => {
    const { page } = await check(DRIFT);
    const [real] = page.rewrites;
    if (real === undefined) throw new Error("no rewrite");
    const rewrites = [real, { ...real, rewrite: "Log in." }];
    const outcome = { ...page.outcome, flags: [] };
    const flags = pageFlags(DRIFT, { ...page, outcome, rewrites });
    expect(flags.map(({ details }) => details.target.text)).toEqual([
      real.rewrite,
      "Log in.",
    ]);
  });

  it("changes how a UI label is marked", async () => {
    const { flags } = await check(DRIFT);
    const flag = named(flags, "UI label format");
    expect(flag.fix).toMatchObject({
      title: "Tulis: change to house style (Bold)",
    });
    expect(apply(DRIFT, flag.fix)).toContain("1. Click **Save** now");
  });

  it("offers nothing for a flag with no safe fix", async () => {
    const { flags } = await check(DRIFT);
    expect(named(flags, "Lower heading case").fix).toEqual({ kind: "none" });
  });

  it("says the team chose a word, and shows no count", async () => {
    const { flags } = await check(DRIFT);
    const { details, fix } = named(flags, "Wording: Team widget");
    expect(details.target.text).toBe('"widget", chosen by your team');
    expect(details.usedIn).toBeUndefined();
    expect(fix).toMatchObject({ title: 'Tulis: change to "widget"' });
  });

  it("names the check a dismissal counts for, but none for a chosen term", async () => {
    const { flags } = await check(DRIFT);
    const dismissed = (name: string) => named(flags, name).dismiss;
    expect(dismissed("Wording: Log in (verb)")).toBe("term.log-in.verb");
    expect(dismissed("Common sentence pattern")).toBe("template.rewrite");
    expect(dismissed("Wording: Team widget")).toBeUndefined();
  });

  it("names no check when its ID can't be sent, and the answer is still accepted", async () => {
    const { page } = await check(DRIFT);
    const first = page.outcome.flags.find(
      ({ verdict }) => verdict.teamChoice === undefined,
    );
    if (first === undefined) throw new Error("no flag to dismiss");
    const under = (dimension: string): PageFlag[] =>
      pageFlags(DRIFT, {
        ...page,
        outcome: {
          ...page.outcome,
          flags: [{ ...first, verdict: { ...first.verdict, dimension } }],
        },
        rewrites: [],
      });
    expect(under("term.a").map((flag) => flag.dismiss)).toEqual(["term.a"]);
    const flags = under("term.Not an ID");
    expect(flags.map((flag) => flag.dismiss)).toEqual([undefined]);
    const outcome = { kind: "checked", lines: "all", flags, notes: [] };
    const reply = { kind: "check-reply", id: 1, outcome };
    expect(parseReply(reply)).toStrictEqual(reply);
  });

  it("names the group only of words that mean the same", async () => {
    const { flags } = await check(DRIFT);
    const term = (name: string) => named(flags, name).term;
    // Also a term the team has chosen already.
    expect(term("Wording: Team widget")).toBe("team-widget");
    expect(term("Wording: Log in (verb)")).toBeUndefined();
    expect(term("Common sentence pattern")).toBeUndefined();
    expect(term("Lower heading case")).toBeUndefined();
  });

  it("says when each fix is picked, and the check it counts for", async () => {
    const { flags } = await check(DRIFT);
    const fixed = (name: string) => {
      const { fix } = named(flags, name);
      return fix.kind === "edits" ? [fix.order, fix.check] : undefined;
    };
    expect(fixed("Common sentence pattern")).toEqual([1, "template.rewrite"]);
    expect(fixed("Wording: Log in (verb)")).toEqual([2, "term.log-in.verb"]);
    // A chosen term is not dismissed, but its fix is counted.
    expect(fixed("Wording: Team widget")).toEqual([2, "term.team-widget"]);
    expect(fixed("UI label format")?.[0]).toBe(3);
  });

  it("names no check for a fix when its ID can't be sent", async () => {
    const { page } = await check(DRIFT);
    const word = page.outcome.flags.find(
      ({ suggestion }) => suggestion !== undefined,
    );
    if (word === undefined) throw new Error("no word flag");
    const observation = { ...word.observation, dimension: "term.Not an ID" };
    const [flag] = pageFlags(DRIFT, {
      ...page,
      outcome: { ...page.outcome, flags: [{ ...word, observation }] },
      rewrites: [],
    });
    expect(flag?.fix).toMatchObject({ kind: "edits", check: undefined });
  });

  it("says when the count is of all doc types", async () => {
    const { page } = await check(DRIFT);
    const flag = page.outcome.flags.find(
      (found) => found.verdict.teamChoice === undefined,
    );
    if (flag === undefined) throw new Error("no counted flag");
    const scope = { kind: "repo", reason: "doc-type-not-in-prod" } as const;
    const all = { ...flag, verdict: { ...flag.verdict, scope } };
    const usedIn = (docType: Checked["docType"]) =>
      pageFlags(DRIFT, {
        ...page,
        docType,
        outcome: { ...page.outcome, flags: [all] },
        rewrites: [],
      }).map(({ details }) => details.usedIn);
    expect(usedIn({ from: "folder", type: "api" })).toEqual([
      "8 of 8 docs (all doc types)",
    ]);
    // A page with no doc type has nothing to say about other types.
    expect(usedIn({ from: "none" })).toEqual(["8 of 8 docs"]);
  });
});

describe("hostile text in a page and in the docs", SLOW, () => {
  it("is shown safe and short, and edited exactly", async () => {
    const result = await check(HOSTILE, hostile);
    expect(result.flags.map((flag) => flag.details.name)).toEqual(
      expect.arrayContaining([
        "Common sentence pattern",
        "UI label format",
        "Wording: Team widget",
        "Wording: Team long",
      ]),
    );
    // The docs and the page both reach what is shown, with the marks replaced.
    const { details } = named(result.flags, "Common sentence pattern");
    expect(details.youWrote).toBe("login to the SAP portal?? to begin");
    expect(details.target.text).toBe("To begin, log in to the x ?SAP portal?.");
    sameAsEngine(HOSTILE, result);
    for (const { details, fix } of result.flags) {
      const shown = [
        details.name,
        details.youWrote,
        details.target.text,
        details.usedIn ?? "",
        fix.kind === "edits" ? fix.title : "",
      ];
      for (const text of shown) {
        expect(text).not.toContain(BIDI);
        expect(text).not.toContain(BELL);
        expect(text.length).toBeLessThanOrEqual(310);
      }
    }
  });

  it("never makes an answer that the extension refuses for its length", async () => {
    const { page } = await check(DRIFT);
    const flag = page.outcome.flags.find(
      (found) =>
        found.suggestion === undefined &&
        found.verdict.teamChoice === undefined,
    );
    const [rewrite] = page.rewrites;
    if (flag === undefined || rewrite === undefined) throw new Error("no flag");
    // Each cut can fall in the middle of a face.
    const long = `a${FACE.repeat(5_000)}`;
    const range = { start: 0, end: long.length };
    const describe = createFlagDescriber({
      text: long,
      docType: undefined,
      locate: createPageLocator(long),
    });
    const style = {
      ...flag,
      winner: long,
      observation: {
        ...flag.observation,
        dimension: `term.${long}`,
        value: long,
        range,
      },
      verdict: {
        ...flag.verdict,
        scope: { kind: "doc-type", docType: long } as const,
      },
    };
    const place = { line: 0, character: 0 };
    for (const subject of [
      style,
      { ...style, suggestion: `${long}b` },
      { ...rewrite, range, text: long, rewrite: `${long}b` },
    ]) {
      const end = { line: 0, character: 1 };
      const found = { level: "hint", start: place, end, ...describe(subject) };
      const outcome = {
        kind: "checked",
        lines: "all",
        flags: [found],
        notes: [],
      };
      const reply = { kind: "check-reply", id: 1, outcome };
      expect(found.details.youWrote.length).toBeGreaterThan(100);
      expect(parseReply(reply)).toStrictEqual(reply);
    }
  });

  it("cuts a very long word in a title, not in the edit", async () => {
    const { flags } = await check("# New page\n\nOpen the doodad.\n");
    const { fix } = named(flags, "Wording: Team long");
    expect(fix).toMatchObject({
      title: `Tulis: change to "${"w".repeat(60)}..."`,
      edits: [{ before: "doodad", after: LONG_WORD }],
    });
  });

  it("cuts a long house style in a title too", async () => {
    const { page } = await check(DRIFT);
    const flag = page.outcome.flags.find(
      (found) => found.suggestion === undefined,
    );
    if (flag === undefined) throw new Error("no style flag");
    const text = "```sh\nls\n```\n";
    const describe = createFlagDescriber({
      text,
      docType: undefined,
      locate: createPageLocator(text),
    });
    const { fix } = describe({
      ...flag,
      winner: LONG_WORD,
      observation: {
        ...flag.observation,
        dimension: "code.lang-name.shell",
        value: "sh",
        range: { start: 0, end: text.length - 1 },
      },
    });
    expect(fix).toMatchObject({
      title: `Tulis: change to house style ("${"w".repeat(59)}...)`,
      edits: [{ before: "sh", after: LONG_WORD }],
    });
  });

  it("makes repo text in a word's title safe", async () => {
    const { page } = await check(DRIFT);
    const describe = createFlagDescriber({
      text: DRIFT,
      docType: undefined,
      locate: createPageLocator(DRIFT),
    });
    const word = page.outcome.flags.find(
      (flag) => flag.suggestion !== undefined,
    );
    if (word === undefined) throw new Error("no word flag");
    const { fix } = describe({ ...word, suggestion: `${LINK}${BIDI}${BELL}` });
    expect(fix).toMatchObject({
      title: `Tulis: change to "${LINK}??"`,
      edits: [{ after: `${LINK}${BIDI}${BELL}` }],
    });
  });
});

describe("a fix that changes nothing", SLOW, () => {
  it("is not offered", async () => {
    const { page } = await check(DRIFT);
    const [real] = page.rewrites;
    if (real === undefined) throw new Error("no rewrite");
    const describe = createFlagDescriber({
      text: DRIFT,
      docType: undefined,
      locate: createPageLocator(DRIFT),
    });
    expect(describe({ ...real, rewrite: real.text }).fix).toEqual({
      kind: "none",
    });
  });
});

describe("a fix that is too big to offer", SLOW, () => {
  const commands = (count: number): string =>
    `# New page\n\n\`\`\`bash\n${"npm x\n".repeat(count)}\`\`\`\n`;

  it("has at most 5,000 edits", async () => {
    const most = await check(commands(5_000));
    const { fix } = named(most.flags, "Shell prompt");
    expect(fix.kind === "edits" && fix.edits).toHaveLength(5_000);
    const over = await check(commands(5_001));
    expect(named(over.flags, "Shell prompt").fix).toEqual({ kind: "none" });
  });

  it("changes at most 20,000 characters in one edit", async () => {
    const { page } = await check(DRIFT);
    const [real] = page.rewrites;
    if (real === undefined) throw new Error("no rewrite");
    const fixFor = (before: number, after: number): FlagFix => {
      const text = "a".repeat(before);
      const describe = createFlagDescriber({
        text,
        docType: undefined,
        locate: createPageLocator(text),
      });
      return describe({
        ...real,
        range: { start: 0, end: before },
        text,
        rewrite: "b".repeat(after),
      }).fix;
    };
    expect(fixFor(20_000, 20_000).kind).toBe("edits");
    expect(fixFor(20_001, 3)).toEqual({ kind: "none" });
    expect(fixFor(3, 20_001)).toEqual({ kind: "none" });
  });
});

describe("a page with very many flags", SLOW, () => {
  it("is described in linear time", async () => {
    const { page } = await check(DRIFT);
    const flag = page.outcome.flags.find(
      (found) => found.suggestion !== undefined,
    );
    if (flag === undefined) throw new Error("no word flag");
    const line = "login here.\n";
    // With a byte order mark, which the edits have to step over.
    const many = (size: number): [string, Checked] => [
      `${BOM}${line.repeat(size)}`,
      {
        ...page,
        rewrites: [],
        outcome: {
          ...page.outcome,
          flags: Array.from({ length: size }, (_, index) => ({
            ...flag,
            observation: {
              ...flag.observation,
              range: {
                start: index * line.length,
                end: index * line.length + 5,
              },
            },
          })),
        },
      },
    ];
    expectLinearTime({
      prepare: (size) => {
        const [text, found] = many(size);
        return () => pageFlags(text, found);
      },
      probe: { size: 2_000, limitMs: 500 },
      sizes: [10_000, 40_000],
      smallLimitMs: 1_000,
      largeLimitMs: 3_000,
      slack: 3,
      floorMs: 250,
    });
    const flags = pageFlags(...many(40_000));
    expect(flags).toHaveLength(40_000);
    expect(flags.at(-1)?.fix).toMatchObject({
      edits: [{ start: { line: 39_999, character: 0 }, before: "login" }],
    });
  });
});

describe("what a flag's evidence starts from", SLOW, () => {
  it("is the house style and its counts, and none for a sentence pattern", async () => {
    const { flags } = await check(DRIFT);
    expect(named(flags, "Wording: Log in (verb)").evidence).toEqual({
      subject: {
        kind: "value",
        dimension: "term.log-in.verb",
        value: "log in",
        docType: "docs",
      },
      counts: [
        { text: '"log in"', docs: 8 },
        { text: '"login"', docs: 0 },
      ],
    });
    expect(named(flags, "Common sentence pattern").evidence).toEqual({
      subject: { kind: "template", hash: expect.any(String) as unknown },
      counts: [],
    });
  });

  it("is left out when too long, and the answer is still accepted", async () => {
    const { page } = await check(DRIFT);
    const [first, ...rest] = page.outcome.flags;
    if (first === undefined) throw new Error("no flag");
    const alter = (winner: string): PageFlag[] =>
      pageFlags(DRIFT, {
        ...page,
        outcome: {
          ...page.outcome,
          flags: [{ ...first, winner }, ...rest],
        },
      });
    const without = (flags: readonly PageFlag[]): number =>
      flags.filter((flag) => flag.evidence === undefined).length;
    expect(without(alter("w".repeat(1_000)))).toBe(0);
    const flags = alter("w".repeat(1_001));
    expect(without(flags)).toBe(1);
    const outcome = { kind: "checked", lines: "all", flags, notes: [] };
    const reply = { kind: "check-reply", id: 1, outcome };
    expect(parseReply(reply)).toStrictEqual(reply);
  });
});
