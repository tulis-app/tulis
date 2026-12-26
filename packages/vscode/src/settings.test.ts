// The two settings, read and acted on.
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Uri, window } from "vscode";
import type { HostCheckOutcome, PageToCheck } from "./engine-host.js";
import { createHighlights } from "./highlights.js";
import { checksWholePage, showsInProblems } from "./settings.js";
import {
  openPage,
  reset,
  showPages,
  state,
  type FakeDocument,
} from "./test-support/vscode.js";
import { createValidator, type Checked, type Validator } from "./validate.js";
import { makeFlag } from "./test-support/flags.js";

const ONE = resolve("one");
const TWO = resolve("two");

beforeEach(() => {
  reset();
  state.folders = [
    { name: "one", uri: Uri.file(ONE) },
    { name: "two", uri: Uri.file(TWO) },
  ];
});

describe("reading the settings", () => {
  it.each([undefined, false, "true", 1, {}, [true], null])(
    "counts %j as off",
    (value) => {
      state.settings = {
        "tulis.checkWholePage": value,
        "tulis.showInProblems": value,
      };
      expect(checksWholePage(Uri.file(ONE))).toBe(false);
      expect(showsInProblems()).toBe(false);
    },
  );

  it("counts true as on, for the page's own folder", () => {
    state.folderSettings = { [TWO]: { "tulis.checkWholePage": true } };
    expect(checksWholePage(Uri.file(resolve("one/a.md")))).toBe(false);
    expect(checksWholePage(Uri.file(resolve("two/a.md")))).toBe(true);
    state.settings = { "tulis.showInProblems": true };
    expect(showsInProblems()).toBe(true);
  });
});

interface PageValidator extends Pick<
  Validator,
  "validate" | "recheckChangedScope" | "dispose"
> {
  validatePage(page: FakeDocument): Checked;
  status(page: FakeDocument): string | undefined;
}

describe("checking the whole page", () => {
  let asked: {
    page: PageToCheck;
    reply: (outcome: HostCheckOutcome) => void;
  }[];
  let validator: PageValidator;
  let page: FakeDocument;

  const checked = (flags = 0): HostCheckOutcome => ({
    kind: "checked",
    lines: "all",
    flags: Array.from({ length: flags }, () => makeFlag()),
    notes: [],
  });
  const settle = () => new Promise((done) => setImmediate(done));
  const answer = async (number: number, flags = 0) => {
    asked[number]?.reply(checked(flags));
    await settle();
  };
  const sent = () =>
    asked.map(({ page: { whole, count } }) => ({ whole, count }));
  const set = (value: boolean) => {
    state.settings = { "tulis.checkWholePage": value };
    validator.recheckChangedScope();
  };

  beforeEach(() => {
    asked = [];
    validator = createValidator({
      check: (sentPage) =>
        new Promise((reply) => {
          asked.push({ page: sentPage, reply });
        }),
      learning: () => undefined,
      highlights: createHighlights(),
      log: window.createOutputChannel("Tulis", { log: true }),
      isStopped: () => false,
      showStopped: () => undefined,
      chooseBranch: () => undefined,
      wholePage: (checkedPage) => checksWholePage(checkedPage.uri),
    });
    page = openPage("login\n", resolve("one/a.md"));
    showPages(page);
  });

  afterEach(() => {
    validator.dispose();
  });

  it("checks pages with a result again, quietly and uncounted", async () => {
    void validator.validate(undefined);
    await answer(0);
    set(false);
    expect(asked).toHaveLength(1);
    set(true);
    expect(sent()[1]).toEqual({ whole: true, count: false });
    await answer(1);
    set(true);
    expect(asked).toHaveLength(2);
    set(false);
    expect(sent()[2]).toEqual({ whole: false, count: false });
  });

  it("leaves a page with no result alone", () => {
    set(true);
    expect(asked).toEqual([]);
  });

  it("uses each page's own folder", async () => {
    const other = openPage("login\n", resolve("two/a.md"));
    void validator.validatePage(page);
    void validator.validatePage(other);
    await answer(0);
    await answer(1);
    state.folderSettings = { [TWO]: { "tulis.checkWholePage": true } };
    validator.recheckChangedScope();
    expect(asked.slice(2).map(({ page: { folder } }) => folder)).toEqual([TWO]);
  });

  it("never shows the answer of a check asked for with the old setting", async () => {
    const done = validator.validate(undefined);
    set(true);
    await answer(0, 1);
    expect(validator.status(page)).toBe("Tulis: checking...");
    // Still the writer's own check, but the stats have had it already.
    expect(sent()[1]).toEqual({ whole: true, count: false });
    await answer(1, 2);
    await expect(done).resolves.toHaveLength(2);
    expect(validator.status(page)).toBe("Tulis: 2 flags (2 strong)");
    expect(asked).toHaveLength(2);
  });

  it("asks no more than it has to while a re-check is running", async () => {
    void validator.validate(undefined);
    await answer(0);
    set(true);
    set(true);
    await answer(1);
    expect(sent().map(({ whole }) => whole)).toEqual([false, true]);
    set(false);
    set(true);
    await answer(2);
    await answer(3);
    expect(sent().map(({ whole }) => whole)).toEqual([
      false,
      true,
      false,
      true,
    ]);
  });
});
