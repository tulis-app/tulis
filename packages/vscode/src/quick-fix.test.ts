import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyFix,
  canApply,
  createQuickFixes,
  providedCodeActionKinds,
  RECHECK_AFTER_FIX_COMMAND,
} from "./quick-fix.js";
import { makeFlag } from "./test-support/flags.js";
import {
  appliedEdits,
  CodeAction,
  CodeActionKind,
  commands,
  executed,
  openPage,
  Range,
  reset,
  state,
  workspace,
  type FakeDocument,
} from "./test-support/vscode.js";
import type { FlagFix, PageEdit, PageFlag } from "./worker/messages.js";

/** The provider, as far as the stand-in's pages reach. */
interface Provider {
  provideCodeActions(
    page: FakeDocument,
    range: Range,
    context: { readonly only: CodeActionKind | undefined },
    token: unknown,
  ): unknown;
}

function actions(
  page: FakeDocument,
  flags: readonly PageFlag[] | undefined,
  range = new Range(0, 8, 0, 8),
  only?: CodeActionKind,
): CodeAction[] {
  const provider: Provider = createQuickFixes({ flags: () => flags });
  const found = provider.provideCodeActions(page, range, { only }, undefined);
  if (!Array.isArray(found)) throw new Error("Not a list.");
  const list: unknown[] = found;
  return list.filter((item) => item instanceof CodeAction);
}

/** An edit on one line. */
function edit(
  line: number,
  from: number,
  to: number,
  before: string,
  after: string,
): PageEdit {
  return {
    start: { line, character: from },
    end: { line, character: to },
    before,
    after,
  };
}

/** A flag on "login" in "Please login now." with these edits. */
function flag(
  edits: readonly PageEdit[],
  title = 'Tulis: change to "log in"',
): PageFlag {
  return makeFlag({
    start: { line: 0, character: 7 },
    end: { line: 0, character: 12 },
    fix: { kind: "edits", title, edits, order: 3, check: undefined },
  });
}

const LOGIN = edit(0, 7, 12, "login", "log in");
const TEXT = "Please login now.\nThen save.\n";

function changes(action: CodeAction | undefined) {
  return action?.edit?.replacements.map(({ uri, range, newText }) => ({
    page: uri.toString(),
    range,
    newText,
  }));
}

beforeEach(reset);

