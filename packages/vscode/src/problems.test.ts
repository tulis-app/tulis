import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHighlights, type Highlights } from "./highlights.js";
import { createProblems, problemText, type Problems } from "./problems.js";
import { makeFlag } from "./test-support/flags.js";
import {
  closePage,
  diagnosticCollections,
  editPage,
  openPage,
  Position,
  Range,
  reset,
  showPages,
  type FakeDocument,
} from "./test-support/vscode.js";
import type { PageFlag } from "./worker/messages.js";

/** The highlights, as this file uses them: with the stand-in's pages. */
interface PageHighlights {
  set(page: FakeDocument, flags: readonly PageFlag[]): void;
  clear(page: FakeDocument): void;
  flags(page: FakeDocument): readonly PageFlag[] | undefined;
}

const flag = (line: number, parts: Partial<PageFlag> = {}) =>
  makeFlag({
    start: { line, character: 0 },
    end: { line, character: 5 },
    ...parts,
  });

let real: Highlights;
let highlights: PageHighlights;
let problems: Problems;
let on: boolean;
let page: ReturnType<typeof openPage>;

beforeEach(() => {
  reset();
  on = true;
  real = createHighlights();
  highlights = real;
  problems = createProblems(real, () => on);
  page = openPage("login\nlogin\nlogin\n", resolve("docs/a.md"));
  showPages(page);
});

afterEach(() => {
  problems.dispose();
  real.dispose();
});

const only = () => diagnosticCollections.at(-1);
const listed = (of: FakeDocument = page) =>
  only()?.listed.get(of.uri.toString());
const marked = (of: FakeDocument) => highlights.flags(of);
const lines = () => listed()?.map((found) => found.range.start.line);

describe("the list in the Problems panel", () => {
  it("has one diagnostic for each flag, all of one level", () => {
    highlights.set(page, [flag(0), flag(1, { level: "hint" })]);
    expect(
      listed()?.map(({ message, severity, source }) => ({
        message,
        severity,
        source,
      })),
    ).toEqual(
      ["Strong", "Hint"].map((level) => ({
        message: `${level}: Login (verb). You wrote "login", house style "log in".`,
        severity: 2,
        source: "Tulis",
      })),
    );
    expect(listed()?.[0]?.range).toEqual(new Range(0, 0, 0, 5));
  });

  it("follows the highlights", () => {
    highlights.set(page, [flag(1), flag(2)]);
    editPage(page, [{ range: new Range(0, 0, 0, 0), text: "new\n" }]);
    expect(lines()).toEqual([2, 3]);
    // Typing inside a flag drops it.
    editPage(page, [{ range: new Range(2, 1, 2, 2), text: "x" }]);
    expect(lines()).toEqual([3]);
    // Dismissed or fixed: a shorter list is set.
    highlights.set(page, []);
    expect(listed()).toBeUndefined();
    highlights.set(page, [flag(1)]);
    highlights.clear(page);
    expect(listed()).toBeUndefined();
    highlights.set(page, [flag(1)]);
    closePage(page);
    expect(listed()).toBeUndefined();
  });

  it("lists at most 1,000 a page", () => {
    highlights.set(
      page,
      Array.from({ length: 1_001 }, () => flag(0)),
    );
    expect(listed()).toHaveLength(1_000);
  });

  it("is removed at once when off, and filled again when on", () => {
    highlights.set(page, [flag(0)]);
    on = false;
    problems.refresh();
    expect(only()?.disposed).toBe(true);
    highlights.set(page, [flag(1)]);
    expect(diagnosticCollections).toHaveLength(1);
    on = true;
    problems.refresh();
    expect(diagnosticCollections).toHaveLength(2);
    expect(lines()).toEqual([1]);
    problems.refresh();
    expect(diagnosticCollections).toHaveLength(2);
  });

  it("is never made while the setting is off", () => {
    problems.dispose();
    reset();
    on = false;
    problems = createProblems(real, () => on);
    highlights.set(openPage("login\n", resolve("docs/b.md")), [flag(0)]);
    expect(diagnosticCollections).toEqual([]);
  });

  it("goes when Tulis closes", () => {
    highlights.set(page, [flag(0)]);
    problems.dispose();
    expect(only()?.disposed).toBe(true);
  });

  it("lists 1,000 flags in under 50 ms", () => {
    const flags = Array.from({ length: 1_000 }, (_, i) => flag(i));
    // The best of three, so that a busy machine doesn't fail it.
    const times = [1, 2, 3].map(() => {
      const started = performance.now();
      highlights.set(page, flags);
      return performance.now() - started;
    });
    expect(Math.min(...times)).toBeLessThan(50);
  });
});

