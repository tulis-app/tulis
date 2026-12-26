import { resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { HostCheckOutcome, PageToCheck } from "./engine-host.js";
import { createHighlights } from "./highlights.js";
import { makeFlag } from "./test-support/flags.js";
import {
  closePage,
  decorationTypes,
  openPage,
  reset,
  showPages,
  state,
  statusBarItems,
  window,
  type FakeDocument,
  type FakeFolder,
} from "./test-support/vscode.js";
import { createValidator, type Checked, type Validator } from "./validate.js";
import type { PageFlag } from "./worker/messages.js";

interface PageValidator extends Pick<
  Validator,
  "validate" | "recheckFolder" | "onDidChange" | "dispose"
> {
  onDidValidate(listener: (page: unknown) => void): { dispose(): void };
  recheckAfterFix(page: FakeDocument): Checked;
  hideKind(page: FakeDocument, check: string): number;
  status(page: FakeDocument): string | undefined;
}

interface Asked {
  readonly page: PageToCheck;
  readonly reply: (outcome: HostCheckOutcome) => void;
}

const TEXT = "# Menu\n\nClick the big button now.\nThen save your work.\n";
const HEADING = "heading.case.h1";
const WORDS = "term.click";

function flag(line: number, dismiss: string | undefined): PageFlag {
  return makeFlag({
    start: { line, character: 0 },
    end: { line, character: 4 },
    dismiss,
  });
}

const HEADING_FLAG = flag(0, HEADING);
const WORD_FLAG = flag(2, WORDS);
const CHOSEN_FLAG = flag(3, undefined);
const FLAGS = [HEADING_FLAG, WORD_FLAG, CHOSEN_FLAG];

function folder(name: string): FakeFolder {
  return { name, uri: { scheme: "file", fsPath: resolve(name) } };
}

interface PageHighlights {
  flags(page: FakeDocument): readonly PageFlag[] | undefined;
}

let asked: Asked[];
let highlights: PageHighlights;
let validator: PageValidator;

beforeEach(() => {
  reset();
  state.folders = [folder("docs"), folder("other")];
  asked = [];
  const drawn = createHighlights();
  highlights = drawn;
  validator = createValidator({
    check: (page) =>
      new Promise((reply) => {
        asked.push({ page, reply });
      }),
    learning: () => undefined,
    highlights: drawn,
    log: window.createOutputChannel("Tulis", { log: true }),
    isStopped: () => false,
    showStopped: () => undefined,
    chooseBranch: () => undefined,
  });
});

function guide(name = "docs/guide.md"): FakeDocument {
  const page = openPage(TEXT, name);
  showPages(page);
  return page;
}

function reply(number: number, outcome: HostCheckOutcome): void {
  const check = asked[number];
  if (check === undefined) throw new Error("No such check.");
  check.reply(outcome);
}

function found(flags: readonly PageFlag[]): HostCheckOutcome {
  return { kind: "checked", lines: "all", flags, notes: [] };
}

/** Validates the page and answers with these flags. */
async function validated(
  page: FakeDocument,
  flags: readonly PageFlag[] = FLAGS,
): Promise<readonly PageFlag[] | undefined> {
  showPages(page);
  const done = validator.validate(page.uri);
  reply(asked.length - 1, found(flags));
  return done;
}

function shownOn(page: FakeDocument): readonly PageFlag[] | undefined {
  return highlights.flags(page);
}

describe("hiding a kind of flag", () => {
  it("takes its flags off the page and says how many", async () => {
    const page = guide();
    await validated(page);
    const [editor] = showPages(page);
    let calls = 0;
    validator.onDidChange(() => {
      calls += 1;
    });
    const [strong] = decorationTypes.map(({ type }) => type);
    expect(validator.hideKind(page, WORDS)).toBe(1);
    expect(shownOn(page)).toEqual([HEADING_FLAG, CHOSEN_FLAG]);
    expect(shownOn(page)?.[0]).toBe(HEADING_FLAG);
    expect(shownOn(page)?.[1]).toBe(CHOSEN_FLAG);
    expect(calls).toBeGreaterThan(0);
    expect(validator.status(page)).toBe("Tulis: 2 flags (2 strong)");
    expect(statusBarItems[0]?.item.text).toBe("Tulis: 2 flags (2 strong)");
    expect(strong && editor?.drawn.get(strong)).toHaveLength(2);
  });

  it("leaves the list alone when there is nothing to take", async () => {
    const page = guide();
    await validated(page);
    const before = shownOn(page);
    expect(validator.hideKind(page, "term.none")).toBe(0);
    expect(shownOn(page)).toBe(before);
    expect(validator.hideKind(page, WORDS)).toBe(1);
    const after = shownOn(page);
    expect(validator.hideKind(page, WORDS)).toBe(0);
    expect(shownOn(page)).toBe(after);
  });

  it("hides it from a later check and a re-check too", async () => {
    const page = guide();
    await validated(page);
    validator.hideKind(page, WORDS);
    await expect(validated(page)).resolves.toEqual([HEADING_FLAG, CHOSEN_FLAG]);
    const done = validator.recheckAfterFix(page);
    reply(2, found(FLAGS));
    await expect(done).resolves.toEqual([HEADING_FLAG, CHOSEN_FLAG]);
    expect(shownOn(page)).toEqual([HEADING_FLAG, CHOSEN_FLAG]);
  });

  it("keeps every kind hidden so far out of a later check", async () => {
    const page = guide();
    await validated(page);
    validator.hideKind(page, WORDS);
    validator.hideKind(page, HEADING);
    await expect(validated(page)).resolves.toEqual([CHOSEN_FLAG]);
  });

  it("hides it from a check that was already running", async () => {
    const page = guide();
    const done = validator.validate(page.uri);
    expect(validator.hideKind(page, WORDS)).toBe(0);
    reply(0, found(FLAGS));
    await expect(done).resolves.toEqual([HEADING_FLAG, CHOSEN_FLAG]);
    expect(shownOn(page)).toEqual([HEADING_FLAG, CHOSEN_FLAG]);
  });

  it("says there are no flags left when none remain", async () => {
    const page = guide();
    await validated(page, [WORD_FLAG]);
    validator.hideKind(page, WORDS);
    expect(validator.status(page)).toBe("Tulis: no flags left");
    await validated(page, [WORD_FLAG]);
    expect(validator.status(page)).toBe("Tulis: no flags left");
  });

  it("hides it on one page only", async () => {
    const first = guide();
    const second = guide("docs/second.md");
    await validated(first);
    await validated(second);
    validator.hideKind(first, WORDS);
    expect(shownOn(first)).toHaveLength(2);
    expect(shownOn(second)).toBe(FLAGS);
    await expect(validated(second)).resolves.toHaveLength(3);
    validator.hideKind(second, HEADING);
    await expect(validated(first)).resolves.toEqual([
      HEADING_FLAG,
      CHOSEN_FLAG,
    ]);
    await expect(validated(second)).resolves.toEqual([WORD_FLAG, CHOSEN_FLAG]);
  });

  it("is forgotten when the page is closed, and only then", async () => {
    const page = guide();
    await validated(page);
    validator.hideKind(page, WORDS);
    // A page that can't be checked loses its flags, not what was dismissed.
    const failed = validator.validate(page.uri);
    reply(1, { kind: "not-checked", reason: { kind: "missing" } });
    await failed;
    await expect(validated(page)).resolves.toHaveLength(2);
    closePage(page);
    const again = guide();
    await expect(validated(again)).resolves.toHaveLength(3);
  });

  it("does nothing for a page that was closed", async () => {
    const page = guide();
    await validated(page);
    closePage(page);
    expect(validator.hideKind(page, WORDS)).toBe(0);
    showPages(page);
    await expect(validated(page)).resolves.toHaveLength(3);
  });
});

describe("checking a folder's pages again", () => {
  it("re-checks quietly each of its pages that has a result", async () => {
    const first = guide();
    const second = guide("docs/sub/second.md");
    const elsewhere = guide("other/page.md");
    guide("docs/never.md");
    await validated(first);
    await validated(second);
    await validated(elsewhere);
    asked.length = 0;
    validator.recheckFolder(resolve("docs"));
    expect(asked.map(({ page }) => [page.file, page.count])).toEqual([
      [first.uri.fsPath, false],
      [second.uri.fsPath, false],
    ]);
  });
});

describe("hearing of a Validate", () => {
  /** Each time: the page heard of, and what was shown on it then. */
  function listen() {
    const heard: unknown[] = [];
    const order: string[] = [];
    const subscription = validator.onDidValidate((page) => {
      heard.push(page);
      order.push("validated");
    });
    validator.onDidChange(() => {
      order.push("changed");
    });
    return { heard, order, subscription };
  }

  it("comes with the result, before what is shown changes", async () => {
    const page = guide();
    const { heard, order } = listen();
    const done = validator.validate(page.uri);
    order.length = 0;
    reply(0, found(FLAGS));
    await done;
    expect(heard).toEqual([page]);
    expect(order[0]).toBe("validated");
    expect(order).toContain("changed");
  });

  it("does not come for a re-check or a check that failed", async () => {
    const page = guide();
    await validated(page);
    const { heard, subscription } = listen();
    const again = validator.recheckAfterFix(page);
    reply(1, found(FLAGS));
    await again;
    const failed = validator.validate(page.uri);
    reply(2, { kind: "failed", problem: "not-a-repo", errorName: undefined });
    await failed;
    expect(heard).toEqual([]);
    subscription.dispose();
    await validated(page);
    expect(heard).toEqual([]);
  });
});