describe("the quick fixes", () => {
  it("are only quick fixes", () => {
    expect(providedCodeActionKinds).toEqual([CodeActionKind.QuickFix]);
  });

  it("change the page and then ask for a new check", () => {
    const page = openPage(TEXT);
    const [action, ...others] = actions(page, [
      flag([LOGIN, edit(1, 0, 4, "Then", "Next")]),
    ]);
    const address = page.uri.toString();
    expect(others).toEqual([]);
    expect(action?.title).toBe('Tulis: change to "log in"');
    expect(action?.kind).toEqual(CodeActionKind.QuickFix);
    expect(changes(action)).toEqual([
      { page: address, range: new Range(0, 7, 0, 12), newText: "log in" },
      { page: address, range: new Range(1, 0, 1, 4), newText: "Next" },
    ]);
    expect(action?.command).toEqual({
      command: RECHECK_AFTER_FIX_COMMAND,
      title: action?.title,
      arguments: [address, 1],
    });
    expect(RECHECK_AFTER_FIX_COMMAND).toBe("tulis.recheckAfterFix");
  });

  it("offer one fix for each flag that touches the asked range", () => {
    const page = openPage(TEXT);
    const flags = [flag([LOGIN], "first"), flag([LOGIN], "second")];
    const titles = (range: Range) =>
      actions(page, flags, range).map(({ title }) => title);
    expect(titles(new Range(0, 0, 0, 7))).toEqual(["first", "second"]);
    expect(titles(new Range(0, 12, 1, 2))).toEqual(["first", "second"]);
    expect(titles(new Range(0, 0, 1, 0))).toEqual(["first", "second"]);
    expect(titles(new Range(0, 0, 0, 6))).toEqual([]);
    expect(titles(new Range(0, 13, 0, 13))).toEqual([]);
  });

  it("offer nothing for flags with no fix or an outdated one", () => {
    const at = {
      start: { line: 0, character: 7 },
      end: { line: 0, character: 12 },
    };
    const flags = [
      makeFlag({ ...at, fix: { kind: "none" } }),
      makeFlag({ ...at, fix: { kind: "outdated" } }),
    ];
    expect(actions(openPage(TEXT), flags)).toEqual([]);
    expect(actions(openPage(TEXT), undefined)).toEqual([]);
  });

  it("are not offered when any of the text has changed", () => {
    const stale = [
      flag([edit(0, 7, 12, "logon", "log in")]),
      flag([LOGIN, edit(1, 0, 4, "When", "Next")]),
      flag([edit(9, 0, 4, "Then", "Next")]),
    ];
    expect(actions(openPage(TEXT), stale)).toEqual([]);
  });

  it("treat line endings as equal and write the page's own", () => {
    const page = openPage("Please login\r\nnow.\r\n");
    const split: PageEdit = {
      start: { line: 0, character: 7 },
      end: { line: 1, character: 3 },
      before: "login\nnow",
      after: "log in\nnow",
    };
    const [action] = actions(page, [flag([split])]);
    expect(changes(action)?.[0]?.newText).toBe("log in\r\nnow");

    const lf = openPage("Please login\nnow.\n");
    const crlf = { ...split, before: "login\r\nnow", after: "a\r\nb\rc" };
    expect(changes(actions(lf, [flag([crlf])])[0])?.[0]?.newText).toBe(
      "a\nb\nc",
    );
  });

  it("add text where nothing stood", () => {
    const [action] = actions(openPage(TEXT), [
      flag([edit(0, 7, 7, "", "to ")]),
    ]);
    expect(changes(action)?.[0]).toMatchObject({
      range: new Range(0, 7, 0, 7),
      newText: "to ",
    });
  });

  it("are left out when another kind of action is asked for", () => {
    const page = openPage(TEXT);
    const found = (only: CodeActionKind) =>
      actions(page, [flag([LOGIN])], undefined, only).length;
    expect(found(CodeActionKind.Source)).toBe(0);
    expect(found(CodeActionKind.Refactor)).toBe(0);
    expect(found(new CodeActionKind("quickfix.other"))).toBe(0);
    expect(found(CodeActionKind.QuickFix)).toBe(1);
    expect(found(CodeActionKind.Empty)).toBe(1);
  });
});

/** The two ways to a fix, as far as the stand-in's pages reach. */
interface Fixes {
  apply(
    page: FakeDocument,
    fix: FlagFix,
    rechecked?: () => void,
  ): Promise<boolean>;
  can(page: FakeDocument, fix: FlagFix): boolean;
}

const fixes: Fixes = { apply: applyFix, can: canApply };

function editsFix(...edits: PageEdit[]): FlagFix {
  return { kind: "edits", title: "Fix", edits, order: 3, check: undefined };
}

interface Case {
  readonly name: string;
  readonly text: string;
  readonly fix: FlagFix;
  /** The page's text once fixed; undefined when there is nothing to apply. */
  readonly after: string | undefined;
}

const CASES: readonly Case[] = [
  {
    name: "one edit",
    text: TEXT,
    fix: editsFix(LOGIN),
    after: "Please log in now.\nThen save.\n",
  },
  {
    name: "two edits",
    text: TEXT,
    fix: editsFix(LOGIN, edit(1, 0, 4, "Then", "Next")),
    after: "Please log in now.\nNext save.\n",
  },
  {
    name: "a CRLF page",
    text: "Please login\r\nnow.\r\n",
    fix: editsFix({
      start: { line: 0, character: 7 },
      end: { line: 1, character: 3 },
      before: "login\nnow",
      after: "log in\nright now",
    }),
    after: "Please log in\r\nright now.\r\n",
  },
  { name: "no fix", text: TEXT, fix: { kind: "none" }, after: undefined },
  {
    name: "an outdated fix",
    text: TEXT,
    fix: { kind: "outdated" },
    after: undefined,
  },
  {
    name: "changed text",
    text: TEXT,
    fix: editsFix(edit(0, 7, 12, "logon", "log in")),
    after: undefined,
  },
  {
    name: "one changed place of two",
    text: TEXT,
    fix: editsFix(LOGIN, edit(1, 0, 4, "When", "Next")),
    after: undefined,
  },
  {
    name: "a place that is gone",
    text: TEXT,
    fix: editsFix(edit(9, 0, 4, "Then", "Next")),
    after: undefined,
  },
];

