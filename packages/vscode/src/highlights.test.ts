import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { createHighlights, type Highlights } from "./highlights.js";
import { makeFlag } from "./test-support/flags.js";
import {
  changeLineEndings,
  closePage,
  decorationTypes,
  DecorationRangeBehavior,
  editPage,
  offsetAt,
  openPage,
  OverviewRulerLane,
  pageListenerCount,
  placeAt,
  Range,
  reset,
  showPages,
  ThemeColor,
  type FakeDocument,
  type FakeEditor,
} from "./test-support/vscode.js";
import type { PageFlag } from "./worker/messages.js";

/** The stand-in's pages hold only the parts of a document that are read. */
interface PageHighlights extends Pick<Highlights, "onDidChange" | "dispose"> {
  set(page: FakeDocument, flags: readonly PageFlag[]): void;
  clear(page: FakeDocument): void;
  flags(page: FakeDocument): readonly PageFlag[] | undefined;
}

const TEXT = "# Menu\n\nClick the big button now.\nThen save your work.\n";

/** A flag on the first place these words appear. */
function on(
  page: FakeDocument,
  words: string,
  level: PageFlag["level"] = "strong",
): PageFlag {
  const text = page.getText();
  const from = text.indexOf(words);
  if (from < 0) throw new Error("No such words.");
  return makeFlag({
    level,
    start: placeAt(text, from),
    end: placeAt(text, from + words.length),
  });
}

/** The words each highlight of one level covers in an editor. */
function words(editor: FakeEditor | undefined, level: PageFlag["level"]) {
  if (editor === undefined) throw new Error("No editor.");
  const record = decorationTypes[level === "strong" ? 0 : 1];
  if (record === undefined) throw new Error("No decoration type.");
  const text = editor.document.getText();
  return (editor.drawn.get(record.type) ?? []).map((range) =>
    text.slice(offsetAt(text, range.start), offsetAt(text, range.end)),
  );
}

function drawn(editor: FakeEditor | undefined) {
  return { strong: words(editor, "strong"), hint: words(editor, "hint") };
}

const NOTHING = { strong: [], hint: [] };
const BOTH = { strong: ["big button"], hint: ["save your work"] };

let highlights: PageHighlights;
let page: FakeDocument;
let flags: PageFlag[];

beforeEach(() => {
  reset();
  highlights = createHighlights();
  page = openPage(TEXT);
  flags = [on(page, "big button"), on(page, "save your work", "hint")];
});

describe("the highlight styles", () => {
  it("has a tint for strong flags and a dotted underline for hints", () => {
    expect(decorationTypes.map((record) => record.options)).toEqual([
      {
        backgroundColor: new ThemeColor("tulis.driftBackground"),
        borderStyle: "solid",
        borderWidth: "1px",
        borderColor: new ThemeColor("tulis.driftBorder"),
        overviewRulerColor: new ThemeColor("tulis.hintBorder"),
        overviewRulerLane: OverviewRulerLane.Full,
        rangeBehavior: DecorationRangeBehavior.ClosedClosed,
      },
      {
        borderStyle: "none none dotted none",
        borderWidth: "0 0 2px 0",
        borderColor: new ThemeColor("tulis.hintBorder"),
        overviewRulerColor: new ThemeColor("tulis.hintBorder"),
        overviewRulerLane: OverviewRulerLane.Right,
        rangeBehavior: DecorationRangeBehavior.ClosedClosed,
      },
    ]);
  });

  it("uses only colours that the manifest has", () => {
    const manifest = readFileSync(
      new URL("../package.json", import.meta.url),
      "utf8",
    );
    const colors = decorationTypes.flatMap((record) =>
      Object.values(record.options).filter(
        (value) => value instanceof ThemeColor,
      ),
    );
    expect(colors).toHaveLength(5);
    for (const color of colors) {
      expect(manifest).toContain(`"id": "${color.id}"`);
    }
  });

  it("draws plain ranges, with no page text in them", () => {
    const [editor] = showPages(page);
    highlights.set(page, flags);
    const ranges = [...(editor?.drawn.values() ?? [])].flat();
    expect(ranges).toHaveLength(2);
    for (const range of ranges) expect(range).toBeInstanceOf(Range);
  });
});

