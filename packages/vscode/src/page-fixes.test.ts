import {
  applyFixEdits,
  checkSessionPage,
  openPageCheckSession,
  planPageFixes,
  type PageCheckSession,
} from "@tulis/pena";
import {
  createTestRepo,
  expectFasterThan,
  expectLinearTime,
  type TestRepo,
} from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  appliedGroups,
  groupPageFixes,
  sameButForLineEndings,
  type FixGroup,
} from "./page-fixes.js";
import { makeFlag } from "./test-support/flags.js";
import type { PageEdit, PageFlag, PagePlace } from "./worker/messages.js";
import { openFolder } from "./worker/open-folder.js";
import { pageFlags } from "./worker/page-checker.js";

const BOM = String.fromCodePoint(0xfeff);
const PAGE = "docs/guides/page.md";

function offsetsOf(text: string): (place: PagePlace) => number {
  const starts = [0];
  for (const match of text.matchAll(/\r\n|\r|\n/g)) {
    starts.push(match.index + match[0].length);
  }
  return ({ line, character }) => (starts[line] ?? text.length) + character;
}

function reader(text: string) {
  const offset = offsetsOf(text);
  return (start: PagePlace, end: PagePlace): string =>
    text.slice(offset(start), offset(end));
}

/** The text with every given group put in. */
function apply(text: string, groups: readonly FixGroup[]): string {
  const offset = offsetsOf(text);
  const parts: string[] = [];
  let done = 0;
  for (const { edit } of groups) {
    const from = offset(edit.start);
    const to = offset(edit.end);
    expect(from).toBeGreaterThanOrEqual(done);
    expect(text.slice(from, to)).toBe(edit.before);
    parts.push(text.slice(done, from), edit.after);
    done = to;
  }
  return [...parts, text.slice(done)].join("");
}

/** An edit on the first line of `text`, from one offset to another. */
function edit(text: string, from: number, to: number, after: string): PageEdit {
  return {
    start: { line: 0, character: from },
    end: { line: 0, character: to },
    before: text.slice(from, to),
    after,
  };
}

/** A flag over its edits, picked third unless told otherwise. */
function fixing(
  edits: readonly PageEdit[],
  order: 1 | 2 | 3 = 3,
  check: string | undefined = "test.check",
): PageFlag {
  const start = edits[0]?.start ?? { line: 0, character: 0 };
  const end = edits.at(-1)?.end ?? start;
  return makeFlag({
    start,
    end,
    fix: { kind: "edits", title: "Fix", edits, order, check },
  });
}

function group(flags: readonly PageFlag[], text: string) {
  return groupPageFixes(flags, reader(text));
}

describe("sameButForLineEndings", () => {
  it("ignores only the line endings", () => {
    expect(sameButForLineEndings("a\r\nb\rc", "a\nb\nc")).toBe(true);
    expect(sameButForLineEndings("a\nb", "a b")).toBe(false);
  });
});

