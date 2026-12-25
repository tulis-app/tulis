import { beforeEach, describe, expect, it } from "vitest";
import { asPlainText, createFlagHover } from "./hover.js";
import { makeFlag } from "./test-support/flags.js";
import {
  Hover,
  openPage,
  Position,
  Range,
  reset,
  type FakeDocument,
} from "./test-support/vscode.js";
import type { FlagDetails, PageFlag } from "./worker/messages.js";

/** The provider, as far as the stand-in's pages reach. */
interface Provider {
  provideHover(page: FakeDocument, at: Position, token: unknown): unknown;
}

/** The hover at a place, or undefined for none. */
function hoverOver(
  flags: readonly PageFlag[] | undefined,
  line: number,
  character: number,
): Hover | undefined {
  const provider: Provider = createFlagHover({ flags: () => flags });
  const page = openPage("Please login now.\nThen save.\n");
  const hover = provider.provideHover(
    page,
    new Position(line, character),
    undefined,
  );
  if (hover === undefined) return undefined;
  if (!(hover instanceof Hover)) throw new Error("Not a hover.");
  return hover;
}

/** The Markdown of each part of the hover at a place, or undefined for none. */
function hoverAt(...where: Parameters<typeof hoverOver>): string[] | undefined {
  return hoverOver(...where)?.contents.map((part) => {
    // Nothing in a hover may run a command or be read as a tag or icon.
    expect(part.isTrusted).toBeFalsy();
    expect(part.supportHtml).toBe(false);
    expect(part.supportThemeIcons).toBe(false);
    return part.value;
  });
}

/** What a numbered entity stands for, as Markdown shows it. */
function decoded(markdown: string): string {
  return markdown.replace(/&#(\d+);/g, (_, code: string) =>
    String.fromCodePoint(Number(code)),
  );
}

const PLAIN: FlagDetails = {
  name: "Wording",
  youWrote: "login",
  target: { kind: "house-style", text: "log in" },
  usedIn: "5 of 5 docs",
};

beforeEach(reset);

describe("the hover over a flag", () => {
  it("says the name, the level and what to write instead", () => {
    expect(hoverAt([makeFlag({ details: PLAIN })], 0, 2)).toEqual([
      "**Wording** · Strong  \nYou wrote: login  \nHouse style: log in  \nUsed in: 5 of 5 docs  \nNo automatic fix",
    ]);
  });

  it("says hint and suggestion, and leaves out an unknown count", () => {
    const flag = makeFlag({
      level: "hint",
      details: {
        ...PLAIN,
        target: { kind: "suggestion", text: "log in" },
        usedIn: undefined,
      },
      fix: { kind: "edits", title: "Fix", edits: [] },
    });
    expect(hoverAt([flag], 0, 2)).toEqual([
      "**Wording** · Hint  \nYou wrote: login  \nSuggestion: log in",
    ]);
  });

  it("does not say there is no fix when the fix is only out of date", () => {
    const flag = makeFlag({ details: PLAIN, fix: { kind: "outdated" } });
    expect(hoverAt([flag], 0, 2)?.[0]).not.toContain("No automatic fix");
  });

  it("has one part for each flag at the place, in page order", () => {
    const first = makeFlag({ details: { ...PLAIN, name: "First" } });
    const second = makeFlag({
      start: { line: 0, character: 3 },
      end: { line: 0, character: 9 },
      details: { ...PLAIN, name: "Second" },
    });
    const parts = hoverAt([first, second], 0, 4);
    expect(parts).toHaveLength(2);
    expect(parts?.[0]).toContain("**First**");
    expect(parts?.[1]).toContain("**Second**");
  });

  it("covers both ends of a flag and nothing outside", () => {
    const flag = makeFlag({
      start: { line: 0, character: 7 },
      end: { line: 1, character: 4 },
    });
    expect(hoverAt([flag], 0, 6)).toBeUndefined();
    expect(hoverAt([flag], 0, 7)).toHaveLength(1);
    expect(hoverAt([flag], 0, 17)).toHaveLength(1);
    expect(hoverAt([flag], 1, 4)).toHaveLength(1);
    expect(hoverAt([flag], 1, 5)).toBeUndefined();
  });

  it("stays open over the stretch its flags share", () => {
    const flag = (from: [number, number], to: [number, number]) =>
      makeFlag({
        start: { line: from[0], character: from[1] },
        end: { line: to[0], character: to[1] },
      });
    const rangeAt = (...where: Parameters<typeof hoverOver>) =>
      hoverOver(...where)?.range;
    const wide = flag([0, 2], [1, 8]);
    const early = flag([0, 0], [0, 12]);
    const late = flag([0, 7], [1, 3]);
    const elsewhere = flag([1, 6], [1, 9]);
    expect(rangeAt([wide], 0, 9)).toEqual(new Range(0, 2, 1, 8));
    for (const flags of [
      [early, wide, late, elsewhere],
      [elsewhere, late, wide, early],
    ]) {
      expect(rangeAt(flags, 0, 9)).toEqual(new Range(0, 7, 0, 12));
      expect(rangeAt(flags, 1, 1)).toEqual(new Range(0, 7, 1, 3));
      expect(rangeAt(flags, 0, 4)).toEqual(new Range(0, 2, 0, 12));
    }
  });

  it("is absent for a page with no result or no flags", () => {
    expect(hoverAt(undefined, 0, 0)).toBeUndefined();
    expect(hoverAt([], 0, 0)).toBeUndefined();
  });
});

