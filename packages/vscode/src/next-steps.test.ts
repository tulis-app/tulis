// The notices with a button that follow a check, and a check that never gets
// an answer.
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { window } from "vscode";
import type { HostCheckOutcome } from "./engine-host.js";
import { createHighlights } from "./highlights.js";
import {
  channels,
  closePage,
  informationMessages,
  openPage,
  reset,
  showPages,
  shownDocuments,
  state,
  files,
  Uri,
  type FakeDocument,
} from "./test-support/vscode.js";
import { createValidator, type Checked, type Validator } from "./validate.js";
import type { CheckOutcome } from "./worker/messages.js";

const PAGE = resolve("docs/guide.md");
const CONFIG = resolve("docs/.tulis/config.yaml");

let outcome: CheckOutcome | undefined;
let answers: ((outcome: HostCheckOutcome) => void)[];
let learning: Promise<void> | undefined;
let chosen: [string, unknown][];
let held: boolean;
/** The validator, as this file uses it: with the stand-in's pages. */
interface PageValidator extends Pick<Validator, "validate" | "dispose"> {
  recheckAfterFix(page: FakeDocument): Checked;
  notes(page: FakeDocument): readonly string[];
  status(page: FakeDocument): string | undefined;
}

let validator: PageValidator;
let page: ReturnType<typeof openPage>;

beforeEach(() => {
  reset();
  outcome = undefined;
  answers = [];
  learning = undefined;
  held = false;
  chosen = [];
  state.folders = [{ name: "docs", uri: Uri.file(resolve("docs")) }];
  validator = createValidator({
    check: () =>
      outcome === undefined
        ? new Promise((reply) => answers.push(reply))
        : Promise.resolve(outcome),
    learning: () => learning,
    held: () => held,
    highlights: createHighlights(),
    log: window.createOutputChannel("Tulis", { log: true }),
    isStopped: () => false,
    showStopped: () => undefined,
    chooseBranch: (folder, asked) => chosen.push([folder, asked]),
  });
  page = openPage("# Title\n", PAGE);
  showPages(page);
});

afterEach(() => {
  validator.dispose();
  vi.useRealTimers();
});

const failed = {
  kind: "failed",
  errorName: undefined,
} as const;

/** Validates with this answer, and lets the button's work run. */
async function answered(next: CheckOutcome): Promise<void> {
  outcome = next;
  await validator.validate(undefined);
  await new Promise((done) => setImmediate(done));
}

const only = (message: string, ...buttons: string[]) => [{ message, buttons }];

describe("no main branch", () => {
  const long = "a".repeat(41);
  const bidi = `a${String.fromCodePoint(0x202e)}`;
  const separator = `a${String.fromCodePoint(0x2028)}`;
  const without = "Not checked: can't find the main branch.";

  it("names a short branch", async () => {
    await answered({ ...failed, problem: "no-prod-branch", branch: "trunk" });
    expect(informationMessages).toEqual(
      only(
        "Not checked: can't find the main branch (tried origin/trunk and trunk).",
        "Choose Branch",
      ),
    );
    expect(chosen).toEqual([]);
  });

  it("names a branch of 40 characters", async () => {
    const branch = "a".repeat(40);
    await answered({ ...failed, problem: "no-prod-branch", branch });
    expect(informationMessages[0]?.message).toContain(`origin/${branch}`);
  });

  it.each([undefined, long, bidi, separator])(
    "leaves out the branch %j",
    async (branch) => {
      await answered({
        ...failed,
        problem: "no-prod-branch",
        ...(branch === undefined ? {} : { branch }),
      });
      expect(informationMessages).toEqual(only(without, "Choose Branch"));
    },
  );

  it("starts the choice for this page when pressed", async () => {
    state.answer = "Choose Branch";
    await answered({ ...failed, problem: "no-prod-branch" });
    expect(chosen).toEqual([[resolve("docs"), page]]);
  });
});

describe("a team file with a mistake", () => {
  const file = ".tulis/config.yaml";
  const mistake = { ...failed, problem: "team-file", file } as const;

  it.each([
    [
      { line: 4 },
      "Not checked: .tulis/config.yaml has a mistake on line 4.",
      3,
    ],
    [{}, "Not checked: .tulis/config.yaml has a mistake.", 0],
  ])("opens the file at %j", async (place, message, line) => {
    files.set(CONFIG, "a\nb\nc\nd\n");
    state.answer = "Open File";
    await answered({ ...mistake, path: CONFIG, ...place });
    expect(informationMessages).toEqual(only(message, "Open File"));
    expect(shownDocuments.map(({ document }) => document.uri.fsPath)).toEqual([
      CONFIG,
    ]);
    expect(shownDocuments[0]?.options?.selection?.start.line ?? 0).toBe(line);
  });

  it("opens nothing until pressed", async () => {
    await answered({ ...mistake, path: CONFIG });
    expect(shownDocuments).toEqual([]);
  });

  it("says the old sentence when no file is named", async () => {
    await answered({ ...failed, problem: "team-file" });
    expect(informationMessages).toEqual(
      only(
        'Not checked: a file in .tulis needs fixing. Run "tulis index" in a terminal to see what\'s wrong.',
      ),
    );
  });
});