describe("a page's result", () => {
  it("draws each level with its own style", () => {
    const [editor] = showPages(page);
    highlights.set(page, flags);
    expect(drawn(editor)).toEqual(BOTH);
    expect(highlights.flags(page)).toBe(flags);
  });

  it("is replaced by a later one", () => {
    const [editor] = showPages(page);
    highlights.set(page, flags);
    highlights.set(page, [on(page, "Then", "hint")]);
    expect(drawn(editor)).toEqual({ strong: [], hint: ["Then"] });
  });

  it("can be an empty list, which is not the same as none", () => {
    const [editor] = showPages(page);
    expect(highlights.flags(page)).toBeUndefined();
    highlights.set(page, flags);
    highlights.set(page, []);
    expect(highlights.flags(page)).toEqual([]);
    expect(drawn(editor)).toEqual(NOTHING);
  });

  it("goes away when cleared", () => {
    const [editor] = showPages(page);
    highlights.set(page, flags);
    highlights.clear(page);
    expect(highlights.flags(page)).toBeUndefined();
    expect(drawn(editor)).toEqual(NOTHING);
  });

  it("draws nothing when a page without one is cleared", () => {
    const [editor] = showPages(page);
    const draws = editor?.draws;
    highlights.clear(page);
    expect(editor?.draws).toBe(draws);
  });

  it("does not throw for places past the end of the page", () => {
    showPages(page);
    const past = makeFlag({
      start: { line: 90, character: 0 },
      end: { line: 90, character: 500 },
    });
    expect(() => {
      highlights.set(page, [past]);
    }).not.toThrow();
  });
});

describe("with several editors", () => {
  it("draws on every editor of the page and no other", () => {
    const other = openPage(TEXT, "other.md");
    const [first, second, third] = showPages(page, other, page);
    const draws = second?.draws;
    highlights.set(page, flags);
    expect(drawn(first)).toEqual(BOTH);
    expect(drawn(third)).toEqual(BOTH);
    expect(second?.draws).toBe(draws);
  });

  it("draws a result that arrived while the page was hidden", () => {
    highlights.set(page, flags);
    const [editor] = showPages(page);
    expect(drawn(editor)).toEqual(BOTH);
  });

  it("draws again after switching to another page and back", () => {
    const other = openPage(TEXT, "other.md");
    showPages(page);
    highlights.set(page, flags);
    const [away] = showPages(other);
    expect(drawn(away)).toEqual(NOTHING);
    const [back] = showPages(page);
    expect(drawn(back)).toEqual(BOTH);
  });

  it("draws on both halves of a split editor", () => {
    highlights.set(page, flags);
    const [left, right] = showPages(page, page);
    expect(drawn(left)).toEqual(BOTH);
    expect(drawn(right)).toEqual(BOTH);
    editPage(page, [{ range: new Range(0, 0, 0, 0), text: "\n" }]);
    expect(drawn(left)).toEqual(BOTH);
    expect(drawn(right)).toEqual(BOTH);
  });

  it("keeps the result when only the tab is closed", () => {
    showPages(page);
    highlights.set(page, flags);
    showPages();
    const [editor] = showPages(page);
    expect(drawn(editor)).toEqual(BOTH);
  });

  it("forgets the result when the page is closed", () => {
    highlights.set(page, flags);
    closePage(page);
    const again = openPage(TEXT);
    const [editor] = showPages(again);
    expect(highlights.flags(again)).toBeUndefined();
    expect(drawn(editor)).toEqual(NOTHING);
  });

  it("removes the drawing if the page closes while still shown", () => {
    const [editor] = showPages(page);
    highlights.set(page, flags);
    closePage(page);
    expect(drawn(editor)).toEqual(NOTHING);
  });
});