const HOSTILE = [
  "[x](command:tulis.showLog)",
  "![](https://e.test/x.png)",
  "<https://e.test>",
  "https://e.test",
  "www.e.test",
  "a@b.test",
  "$(alert)",
  "`code`",
  "&#91;",
  "<img src=x onerror=alert(1)>",
  "**bold** _it_ ~~gone~~ # | \\ \"q\" 'q'",
];

describe("text from a page or repo", () => {
  it.each(HOSTILE)("shows %s only as text, in every field", (hostile) => {
    const flag = makeFlag({
      details: {
        name: hostile,
        youWrote: hostile,
        target: { kind: "house-style", text: hostile },
        usedIn: hostile,
      },
    });
    const [value = ""] = hoverAt([flag], 0, 0) ?? [];
    const safe = asPlainText(hostile);
    expect(value).toBe(
      `**${safe}** · Strong  \nYou wrote: ${safe}  \nHouse style: ${safe}  \nUsed in: ${safe}  \nNo automatic fix`,
    );
    // Only letters, digits, spaces and whole entities are left.
    expect(safe).toMatch(/^(?:[A-Za-z0-9 ]|&#\d+;)*$/);
    expect(decoded(safe)).toBe(hostile);
  });

  it("keeps the name bold when it starts or ends with a space", () => {
    const wideSpace = String.fromCodePoint(0x3000);
    for (const [name, safe] of [
      ["  Two words ", "&#32; Two words&#32;"],
      [`${wideSpace}Name\n`, "&#12288;Name&#32;"],
    ] as const) {
      const flag = makeFlag({ details: { ...PLAIN, name } });
      const [value = ""] = hoverAt([flag], 0, 0) ?? [];
      expect(value.startsWith(`**${safe}** · Strong  \n`)).toBe(true);
    }
  });

  it("turns line breaks into spaces", () => {
    const separators = String.fromCodePoint(0x2028, 0x2029);
    const flag = makeFlag({
      details: {
        ...PLAIN,
        youWrote: `one\ntwo\r\nthree\rfour${separators}five`,
      },
    });
    const [value = ""] = hoverAt([flag], 0, 0) ?? [];
    expect(value).toContain("You wrote: one two three four  five  \n");
    expect(value.split("\n")).toHaveLength(5);
  });

  it("keeps every ASCII mark recoverable and other letters as they are", () => {
    const codes = Array.from({ length: 128 }, (_, code) => code);
    const text = String.fromCodePoint(...codes, 0xe9, 0x1f600);
    const safe = asPlainText(text);
    expect(decoded(safe)).toBe(text.replace("\n", " ").replace("\r", " "));
    expect(safe.endsWith(String.fromCodePoint(0xe9, 0x1f600))).toBe(true);
    expect(safe).toMatch(/^(?:[A-Za-z0-9 ]|&#\d+;)*..$/u);
  });
});
