import { beforeEach, describe, expect, it } from "vitest";
import {
  asPlainText,
  createFlagHover,
  SHOW_EVIDENCE_COMMAND,
} from "./hover.js";
import { makeFlag } from "./test-support/flags.js";
import {
  Hover,
  openPage,
  Position,
  Range,
  reset,
  Uri,
  type FakeDocument,
} from "./test-support/vscode.js";
import type { FlagDetails, PageFlag } from "./worker/messages.js";

/** The provider, as far as the stand-in's pages reach. */
interface Provider {
  provideHover(page: FakeDocument, at: Position, token: unknown): unknown;
}

const TEXT = "Please login now.\nThen save.\n";

/** The hover at a place, or undefined for none. */
function hoverOver(
  flags: readonly PageFlag[] | undefined,
  line: number,
  character: number,
  page = openPage(TEXT),
): Hover | undefined {
  const provider: Provider = createFlagHover({ flags: () => flags });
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
    // Only a part with the link is trusted, and only for its one command.
    // Nothing in a hover may be read as a tag or icon.
    expect(part.isTrusted).toEqual(
      part.value.includes("](command:")
        ? { enabledCommands: ["tulis.showEvidence"] }
        : undefined,
    );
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

/** The link's line for a flag of the page hoverOver makes. */
function link(index: number): string {
  const argument = encodeURIComponent(
    JSON.stringify([openPage(TEXT).uri.toString(), index]),
  );
  return `[Show evidence](command:tulis.showEvidence?${argument})`;
}

/** The argument as VS Code reads it: it decodes a command's query twice. */
function argumentOf(value: string): unknown {
  const query = /\(command:tulis\.showEvidence\?([^)]*)\)/.exec(value)?.[1];
  if (query === undefined) throw new Error("No link.");
  const once = decodeURIComponent(query);
  const parsed: unknown = JSON.parse(once);
  expect(JSON.parse(decodeURIComponent(once))).toEqual(parsed);
  return parsed;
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
      `**Wording** · Strong  \nYou wrote: login  \nHouse style: log in  \nUsed in: 5 of 5 docs  \nNo automatic fix  \n${link(0)}`,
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
      fix: {
        kind: "edits",
        title: "Fix",
        edits: [],
        order: 3,
        check: undefined,
      },
    });
    expect(hoverAt([flag], 0, 2)).toEqual([
      `**Wording** · Hint  \nYou wrote: login  \nSuggestion: log in  \n${link(0)}`,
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
  "[x](command:tulis.showEvidence?%5B%22file%3A%2F%2F%2Fx%22%2C0%5D)",
];

describe("the link to a flag's evidence", () => {
  it("has the index of its flag among all the page's flags", () => {
    const before = makeFlag({ end: { line: 0, character: 2 } });
    const at = {
      start: { line: 1, character: 0 },
      end: { line: 1, character: 4 },
    };
    const page = openPage(TEXT);
    const parts = hoverOver([before, makeFlag(at), makeFlag(at)], 1, 1, page);
    expect(parts?.contents.map((part) => argumentOf(part.value))).toEqual([
      [page.uri.toString(), 1],
      [page.uri.toString(), 2],
    ]);
  });

  it("is left out, with the trust, for a flag with no evidence", () => {
    const flag = makeFlag({ evidence: undefined });
    const [value = ""] = hoverAt([flag], 0, 0) ?? [];
    expect(value.endsWith("No automatic fix")).toBe(true);
    expect(value).not.toContain("command:");
    expect(hoverOver([flag], 0, 0)?.contents[0]?.isTrusted).toBeUndefined();
  });

  it("names the command", () => {
    expect(SHOW_EVIDENCE_COMMAND).toBe("tulis.showEvidence");
  });

  const HOSTILE_ADDRESSES = [
    "file:///a)](command:workbench.action.terminal.new)/page.md",
    'file:///a"b/page.md',
    "file:///a\nb\r\n[x](command:tulis.showEvidence)/page.md",
    "file:///a%20b%22c%5Cd%/page.md",
    "file:///('!*~)#?&= \\/page.md",
  ];

  /** The page at this address, written into the hover without any escaping. */
  function pageAt(address: string): FakeDocument {
    class Raw extends Uri {
      override toString(): string {
        return address;
      }
    }
    return { ...openPage(TEXT), uri: new Raw("file", "/page.md") };
  }

  it.each(HOSTILE_ADDRESSES)("stays one link for the page %j", (address) => {
    const [part] =
      hoverOver([makeFlag()], 0, 0, pageAt(address))?.contents ?? [];
    const value = part?.value ?? "";
    expect(value.match(/\]\(/g)).toHaveLength(1);
    expect(value.match(/command:/g)).toHaveLength(1);
    expect(value).toMatch(
      / {2}\n\[Show evidence\]\(command:tulis\.showEvidence\?[A-Za-z0-9%._-]+\)$/,
    );
    expect(argumentOf(value)).toEqual([address, 0]);
  });

  it.each(["a)](command:x) b.md", 'a"b.md', "a\nb.md", "50% off.md"])(
    "leads back to the page named %j",
    (name) => {
      const page = openPage(TEXT, name);
      const [part] = hoverOver([makeFlag()], 0, 0, page)?.contents ?? [];
      expect(argumentOf(part?.value ?? "")).toEqual([page.uri.toString(), 0]);
    },
  );
});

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
      `**${safe}** · Strong  \nYou wrote: ${safe}  \nHouse style: ${safe}  \nUsed in: ${safe}  \nNo automatic fix  \n${link(0)}`,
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
    expect(value.split("\n")).toHaveLength(6);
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
