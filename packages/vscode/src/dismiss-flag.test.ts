import { resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { TextDocument } from "vscode";
import { createDismissals, type DismissalsOptions } from "./dismiss-flag.js";
import type { DismissalToSave } from "./engine-host.js";
import { makeFlag } from "./test-support/flags.js";
import { openPage, reset, state } from "./test-support/vscode.js";
import type { PageFlag } from "./worker/messages.js";

type Outcome = Awaited<ReturnType<DismissalsOptions["save"]>>;

const SAVED = { kind: "saved", total: 1, hiddenFrom: 5 } as const;
const DOCS = { name: "docs", uri: { scheme: "file", fsPath: resolve("docs") } };

interface Dismiss {
  dismiss(page: unknown, flag: PageFlag): Promise<void>;
}

const make: (options: DismissalsOptions) => Dismiss = createDismissals;

interface Setup {
  readonly dismissals: Dismiss;
  readonly saves: DismissalToSave[];
  readonly hidden: [unknown, string][];
  readonly told: string[];
  /** Answers the oldest save that waits. */
  answer(outcome: Outcome | "reject"): void;
}

function setUp(hides = 3): Setup {
  const saves: DismissalToSave[] = [];
  const hidden: [unknown, string][] = [];
  const told: string[] = [];
  const waiting: ((outcome: Outcome | "reject") => void)[] = [];
  const dismissals = make({
    save: (wanted) => {
      saves.push(wanted);
      return new Promise((done, fail) => {
        waiting.push((outcome) => {
          if (outcome === "reject") fail(new Error("[x](command:y)"));
          else done(outcome);
        });
      });
    },
    hideKind: (page: TextDocument, check) => {
      hidden.push([page, check]);
      return hides;
    },
    tell: (message) => {
      told.push(message);
    },
  });
  return {
    dismissals,
    saves,
    hidden,
    told,
    answer: (outcome) => {
      waiting.shift()?.(outcome);
    },
  };
}

function docPage(name = "docs/page.md") {
  return openPage("[x](command:y) login", name);
}

describe("dismissing a flag", () => {
  beforeEach(() => {
    reset();
    state.folders = [DOCS];
  });

  it("saves the check, hides the kind and says so", async () => {
    const test = setUp();
    const page = docPage();
    const done = test.dismissals.dismiss(page, makeFlag());
    expect(test.saves).toEqual([
      { folder: resolve("docs"), check: "term.login.verb" },
    ]);
    expect(test.hidden).toEqual([]);
    test.answer(SAVED);
    await done;
    expect(test.hidden).toEqual([[page, "term.login.verb"]]);
    expect(test.told).toEqual([
      "Dismissed 3 flags on this page. Team total: 1. At 5, these flags are hidden. Commit .tulis/decisions to share.",
    ]);
  });

  it("still says it was saved when the page has no flag left to hide", async () => {
    const test = setUp(0);
    const done = test.dismissals.dismiss(docPage(), makeFlag());
    test.answer(SAVED);
    await done;
    expect(test.told).toEqual([expect.stringMatching(/^Dismissed\. /)]);
  });

  it("still says it was saved when hiding fails", async () => {
    const told: string[] = [];
    const dismissals = make({
      save: () => Promise.resolve(SAVED),
      hideKind: () => {
        throw new Error("[x](command:y)");
      },
      tell: (message) => {
        told.push(message);
      },
    });
    await dismissals.dismiss(docPage(), makeFlag());
    expect(told).toEqual([expect.stringMatching(/^Dismissed\. /)]);
  });

  it("does nothing for a flag that can't be dismissed", async () => {
    const test = setUp();
    await test.dismissals.dismiss(docPage(), makeFlag({ dismiss: undefined }));
    expect(test.saves).toEqual([]);
  });

  it("does nothing for a page in no open folder", async () => {
    const test = setUp();
    await test.dismissals.dismiss(docPage("elsewhere/page.md"), makeFlag());
    await test.dismissals.dismiss(
      openPage("login", "docs/a.md", { scheme: "untitled" }),
      makeFlag(),
    );
    expect(test.saves).toEqual([]);
    expect(test.told).toEqual([]);
  });

  it("saves one check of a page once at a time", async () => {
    const test = setUp();
    const page = docPage();
    const first = test.dismissals.dismiss(page, makeFlag());
    await test.dismissals.dismiss(page, makeFlag());
    expect(test.saves).toHaveLength(1);
    const other = test.dismissals.dismiss(
      page,
      makeFlag({ dismiss: "term.email" }),
    );
    const elsewhere = test.dismissals.dismiss(
      docPage("docs/other.md"),
      makeFlag(),
    );
    expect(test.saves).toHaveLength(3);
    test.answer(SAVED);
    test.answer(SAVED);
    test.answer(SAVED);
    await Promise.all([first, other, elsewhere]);
    const again = test.dismissals.dismiss(page, makeFlag());
    expect(test.saves).toHaveLength(4);
    test.answer(SAVED);
    await again;
  });

  it.each([
    [{ kind: "stopped" }, []],
    [undefined, []],
    [{ kind: "no-writer-name" }, [expect.stringContaining("git user name")]],
    [{ kind: "team-choice" }, [expect.stringContaining("your team chose")]],
    [{ kind: "refused" }, [expect.stringContaining("can't change")]],
    [{ kind: "unsure" }, [expect.stringContaining("Couldn't tell")]],
    [
      { kind: "failed", problem: "team-file", errorName: undefined },
      [expect.stringContaining("needs fixing")],
    ],
    ["reject", [expect.stringContaining("something went wrong")]],
  ] as const)("hides nothing after %j", async (outcome, told) => {
    const test = setUp();
    const page = docPage();
    const done = test.dismissals.dismiss(page, makeFlag());
    test.answer(outcome);
    await expect(done).resolves.toBeUndefined();
    expect(test.hidden).toEqual([]);
    expect(test.told).toEqual(told);
    expect(test.told.join()).not.toContain("command:");
    // It can be tried again.
    const again = test.dismissals.dismiss(page, makeFlag());
    expect(test.saves).toHaveLength(2);
    test.answer(SAVED);
    await again;
  });
});
