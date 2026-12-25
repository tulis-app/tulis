import { beforeEach, describe, expect, it } from "vitest";
import {
  createQuickFixes,
  providedCodeActionKinds,
  RECHECK_AFTER_FIX_COMMAND,
} from "./quick-fix.js";
import { makeFlag } from "./test-support/flags.js";
import {
  CodeAction,
  CodeActionKind,
  openPage,
  Range,
  reset,
  type FakeDocument,
} from "./test-support/vscode.js";
import type { PageEdit, PageFlag } from "./worker/messages.js";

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
    fix: { kind: "edits", title, edits },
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
      arguments: [address],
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
