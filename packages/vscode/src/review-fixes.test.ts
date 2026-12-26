import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RECHECK_AFTER_FIX_COMMAND } from "./quick-fix.js";
import { createFixReview } from "./review-fixes.js";
import { makeFlag } from "./test-support/flags.js";
import {
  appliedEdits,
  closePage,
  commands,
  editPage,
  executed,
  openPage,
  pageListenerCount,
  previews,
  Range,
  reset,
  shownDocuments,
  state,
  workspace,
  type FakeDocument,
} from "./test-support/vscode.js";
import type { CountEvent } from "./worker/count-messages.js";
import type { PageEdit, PageFlag } from "./worker/messages.js";

const TEXT = "one two three\n";

function flag(
  from: number,
  to: number,
  before: string,
  after: string,
  check: string,
): PageFlag {
  const start = { line: 0, character: from };
  const end = { line: 0, character: to };
  const edit: PageEdit = { start, end, before, after };
  return makeFlag({
    start,
    end,
    fix: { kind: "edits", title: "Fix", edits: [edit], order: 3, check },
  });
}

const FLAGS = [
  flag(0, 3, "one", "1", "term.one"),
  flag(4, 7, "two", "2", "term.two"),
  flag(8, 13, "three", "3", "term.three"),
];

let counts: CountEvent[];
let said: string[];

/** The review, as far as the stand-in's pages reach. */
interface Review {
  review(page: FakeDocument): Promise<void>;
  fixCount(page: FakeDocument, flags: readonly PageFlag[]): number;
  dispose(): void;
}

const reviews: { create: (flags: readonly PageFlag[] | undefined) => Review } =
  {
    create: (flags) => build(flags),
  };

function create(flags: readonly PageFlag[] | undefined = FLAGS): Review {
  return reviews.create(flags);
}

function build(flags: readonly PageFlag[] | undefined) {
  return createFixReview({
    flags: () => flags,
    count: (_page, event) => counts.push(event),
    tell: (message) => said.push(message),
  });
}

/** A review, with the preview it opened. */
function reviewing(text = TEXT) {
  const page = openPage(text);
  const fixes = create();
  const done = fixes.review(page);
  return { page, fixes, done };
}

function preview(number = 0) {
  const found = previews[number];
  if (found === undefined) throw new Error("No preview.");
  return found;
}

const rechecked = (page: FakeDocument) => [
  { id: RECHECK_AFTER_FIX_COMMAND, args: [page.uri.toString()] },
];

// Also after a failure, or the next tests would hang on a stand-in answer.
afterEach(() => {
  vi.restoreAllMocks();
});

beforeEach(() => {
  reset();
  counts = [];
  said = [];
});