describe("a page outside the docs set", () => {
  const notChecked = (settings: string | undefined): CheckOutcome => ({
    kind: "not-checked",
    reason: { kind: "not-in-docs-set", settings },
  });

  it("offers the settings file", async () => {
    files.set(CONFIG, "version: 1\n");
    state.answer = "Open Settings File";
    await answered(notChecked(CONFIG));
    expect(informationMessages).toEqual(
      only("Not checked: outside your docs set.", "Open Settings File"),
    );
    expect(shownDocuments[0]?.document.uri.fsPath).toBe(CONFIG);
  });

  it("has no button when there is no settings file", async () => {
    await answered(notChecked(undefined));
    expect(informationMessages).toEqual(
      only("Not checked: outside your docs set."),
    );
  });
});

describe("the notes of a page", () => {
  const checked = (notes: string[]): CheckOutcome => ({
    kind: "checked",
    lines: "all",
    flags: [],
    notes,
  });

  it("are those of the last check, and go with its result", async () => {
    expect(validator.notes(page)).toEqual([]);
    await answered(checked(["one"]));
    expect(validator.notes(page)).toEqual(["one"]);
    outcome = checked(["two"]);
    await validator.recheckAfterFix(page);
    expect(validator.notes(page)).toEqual(["two"]);
    await answered({ ...failed, problem: "no-git" });
    expect(validator.notes(page)).toEqual([]);
  });

  it("go when the page is closed", async () => {
    await answered(checked(["one"]));
    closePage(page);
    expect(validator.notes(page)).toEqual([]);
  });
});

describe("a check that gets no answer", () => {
  const LIMIT = 120_000;
  const message = "Not checked: this took too long. Try again.";
  const logged = "warn: docs: a check of a page took too long.";
  const log = () => channels[0]?.levels ?? [];

  beforeEach(() => {
    vi.useFakeTimers();
  });

  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  it("is given up after 2 minutes, and a late answer is ignored", async () => {
    const done = validator.validate(undefined);
    await pass(LIMIT - 1);
    expect(informationMessages).toEqual([]);
    await pass(1);
    await expect(done).resolves.toBeUndefined();
    expect(informationMessages).toEqual(only(message));
    expect(log()).toEqual([logged]);
    answers[0]?.({ kind: "checked", lines: "all", flags: [], notes: ["late"] });
    await pass(0);
    expect(validator.notes(page)).toEqual([]);
    expect(validator.status(page)).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not count the time the folder is being learned", async () => {
    learning = new Promise(() => undefined);
    void validator.validate(undefined);
    await pass(LIMIT * 3);
    expect(informationMessages).toEqual([]);
    learning = undefined;
    await pass(LIMIT - 1_000);
    expect(informationMessages).toEqual([]);
    await pass(1_000);
    expect(informationMessages).toEqual(only(message));
  });

  it("does not count the time all folders are held back", async () => {
    held = true;
    void validator.validate(undefined);
    await pass(LIMIT + 60_000);
    held = false;
    await pass(LIMIT - 1_000);
    expect(informationMessages).toEqual([]);
    await pass(1_000);
    expect(informationMessages).toEqual(only(message));
  });

  it("is quiet for a re-check, which keeps the old result", async () => {
    outcome = { kind: "checked", lines: "all", flags: [], notes: ["one"] };
    await validator.validate(undefined);
    outcome = undefined;
    const done = validator.recheckAfterFix(page);
    await pass(LIMIT);
    await expect(done).resolves.toBeUndefined();
    expect(informationMessages).toEqual([]);
    expect(log()).toEqual([logged]);
    expect(validator.notes(page)).toEqual(["one"]);
  });

  it("starts no clock that outlives its answer", async () => {
    const done = validator.validate(undefined);
    answers[0]?.({ kind: "checked", lines: "all", flags: [], notes: [] });
    await done;
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each<[string, (closing: FakeDocument) => void]>([
    [
      "the page is closed",
      (closing) => {
        closePage(closing);
      },
    ],
    [
      "Tulis is closed",
      () => {
        validator.dispose();
      },
    ],
  ])("stops its clock when %s", async (_name, close) => {
    void validator.validate(undefined);
    expect(vi.getTimerCount()).toBe(1);
    close(page);
    expect(vi.getTimerCount()).toBe(0);
    await pass(LIMIT);
    expect(informationMessages).toEqual([]);
  });
});