describe("the list after many changes", () => {
  /** The same numbers each time. */
  function numbers(seed: number): (below: number) => number {
    let state = seed;
    return (below) => {
      state = (state * 48_271) % 2_147_483_647;
      return state % below;
    };
  }

  it.each([1, 2, 3])("is always what is highlighted, run %i", (seed) => {
    const next = numbers(seed);
    const text = "login here\n".repeat(8);
    const paths = ["docs/a.md", "docs/b.md"].map((path) => resolve(path));
    const pages = paths.map((path) => openPage(text, path));
    let compared = 0;
    for (let step = 0; step < 400; step += 1) {
      const which = next(2);
      const chosen = pages[which];
      if (chosen === undefined) throw new Error("No page.");
      const line = next(8);
      switch (next(6)) {
        case 0:
          highlights.set(
            chosen,
            [0, 1, 2, 3, 4, 5, 6, 7]
              .filter(() => next(2) === 0)
              .map((at) => flag(at)),
          );
          break;
        case 1:
          editPage(chosen, [
            { range: new Range(line, 0, line, 0), text: "new\n" },
          ]);
          break;
        case 2:
          editPage(chosen, [{ range: new Range(line, 1, line, 2), text: "x" }]);
          break;
        case 3:
          highlights.clear(chosen);
          break;
        case 4:
          closePage(chosen);
          pages[which] = openPage(text, paths[which] ?? "");
          break;
        default:
          on = !on;
          problems.refresh();
      }
      for (const shown of pages) {
        const flags = marked(shown) ?? [];
        const found = (on && listed(shown)) || [];
        if (on) {
          compared += flags.length;
          expect(found.map(({ range }) => [range.start, range.end])).toEqual(
            flags.map(({ start, end }) => [
              new Position(start.line, start.character),
              new Position(end.line, end.character),
            ]),
          );
        }
      }
      if (!on) expect(only()?.disposed).toBe(true);
    }
    expect(compared).toBeGreaterThan(100);
  });
});

describe("problemText", () => {
  it("quotes a suggested sentence", () => {
    const details = {
      name: "Common sentence pattern",
      youWrote: "Do the thing.",
      target: { kind: "suggestion", text: "Do a thing." },
      usedIn: undefined,
    } as const;
    expect(problemText(makeFlag({ details }))).toBe(
      'Strong: Common sentence pattern. You wrote "Do the thing.", suggestion "Do a thing.".',
    );
  });

  it("is one line, whatever the words hold", () => {
    const hostile = [0x0a, 0x0d, 0x00, 0x2028, 0x202e, 0x2066]
      .map((code) => String.fromCodePoint(code))
      .join("");
    const details = {
      name: `Name${hostile}`,
      youWrote: hostile,
      target: { kind: "house-style", text: hostile },
      usedIn: undefined,
    } as const;
    const text = problemText(makeFlag({ details }));
    const codes = Array.from({ length: text.length }, (_, i) =>
      text.charCodeAt(i),
    );
    expect(codes.filter((code) => code < 0x20 || code >= 0x2000)).toEqual([]);
  });
});