describe("while the writer types", () => {
  let editor: FakeEditor | undefined;
  let changed: string[];

  function start(text: string): void {
    page = openPage(text);
    flags = [on(page, "big button"), on(page, "save your work", "hint")];
    [editor] = showPages(page);
    highlights.set(page, flags);
    changed = [];
    highlights.onDidChange((document) => {
      changed.push(document.uri.toString());
    });
  }

  function type(words: string, text: string): void {
    const { start, end } = on(page, words);
    editPage(page, [
      {
        range: new Range(start.line, start.character, end.line, end.character),
        text,
      },
    ]);
  }

  it.each([
    ["LF", TEXT],
    ["CRLF", TEXT.replaceAll("\n", "\r\n")],
  ])("keeps the highlights on their words, with %s", (_name, text) => {
    start(text);
    type("# Menu", "# The menu\n\nMore text.");
    type("Click", "Now click\n");
    expect(drawn(editor)).toEqual(BOTH);
    expect(highlights.flags(page)).toEqual([
      on(page, "big button"),
      on(page, "save your work", "hint"),
    ]);
    expect(changed).toEqual([page.uri.toString(), page.uri.toString()]);
  });

  it("drops only the highlight being edited", () => {
    start(TEXT);
    type("big", "small");
    expect(drawn(editor)).toEqual({ strong: [], hint: ["save your work"] });
    expect(highlights.flags(page)).toEqual([
      on(page, "save your work", "hint"),
    ]);
    expect(changed).toHaveLength(1);
  });

  it("marks a fix outdated, and says so, when text is typed by it", () => {
    start(TEXT);
    const flag = on(page, "big button");
    const { start: from, end: to } = flag;
    const edit = { start: from, end: to, before: "big button", after: "key" };
    highlights.set(page, [
      {
        ...flag,
        fix: {
          kind: "edits",
          title: "Fix",
          edits: [edit],
          order: 3,
          check: undefined,
        },
      },
    ]);
    editPage(page, [{ range: { start: to, end: to }, text: " now" }]);
    expect(highlights.flags(page)).toEqual([
      { ...flag, fix: { kind: "outdated" } },
    ]);
    expect(changed).toHaveLength(1);
  });

  it("keeps an empty result after the last highlight is dropped", () => {
    start(TEXT);
    type("big", "small");
    type("save", "keep");
    expect(highlights.flags(page)).toEqual([]);
    expect(drawn(editor)).toEqual(NOTHING);
  });

  it.each([
    [
      "an edit after every highlight",
      () => {
        type(".\n", "!\n");
        type("\n", "\nThe end.\n");
      },
    ],
    [
      "an event with no edits, such as saving",
      () => {
        editPage(page, []);
      },
    ],
  ])("does not draw again after %s", (_name, act) => {
    start("# A big button, then save your work. More.\n");
    const draws = editor?.draws;
    act();
    expect(editor?.draws).toBe(draws);
    expect(changed).toEqual([]);
    expect(highlights.flags(page)).toBe(flags);
  });

  /** Replaces the whole page with the same text, as pasting over it would. */
  function replaceAll(): void {
    const text = page.getText();
    const { line, character } = placeAt(text, text.length);
    editPage(page, [{ range: new Range(0, 0, line, character), text }]);
  }

  const CRLF_TEXT = TEXT.replaceAll("\n", "\r\n");

  it.each([
    ["LF to CRLF", TEXT, CRLF_TEXT],
    ["CRLF to LF", CRLF_TEXT, TEXT],
  ])(
    "keeps everything when only line endings change, %s",
    (_name, from, to) => {
      start(from);
      const draws = editor?.draws;
      changeLineEndings(page);
      expect(page.getText()).toBe(to);
      changeLineEndings(page);
      expect(page.getText()).toBe(from);
      expect(highlights.flags(page)).toBe(flags);
      expect(editor?.draws).toBe(draws);
      expect(changed).toEqual([]);
    },
  );

  it.each([
    ["the page as it was opened", () => undefined],
    [
      "new line endings",
      () => {
        changeLineEndings(page);
      },
    ],
  ])("drops all when the whole page is replaced, after %s", (_name, first) => {
    start(TEXT);
    first();
    replaceAll();
    expect(highlights.flags(page)).toEqual([]);
    expect(drawn(editor)).toEqual(NOTHING);
    expect(changed).toHaveLength(1);
  });

  it("drops all when lines are added along with new line endings", () => {
    start(TEXT);
    changeLineEndings(page, `New first line.\n${TEXT}`);
    expect(highlights.flags(page)).toEqual([]);
    expect(drawn(editor)).toEqual(NOTHING);
    expect(changed).toHaveLength(1);
  });

  it("ignores edits to other pages", () => {
    start(TEXT);
    const draws = editor?.draws;
    const other = openPage(TEXT, "other.md");
    editPage(other, [{ range: new Range(0, 0, 0, 0), text: "\n" }]);
    expect(highlights.flags(page)).toBe(flags);
    expect(highlights.flags(other)).toBeUndefined();
    expect(editor?.draws).toBe(draws);
    expect(changed).toEqual([]);
  });

  it("moves the highlights of a hidden page too", () => {
    start(TEXT);
    showPages();
    type("# Menu", "# Menu\n\nNew.");
    [editor] = showPages(page);
    expect(drawn(editor)).toEqual(BOTH);
  });

  it("stops telling a listener that was disposed", () => {
    start(TEXT);
    const heard: string[] = [];
    const listening = highlights.onDidChange(() => {
      heard.push("changed");
    });
    type("big", "small");
    listening.dispose();
    type("save", "keep");
    expect(heard).toEqual(["changed"]);
    expect(changed).toHaveLength(2);
  });
});

describe("dispose", () => {
  it("removes both styles and stops listening", () => {
    const [editor] = showPages(page);
    highlights.set(page, flags);
    let calls = 0;
    highlights.onDidChange(() => {
      calls += 1;
    });
    expect(pageListenerCount()).toBe(3);
    const draws = editor?.draws;
    highlights.dispose();
    expect(pageListenerCount()).toBe(0);
    expect(decorationTypes.map((record) => record.disposed)).toEqual([
      true,
      true,
    ]);
    editPage(page, [{ range: new Range(2, 0, 2, 0), text: "\n" }]);
    showPages(page);
    expect(editor?.draws).toBe(draws);
    expect(highlights.flags(page)).toBeUndefined();
    expect(calls).toBe(0);
  });
});