describe("the review of all fixes", () => {
  it("lists every fix unticked, and changes nothing by itself", () => {
    const { page } = reviewing();
    const unticked = { needsConfirmation: true, label: "Tulis" };
    expect(preview().rows).toMatchObject([
      { newText: "1", metadata: unticked },
      { newText: "2", metadata: unticked },
      { newText: "3", metadata: unticked },
    ]);
    expect(page.getText()).toBe(TEXT);
    expect(counts).toEqual([]);
  });

  it("counts the fixes that went in, and checks the page again", async () => {
    const { page, done } = reviewing();
    preview().apply(0, 2);
    await done;
    expect(page.getText()).toBe("1 two 3\n");
    expect(counts).toEqual([
      { kind: "saved", checks: ["term.one", "term.three"] },
    ]);
    expect(executed).toEqual(rechecked(page));
  });

  it("counts only once the new check is over, also when it fails", async () => {
    let fail = (): void => undefined;
    vi.spyOn(commands, "executeCommand").mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          fail = () => {
            reject(new Error("no"));
          };
        }),
    );
    const { done } = reviewing();
    preview().apply(1);
    await new Promise((resolve) => setTimeout(resolve));
    expect(counts).toEqual([]);
    fail();
    await done;
    expect(counts).toEqual([{ kind: "saved", checks: ["term.two"] }]);
  });

  it.each([
    [
      "it is discarded",
      () => {
        preview().discard();
      },
    ],
    [
      "nothing is ticked",
      () => {
        preview().apply();
      },
    ],
  ])("counts a preview when %s", async (_name, answer) => {
    const { done } = reviewing();
    answer();
    await done;
    expect(counts).toEqual([{ kind: "preview" }]);
    expect(executed).toEqual([]);
  });

  it("counts a preview when typing made VS Code refuse", async () => {
    const { page, done } = reviewing();
    editPage(page, [{ range: new Range(1, 0, 1, 0), text: "x" }]);
    preview().apply(0);
    await done;
    expect(page.getText()).toBe(`${TEXT}x`);
    expect(counts).toEqual([{ kind: "preview" }]);
  });

  it("writes the page's own line endings", async () => {
    const page = openPage("a\r\nb\r\n");
    const split = makeFlag({
      start: { line: 0, character: 0 },
      end: { line: 1, character: 1 },
      fix: {
        kind: "edits",
        title: "Fix",
        edits: [
          {
            start: { line: 0, character: 0 },
            end: { line: 1, character: 1 },
            before: "a\nb",
            after: "c\nd",
          },
        ],
        order: 3,
        check: "term.a",
      },
    });
    const done = create([split]).review(page);
    expect(preview().rows[0]?.newText).toBe("c\r\nd");
    preview().apply(0);
    await done;
    expect(counts).toEqual([{ kind: "saved", checks: ["term.a"] }]);
  });

  it("counts nothing when the change is not one of its own", async () => {
    const page = openPage(TEXT);
    vi.spyOn(workspace, "applyEdit").mockImplementationOnce(() => {
      editPage(page, [{ range: new Range(0, 0, 0, 0), text: "New " }]);
      return Promise.resolve(true);
    });
    await create().review(page);
    expect(counts).toEqual([]);
    expect(executed).toEqual(rechecked(page));
  });

  it("counts nothing when VS Code fails the edit", async () => {
    vi.spyOn(workspace, "applyEdit").mockRejectedValueOnce(new Error("no"));
    await create().review(openPage(TEXT));
    expect(counts).toEqual([]);
    expect(executed).toEqual([]);
  });

  it("counts a preview when VS Code turns the edit down", async () => {
    state.refusesEdits = true;
    await create().review(openPage(TEXT));
    expect(counts).toEqual([{ kind: "preview" }]);
  });

  it("opens a second preview while the first is unanswered", async () => {
    const { page, fixes, done } = reviewing();
    const second = fixes.review(page);
    // VS Code turns the first one down as the second opens.
    await done;
    expect(counts).toEqual([{ kind: "preview" }]);
    preview(1).apply(1);
    await second;
    expect(counts).toEqual([
      { kind: "preview" },
      { kind: "saved", checks: ["term.two"] },
    ]);
  });

  it("adds no listener, and needs none when the page is closed", async () => {
    const listening = pageListenerCount();
    const { page, done } = reviewing();
    expect(pageListenerCount()).toBe(listening);
    closePage(page);
    expect(counts).toEqual([]);
    preview().discard();
    await done;
    expect(counts).toEqual([{ kind: "preview" }]);
  });

  it("ignores an answer that comes after it was disposed", async () => {
    const { page, fixes, done } = reviewing();
    fixes.dispose();
    preview().apply(0);
    await done;
    expect(counts).toEqual([]);
    expect(executed).toEqual([]);
    await fixes.review(page);
    expect(appliedEdits).toHaveLength(1);
  });

  it("keeps two pages apart", async () => {
    const { page, fixes, done } = reviewing();
    const other = openPage("one two three\nfour\n", "docs/other.md");
    const second = fixes.review(other);
    await done;
    preview(1).apply(2);
    await second;
    expect(page.getText()).toBe(TEXT);
    expect(other.getText()).toBe("one two 3\nfour\n");
    expect(counts).toEqual([
      { kind: "preview" },
      { kind: "saved", checks: ["term.three"] },
    ]);
    expect(executed).toEqual(rechecked(other));
  });

  it("reads the page that is open now, if it was opened again", async () => {
    const { page, done } = reviewing();
    closePage(page);
    const again = openPage(TEXT);
    preview().apply(0);
    await done;
    expect(again.getText()).toBe("1 two three\n");
    expect(counts).toEqual([{ kind: "saved", checks: ["term.one"] }]);
  });

  it("says so when there is no fix, and opens nothing", async () => {
    await create([makeFlag()]).review(openPage(TEXT));
    expect(said).toEqual(["No automatic fixes on this page."]);
    expect(appliedEdits).toEqual([]);
  });

  it("does nothing for a page with no result", async () => {
    const fixes = reviews.create(undefined);
    await fixes.review(openPage(TEXT));
    expect([said, counts, appliedEdits]).toEqual([[], [], []]);
  });

  it("works out the number of ticks once for each list of flags", () => {
    const page = openPage(TEXT);
    const read = vi.spyOn(page, "getText");
    const fixes = create();
    expect(fixes.fixCount(page, FLAGS)).toBe(3);
    const reads = read.mock.calls.length;
    expect(fixes.fixCount(page, FLAGS)).toBe(3);
    expect(read).toHaveBeenCalledTimes(reads);
    // A fix that only became outdated comes as a new list.
    const [first, ...rest] = FLAGS;
    const outdated: PageFlag[] = [
      makeFlag({ ...first, fix: { kind: "outdated" } }),
      ...rest,
    ];
    expect(fixes.fixCount(page, outdated)).toBe(2);
    expect(fixes.fixCount(page, [])).toBe(0);
  });
});

describe("where the keyboard goes after the review", () => {
  it("is the page once fixes went in", async () => {
    const { page, done } = reviewing();
    preview().apply(1);
    await done;
    expect(shownDocuments.map(({ document }) => document)).toEqual([page]);
  });

  it.each([
    [
      "discarded",
      () => {
        preview().discard();
      },
    ],
    [
      "answered with nothing ticked",
      () => {
        preview().apply();
      },
    ],
  ])("is left to VS Code when it is %s", async (_name, answer) => {
    const { done } = reviewing();
    answer();
    await done;
    expect(shownDocuments).toEqual([]);
  });

  it("does not open a page that was closed", async () => {
    const { page, done } = reviewing();
    closePage(page);
    preview().apply(0);
    await done;
    expect(shownDocuments).toEqual([]);
  });
});