describe.each(CASES)("fixing with $name", ({ text, fix, after }) => {
  it("is the same from the lightbulb and from applyFix", async () => {
    const page = openPage(text);
    const offered = actions(
      page,
      [makeFlag({ end: { line: 1, character: 0 }, fix })],
      new Range(0, 0, 1, 0),
    );
    expect(offered).toHaveLength(after === undefined ? 0 : 1);
    expect(fixes.can(page, fix)).toBe(after !== undefined);
    expect(await fixes.apply(page, fix)).toBe(after !== undefined);
    expect(page.getText()).toBe(after ?? text);
    expect(appliedEdits).toHaveLength(after === undefined ? 0 : 1);
    expect(appliedEdits[0]?.replacements).toEqual(
      offered[0]?.edit?.replacements,
    );
    expect(executed).toEqual(
      after === undefined
        ? []
        : [{ id: RECHECK_AFTER_FIX_COMMAND, args: [page.uri.toString()] }],
    );
  });
});

describe("applyFix", () => {
  it("is false when VS Code refuses or fails the edit", async () => {
    const page = openPage(TEXT);
    const rechecked = vi.fn();
    state.refusesEdits = true;
    expect(await fixes.apply(page, editsFix(LOGIN), rechecked)).toBe(false);
    state.refusesEdits = false;
    vi.spyOn(workspace, "applyEdit").mockRejectedValueOnce(new Error("no"));
    expect(await fixes.apply(page, editsFix(LOGIN), rechecked)).toBe(false);
    expect(rechecked).not.toHaveBeenCalled();
    expect(page.getText()).toBe(TEXT);
    expect(executed).toEqual([]);
    vi.restoreAllMocks();
  });

  it("says when the new check is over, and only for a fix that went in", async () => {
    let finish = (): void => undefined;
    const spy = vi.spyOn(commands, "executeCommand").mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => {
            resolve(undefined);
          };
        }),
    );
    const rechecked = vi.fn();
    const page = openPage(TEXT);
    expect(await fixes.apply(page, editsFix(LOGIN), rechecked)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve));
    expect(rechecked).not.toHaveBeenCalled();
    finish();
    await new Promise((resolve) => setTimeout(resolve));
    expect(rechecked).toHaveBeenCalledOnce();
    // The word is no longer there.
    expect(await fixes.apply(page, editsFix(LOGIN), rechecked)).toBe(false);
    expect(spy).toHaveBeenCalledOnce();
    expect(rechecked).toHaveBeenCalledOnce();
    vi.restoreAllMocks();
  });

  it.each([
    ["never answers", () => new Promise<undefined>(() => undefined)],
    ["fails", () => Promise.reject(new Error("no"))],
  ])("does not depend on a check that %s", async (_, answer) => {
    // Not a spy: a spy marks a failed promise as handled, and would hide one
    // that nothing here handles.
    const real = commands.executeCommand.bind(commands);
    let runs = 0;
    commands.executeCommand = () => {
      runs += 1;
      return answer();
    };
    try {
      expect(await fixes.apply(openPage(TEXT), editsFix(LOGIN))).toBe(true);
      await new Promise((resolve) => setTimeout(resolve));
    } finally {
      commands.executeCommand = real;
    }
    expect(runs).toBe(1);
  });
});