describe("groupPageFixes", () => {
  const TEXT = 'Click "Save now" then wait';
  const quotes = [edit(TEXT, 6, 7, "**"), edit(TEXT, 15, 16, "**")];
  const word = edit(TEXT, 7, 11, "Keep");

  it("makes one group of a fix with several edits", () => {
    expect(group([fixing(quotes)], TEXT)).toEqual([
      {
        edit: edit(TEXT, 6, 16, "**Save now**"),
        checks: ["test.check"],
      },
    ]);
  });

  it("puts a word fix inside that stretch in the same group", () => {
    const groups = group(
      [fixing(quotes, 3, "ui.label"), fixing([word], 2, "term.save")],
      TEXT,
    );
    expect(groups).toEqual([
      {
        edit: edit(TEXT, 6, 16, "**Keep now**"),
        checks: ["ui.label", "term.save"],
      },
    ]);
  });

  it("joins stretches that only reach each other through a third", () => {
    const text = "0123456789";
    const flags = [
      fixing([edit(text, 0, 1, "a"), edit(text, 4, 5, "b")], 3, "x.one"),
      fixing([edit(text, 2, 3, "c"), edit(text, 7, 8, "d")], 3, "x.two"),
      fixing([edit(text, 6, 7, "e"), edit(text, 9, 10, "f")], 3, "x.three"),
    ];
    expect(group(flags, text)).toEqual([
      {
        edit: edit(text, 0, 10, "a1c3b5ed8f"),
        checks: ["x.one", "x.two", "x.three"],
      },
    ]);
  });

  it("keeps fixes that only touch apart", () => {
    const text = "abcdef";
    const flags = [
      fixing([edit(text, 0, 2, "x")]),
      fixing([edit(text, 2, 4, "y")]),
      fixing([edit(text, 4, 4, ".")]),
    ];
    expect(group(flags, text).map(({ edit: made }) => made.after)).toEqual([
      "x",
      "y",
      ".",
    ]);
  });

  it("picks by order, then start, then end, then check", () => {
    const text = "abcdefgh";
    const picked = (flags: readonly PageFlag[]) =>
      group(flags, text).map(({ checks }) => checks.join());
    const first = fixing([edit(text, 0, 3, "x")], 3, "x.first");
    expect(
      picked([first, fixing([edit(text, 2, 4, "y")], 2, "x.word")]),
    ).toEqual(["x.word"]);
    expect(
      picked([fixing([edit(text, 2, 4, "y")], 3, "x.later"), first]),
    ).toEqual(["x.first"]);
    expect(
      picked([first, fixing([edit(text, 0, 2, "y")], 3, "x.short")]),
    ).toEqual(["x.short"]);
    expect(
      picked([first, fixing([edit(text, 0, 3, "y")], 3, "x.earlier")]),
    ).toEqual(["x.earlier"]);
    const wide = fixing([edit(text, 0, 6, "x")], 3, "x.wide");
    expect(
      picked([fixing([edit(text, 1, 3, "y")], 3, "x.inside"), wide]),
    ).toEqual(["x.wide"]);
  });

  it.each([
    ["an insertion at the start of a change", [1, 1], [1, 3], 1],
    ["an insertion inside a change", [2, 2], [1, 3], 1],
    ["an insertion right after a change", [3, 3], [1, 3], 2],
    ["two insertions in one place", [2, 2], [2, 2], 1],
    ["two changes that share a letter", [1, 3], [2, 4], 1],
  ])("treats %s as `tulis fix` does", (_name, one, two, groups) => {
    const text = "abcdef";
    const flag = ([from = 0, to = 0]: number[], order: 2 | 3) =>
      fixing([edit(text, from, to, "!")], order);
    // Counted by check: two clashing fixes in one group would look like one.
    const picked = (...flags: PageFlag[]) =>
      group(flags, text).flatMap(({ checks }) => checks);
    // Whichever of the two is picked first.
    expect(picked(flag(one, 2), flag(two, 3))).toHaveLength(groups);
    expect(picked(flag(one, 3), flag(two, 2))).toHaveLength(groups);
  });

  it("leaves out the whole fix when one of its edits is blocked", () => {
    const blocking = fixing([word], 2, "term.save");
    const both = fixing([...quotes.slice(0, 1), word], 3, "ui.label");
    expect(group([both, blocking], TEXT)).toEqual([
      { edit: word, checks: ["term.save"] },
    ]);
  });

  it("frees what a flag that is gone had blocked", () => {
    const text = "abcdef";
    const sentence = fixing([edit(text, 0, 6, "xy")], 1, "template.rewrite");
    const word = fixing([edit(text, 1, 2, "B")], 2, "term.b");
    expect(group([word, sentence], text)).toMatchObject([
      { checks: ["template.rewrite"] },
    ]);
    expect(group([word], text)).toMatchObject([{ checks: ["term.b"] }]);
  });

  it("leaves out a flag with no fix, an outdated one or a changed place", () => {
    const text = "abcdef";
    const changed = fixing([
      edit(text, 0, 1, "A"),
      { ...edit(text, 2, 3, "C"), before: "z" },
    ]);
    const flags = [
      makeFlag(),
      makeFlag({ fix: { kind: "outdated" } }),
      changed,
      fixing([edit(text, 4, 5, "E")]),
    ];
    expect(group(flags, text).map(({ edit: made }) => made.after)).toEqual([
      "E",
    ]);
  });

  it("counts no check for a fix that has none", () => {
    const flag = makeFlag({
      fix: {
        kind: "edits",
        title: "Fix",
        edits: [edit("ab", 0, 1, "A")],
        order: 3,
        check: undefined,
      },
    });
    expect(group([flag], "ab")).toMatchObject([{ checks: [] }]);
  });

  it("finds a place again after the line endings changed", () => {
    const made: PageEdit = {
      start: { line: 0, character: 0 },
      end: { line: 1, character: 1 },
      before: "a\nb",
      after: "c",
    };
    expect(group([fixing([made])], "a\r\nb")).toMatchObject([
      { edit: { before: "a\r\nb", after: "c" } },
    ]);
  });
});

/** One group for each change, as offsets on the first line. */
function groupsOf(
  text: string,
  ...changes: readonly (readonly [number, number, string])[]
): FixGroup[] {
  return changes.map(([from, to, after]) => ({
    edit: edit(text, from, to, after),
    checks: [],
  }));
}

describe("appliedGroups", () => {
  const TEXT = "one two three four";
  const groups = groupsOf(TEXT, [0, 3, "1"], [4, 7, "2"], [14, 18, "4444444"]);

  it.each([
    ["all of them", [0, 1, 2]],
    ["none", []],
    ["the middle one", [1]],
    ["the first and last", [0, 2]],
  ])("finds %s", (_name, wanted) => {
    const chosen = wanted.flatMap((index) => groups[index] ?? []);
    const after = apply(TEXT, chosen);
    expect(appliedGroups({ before: TEXT, after, groups })).toEqual(chosen);
  });

  it("finds a group whose change the editor cut down", () => {
    const text = 'Click "Save" now';
    const made = groupsOf(text, [6, 12, "**Save**"]);
    // Only the quotes changed, which is all the editor reports.
    const after = "Click **Save** now";
    expect(appliedGroups({ before: text, after, groups: made })).toEqual(made);
  });

  it.each([
    ["a removed repeat", "go the the the end", [[2, 6, ""]]],
    [
      "the same word twice",
      "a a a a",
      [
        [2, 3, "aa"],
        [4, 5, "aa"],
      ],
    ],
    [
      "a doubled letter",
      "aaaa",
      [
        [1, 1, "a"],
        [3, 4, ""],
      ],
    ],
    [
      "two equal neighbours",
      "xx xx",
      [
        [0, 2, "y"],
        [3, 5, "y"],
      ],
    ],
  ] as const)("is not fooled by %s", (_name, text, changes) => {
    const made = groupsOf(text, ...changes);
    for (let ticks = 0; ticks < 2 ** made.length; ticks += 1) {
      const chosen = made.filter((_group, index) => (ticks >> index) & 1);
      const after = apply(text, chosen);
      const found = appliedGroups({ before: text, after, groups: made });
      // Any answer that gives the same page is as good.
      expect(found && apply(text, found)).toBe(after);
    }
  });

  it("agrees with trying every subset on small repetitive pages", () => {
    let seed = 1;
    const next = (below: number): number => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % below;
    };
    const wrong: string[] = [];
    for (let round = 0; round < 3_000; round += 1) {
      const text = Array.from({ length: 4 + next(8) }, () =>
        next(4) === 0 ? "b" : "a",
      ).join("");
      const changes: [number, number, string][] = [];
      for (let from = next(3); from < text.length; from += 1 + next(3)) {
        const to = Math.min(text.length, from + next(3));
        const after = ["", "a", "aa", "b", "ab"][next(5)] ?? "";
        if (text.slice(from, to) === after) continue;
        changes.push([from, to, after]);
        from = to;
      }
      const made = groupsOf(text, ...changes);
      const ticks = next(2 ** made.length);
      const chosen = made.filter((_group, index) => (ticks >> index) & 1);
      const after = apply(text, chosen);
      const found = appliedGroups({ before: text, after, groups: made });
      if (found === undefined || apply(text, found) !== after) {
        wrong.push(`${text} ${JSON.stringify(changes)} ${String(ticks)}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it.each([
    ["typing elsewhere", "one two three, four"],
    ["typing as well as a group", "1 two three four!"],
    ["another change in a group's place", "uno two three four"],
    ["a page cut short", "one two"],
    ["text added at the end", "one two three four five"],
  ])("answers nothing for %s", (_name, after) => {
    expect(appliedGroups({ before: TEXT, after, groups })).toBeUndefined();
  });

  it("answers nothing when only text before the first group changed", () => {
    const made = groups.slice(1);
    const after = "uno 2 three four";
    expect(
      appliedGroups({ before: TEXT, after, groups: made }),
    ).toBeUndefined();
  });

  it("answers nothing for a change when there are no groups", () => {
    const after = `${TEXT} five`;
    expect(appliedGroups({ before: TEXT, after, groups: [] })).toBeUndefined();
  });

  it("answers nothing for groups made for another page", () => {
    const before = "uno two three four";
    const after = "uno 2 three four";
    expect(appliedGroups({ before, after, groups })).toBeUndefined();
  });

  it("expects new text to have the page's line endings", () => {
    const made: FixGroup[] = [
      {
        edit: {
          start: { line: 1, character: 0 },
          end: { line: 1, character: 1 },
          before: "b",
          after: "c\nd",
        },
        checks: [],
      },
    ];
    const before = "a\r\nb\r\n";
    const after = "a\r\nc\r\nd\r\n";
    expect(appliedGroups({ before, after, groups: made })).toEqual(made);
  });
});

/** A page of long lines, with one change on each. */
function bigPage(size: number, line: string, to: string) {
  const text = `${line}\n`.repeat(size);
  const groups: FixGroup[] = Array.from({ length: size }, (_, row) => ({
    edit: {
      start: { line: row, character: 0 },
      end: { line: row, character: 1 },
      before: line.slice(0, 1),
      after: to,
    },
    checks: [],
  }));
  return { text, groups };
}

describe("a huge page", () => {
  it("is read in full", () => {
    const { text, groups } = bigPage(20_000, "a word", "the");
    const chosen = groups.filter((_group, index) => index % 3 !== 0);
    const after = apply(text, chosen);
    // Not compared with `toEqual`, which is slow on a list this long.
    const found = appliedGroups({ before: text, after, groups });
    expect(found).toHaveLength(chosen.length);
    expect(found?.every((one, index) => one === chosen[index])).toBe(true);
  });

  it("is given up on when it is one short text over and over", () => {
    const size = 20_000;
    const text = "a".repeat(2 * size);
    const groups = groupsOf(
      text,
      ...Array.from({ length: size }, (_, index) => {
        return [2 * index, 2 * index + 1, ""] as const;
      }),
    );
    const after = "a".repeat(2 * size - size / 2);
    expectFasterThan(() => {
      expect(appliedGroups({ before: text, after, groups })).toBeUndefined();
    }, 1_000);
  });

  it.each([
    ["all ticked", 1],
    ["every other one ticked", 2],
  ])("is read in linear time with %s", (_name, step) => {
    expectLinearTime({
      prepare: (size) => {
        const line = `a ${"word ".repeat(39)}`;
        const { text, groups } = bigPage(size, line, "the");
        const chosen = groups.filter((_group, index) => index % step === 0);
        const after = apply(text, chosen);
        return () => appliedGroups({ before: text, after, groups });
      },
      probe: { size: 500, limitMs: 250 },
      sizes: [1_000, 5_000],
      smallLimitMs: 300,
      largeLimitMs: 1_000,
      slack: 3,
      floorMs: 100,
    });
  });

  it("is grouped in linear time", () => {
    expectLinearTime({
      prepare: (size) => {
        const lines = Array.from({ length: size }, () => '"a" b').join("\n");
        const flags = Array.from({ length: size }, (_, line) => {
          const quote = (character: number): PageEdit => ({
            start: { line, character },
            end: { line, character: character + 1 },
            before: '"',
            after: "**",
          });
          return fixing([quote(0), quote(2)]);
        });
        const textOf = reader(lines);
        return () => groupPageFixes(flags, textOf);
      },
      probe: { size: 500, limitMs: 250 },
      sizes: [1_000, 5_000],
      smallLimitMs: 300,
      largeLimitMs: 1_000,
      slack: 3,
      floorMs: 100,
    });
  });
});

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
  - id: team-box
    kind: synonym
    variants: [widget crate, gizmo box]
    preferred: widget crate
`;

function guide(number: number): string {
  return [
    "# Set up the agent",
    "",
    "To begin, log in to the SAP portal.",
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

const lines = (...parts: readonly string[]): string =>
  ["# New page", "", ...parts, ""].join("\n");

const MIXED = lines(
  "login to the SAP portal to begin",
  "",
  "Open the gizmo and login.",
  "",
  "## Save Your Work Now",
  "",
  '1. Click "Open the gizmo" now',
  "2. Click **Close** to login",
  "",
  "```bash",
  "npm test",
  "```",
);

const PAGES: readonly (readonly [string, string])[] = [
  [
    "a rewrite with a word inside it",
    lines("login to the SAP portal to begin"),
  ],
  ["a bold label with a word fix inside", lines('1. Click "Open the gizmo".')],
  ["a step with no full stop", lines("1. Click **Save**", "2. Wait")],
  [
    // The shorter word goes in: "widget box", not "widget crate".
    "two words that start in the same place",
    lines("Open the gizmo box and the gizmo."),
  ],
  ["several kinds together", MIXED],
  ["CRLF", MIXED.replaceAll("\n", "\r\n")],
  ["a byte order mark", `${BOM}${MIXED}`],
  ["a fix on the first line after a byte order mark", `${BOM}Open the gizmo.`],
];

describe("the groups of a real page", { timeout: 30_000 }, () => {
  let repo: TestRepo;
  let session: PageCheckSession;

  beforeAll(async () => {
    repo = await createTestRepo();
    const files: Record<string, string> = {
      ".tulis/variants.yaml": TEAM_WORDS,
    };
    for (let number = 1; number <= 8; number += 1) {
      files[`docs/guides/guide-${String(number)}.md`] = guide(number);
    }
    await repo.commit({ message: "docs", files });
    repo.writeFile(PAGE, "# Saved\n");
    const opened = await openFolder({ gitPath: undefined }, repo.dir);
    if (opened === undefined) throw new Error("no repo");
    session = await openPageCheckSession(opened.repo);
  }, 60_000);

  afterAll(() => {
    repo.cleanup();
  });

  it.each(PAGES)("match `tulis fix` for %s", async (_name, text) => {
    const result = await checkSessionPage(
      session,
      { path: PAGE, content: { kind: "text", text } },
      { scope: "changed" },
    );
    if (result.kind !== "checked") throw new Error(result.kind);
    const plan = planPageFixes(result.page, text);
    const groups = group(pageFlags(text, result.page), text);
    expect(plan.fixed).toBeGreaterThan(0);
    const fixed = apply(text, groups);
    expect(fixed).toBe(applyFixEdits(text, plan.edits));
    expect(groups.flatMap(({ checks }) => checks)).toHaveLength(plan.fixed);
    expect(appliedGroups({ before: text, after: fixed, groups })).toEqual(
      groups,
    );
  });

  it("holds a label and the word inside it in one group", async () => {
    const text = lines('1. Click "Open the gizmo".');
    const result = await checkSessionPage(
      session,
      { path: PAGE, content: { kind: "text", text } },
      { scope: "changed" },
    );
    if (result.kind !== "checked") throw new Error(result.kind);
    const groups = group(pageFlags(text, result.page), text);
    expect(groups.map(({ edit: made }) => made.after)).toEqual([
      "**Open the widget**",
    ]);
    expect(groups[0]?.checks).toHaveLength(2);
  });
});
