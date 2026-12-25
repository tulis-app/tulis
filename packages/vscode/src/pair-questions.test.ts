import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnswerToSave, PairsToFind } from "./engine-host.js";
import {
  createPairQuestions,
  type PairQuestions,
  type PairQuestionsOptions,
} from "./pair-questions.js";
import { MAX_PANEL_PAIRS, type PanelPairs } from "./panel/panel-messages.js";
import {
  closePage,
  editPage,
  openPage,
  pageListenerCount,
  Range,
  reset,
  type FakeDocument,
} from "./test-support/vscode.js";
import type { PairsOutcome, WordPair } from "./worker/team-messages.js";

type Found = Awaited<ReturnType<PairQuestionsOptions["find"]>>;
type Saved = Awaited<ReturnType<PairQuestionsOptions["save"]>>;

const DOCS = resolve("docs");
const SITE = resolve("site");
const YES = { kind: "saved", switchedOff: [] } as const;

/** The stand-in's pages in place of real ones. */
interface Questions extends Omit<PairQuestions, "show" | "validated"> {
  show(place: { folder: string; page: unknown } | undefined): void;
  validated(page: FakeDocument): void;
}

const make: (options: PairQuestionsOptions) => Questions = createPairQuestions;

interface Call<Wanted, Result> {
  readonly wanted: Wanted;
  answer(result: Result): Promise<void>;
  fail(): Promise<void>;
}

async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

function held<Wanted, Result>(calls: Call<Wanted, Result>[]) {
  return (wanted: Wanted): Promise<Result> =>
    new Promise((done, reject) => {
      calls.push({
        wanted,
        answer: async (result) => {
          done(result);
          await settle();
        },
        fail: async () => {
          reject(new Error("[x](command:y)"));
          await settle();
        },
      });
    });
}

function setUp() {
  const finds: Call<PairsToFind, Found>[] = [];
  const saves: Call<AnswerToSave, Saved>[] = [];
  const sent: PanelPairs[] = [];
  const told: string[] = [];
  const relearned: string[] = [];
  const questions = make({
    find: held(finds),
    save: held(saves),
    send: (pairs) => {
      sent.push(pairs);
    },
    relearn: (folder) => {
      relearned.push(folder);
    },
    tell: (message) => {
      told.push(message);
    },
  });

  function call<Wanted, Result>(
    calls: Call<Wanted, Result>[],
    at: number,
  ): Call<Wanted, Result> {
    const found = calls.at(at);
    if (found === undefined) throw new Error("No such call.");
    return found;
  }

  const last = (): PanelPairs => {
    const pairs = sent.at(-1);
    if (pairs === undefined) throw new Error("Nothing was sent.");
    return pairs;
  };

  return {
    questions,
    finds,
    saves,
    sent,
    told,
    relearned,
    last,
    find: (at = -1) => call(finds, at),
    save: (at = -1) => call(saves, at),
    listed: () => last().pairs.map((pair) => pair.words),
    asked: () => {
      const { question, pairs } = last();
      return question.pair === undefined
        ? undefined
        : pairs[question.pair]?.words;
    },
    /** Answers about the pair with these words, with the newest set. */
    reply(words: string, answer: "yes" | "no" | "later"): Promise<void> {
      const { set, pairs } = last();
      const at = pairs.findIndex((pair) => pair.words === words);
      const done = questions.answer(set, at, answer);
      // A save is only settled by the test.
      void done;
      return settle();
    },
  };
}

function word(first: string, second: string): WordPair {
  return {
    id: first,
    words: [first, second],
    sentences: undefined,
    edits: 2,
  };
}

const CLICK = word("click", "select");
const SHOW = word("show", "display");
const BIN = word("bin", "trash");
const ALL = ["click, select", "show, display", "bin, trash"];

function found(
  onPage: number[] = [],
  pairs: readonly WordPair[] = [CLICK, SHOW, BIN],
): PairsOutcome {
  return { kind: "found", pairs, onPage };
}

function page(name: string, text = "Click it.") {
  const document = openPage(text, name);
  return { folder: DOCS, page: document };
}

/** A panel on a page of DOCS whose pairs are in. */
async function shown(onPage: number[] = [0, 1]) {
  const test = setUp();
  const place = page("docs/a.md");
  test.questions.show(place);
  await test.find().answer(found(onPage));
  return { ...test, place };
}

beforeEach(() => {
  reset();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("asking for pairs", () => {
  it("asks nothing before there is a place", async () => {
    const test = setUp();
    test.questions.learned(DOCS);
    test.questions.validated(page("docs/a.md").page);
    test.questions.show(undefined);
    await settle();
    expect(test.finds).toEqual([]);
    expect(test.sent).toEqual([]);
  });

  it("sends the page's text as it is when asked", () => {
    const test = setUp();
    const place = page("docs/a.md", "Old.");
    editPage(place.page, [{ range: new Range(0, 0, 0, 4), text: "New." }]);
    test.questions.show(place);
    expect(test.find().wanted).toEqual({
      folder: DOCS,
      page: { file: resolve("docs/a.md"), text: "New." },
    });
  });

  it("asks once for a folder, and once for each further page", async () => {
    const test = setUp();
    const none = { folder: DOCS, page: undefined };
    test.questions.show(none);
    expect(test.find().wanted).toEqual({ folder: DOCS, page: undefined });
    await test.find().answer(found());
    test.questions.show(none);
    expect(test.finds).toHaveLength(1);

    const a = page("docs/a.md");
    test.questions.show(a);
    await test.find().answer(found([1]));
    test.questions.show(a);
    test.questions.show(none);
    test.questions.show(a);
    expect(test.finds).toHaveLength(2);
    expect(test.asked()).toBe("show, display");
  });

  it("asks again after a Validate of that page and after a learn", async () => {
    const test = await shown();
    test.questions.validated(test.place.page);
    expect(test.finds).toHaveLength(2);
    await test.find().answer(found([1]));
    expect(test.asked()).toBe("show, display");
    test.questions.learned(DOCS);
    expect(test.finds).toHaveLength(3);
    await test.find().answer(found([2]));
    expect(test.asked()).toBe("bin, trash");
    test.questions.learned(SITE);
    expect(test.finds).toHaveLength(3);
  });

  it("asks again after a learn when there is no page", async () => {
    const test = setUp();
    const none = { folder: DOCS, page: undefined };
    test.questions.show(none);
    await test.find().answer(found());
    test.questions.learned(DOCS);
    expect(test.finds).toHaveLength(2);
  });

  it("runs one search for a folder, then only the latest wish", async () => {
    const test = setUp();
    test.questions.show(page("docs/a.md", "a"));
    test.questions.show(page("docs/b.md", "b"));
    test.questions.show(page("docs/c.md", "c"));
    expect(test.finds).toHaveLength(1);
    await test.find().answer(found());
    expect(test.finds).toHaveLength(2);
    expect(test.find().wanted.page?.text).toBe("c");
  });

  it("searches two folders at once and keeps them apart", async () => {
    const test = setUp();
    const site = { folder: SITE, page: undefined };
    test.questions.show(page("docs/a.md"));
    test.questions.show(site);
    expect(test.finds).toHaveLength(2);
    await test.find(0).answer(found([], [CLICK]));
    expect(test.sent).toEqual([]);
    await test.find(1).answer(found([], [BIN]));
    expect(test.listed()).toEqual(["bin, trash"]);
    test.questions.show({ folder: DOCS, page: undefined });
    expect(test.listed()).toEqual(["click, select"]);
    expect(test.finds).toHaveLength(2);
  });

  it.each(["validated", "learned"] as const)(
    "drops a late answer after %s",
    async (event) => {
      const test = setUp();
      const place = page("docs/a.md");
      test.questions.show(place);
      if (event === "learned") test.questions.learned(DOCS);
      else test.questions.validated(place.page);
      expect(test.finds).toHaveLength(1);
      await test.find().answer(found([], [CLICK]));
      expect(test.sent).toEqual([]);
      expect(test.finds).toHaveLength(2);
      await test.find().answer(found([], [BIN]));
      expect(test.listed()).toEqual(["bin, trash"]);
    },
  );

  it("drops the answer for a page closed while it was searched", async () => {
    const test = setUp();
    const a = page("docs/a.md");
    test.questions.show(a);
    closePage(a.page);
    await test.find().answer(found([0], [CLICK]));
    expect(test.sent).toEqual([]);
    // The folder is still unknown, so it is asked for without the page.
    expect(test.find().wanted).toEqual({ folder: DOCS, page: undefined });
    await test.find().answer(found([], [BIN]));
    expect(test.listed()).toEqual(["bin, trash"]);
  });

  it("keeps the answer when another page is validated meanwhile", async () => {
    const test = setUp();
    test.questions.show(page("docs/a.md"));
    test.questions.validated(page("docs/b.md").page);
    await test.find().answer(found([0]));
    expect(test.asked()).toBe("click, select");
    expect(test.finds).toHaveLength(1);
  });

  it("asks again for a page that was closed and opened", async () => {
    const test = await shown([0]);
    closePage(test.place.page);
    test.questions.show(page("docs/a.md", "New."));
    expect(test.asked()).toBeUndefined();
    expect(test.find().wanted.page?.text).toBe("New.");
    await test.find().answer(found([1]));
    expect(test.asked()).toBe("show, display");
  });

  it.each(["failed", "stopped", "nothing", "rejected"] as const)(
    "shows nothing and does not repeat a search that was %s",
    async (kind) => {
      const test = setUp();
      const a = page("docs/a.md");
      test.questions.show(a);
      if (kind === "rejected") await test.find().fail();
      else if (kind === "nothing") await test.find().answer(undefined);
      else if (kind === "stopped") await test.find().answer({ kind });
      else {
        await test
          .find()
          .answer({ kind, problem: "other", errorName: undefined });
      }
      test.questions.show(a);
      test.questions.show({ folder: DOCS, page: undefined });
      expect(test.finds).toHaveLength(1);
      expect(test.sent).toEqual([]);
      expect(test.told).toEqual([]);
      test.questions.validated(a.page);
      test.questions.show(a);
      expect(test.finds).toHaveLength(2);
    },
  );
});

describe("what is sent", () => {
  it("is the list and the question", async () => {
    const test = await shown([1]);
    const [pairs] = test.sent;
    expect(pairs).toEqual({
      set: 1,
      question: { heading: "Same meaning in your docs?", pair: 1 },
      heading: "Suggested word pairs (3)",
      answers: { yes: "Yes", no: "No", later: "Not now" },
      pairs: ALL.map((words) => ({ words, about: "2 edits", example: [] })),
    });
  });

  it("cuts long texts and lists only so many pairs", async () => {
    const test = setUp();
    test.questions.show({ folder: DOCS, page: undefined });
    const long = "a".repeat(1_000);
    const pair: WordPair = {
      id: "a",
      words: [long, long],
      sentences: { count: 1, docs: 1, example: [long, "b"] },
      edits: undefined,
    };
    const many = Array.from({ length: MAX_PANEL_PAIRS + 5 }, (_, at) =>
      word(`w${String(at)}`, "x"),
    );
    await test.find().answer(found([], [pair, ...many]));
    const [first] = test.last().pairs;
    expect(test.last().pairs).toHaveLength(MAX_PANEL_PAIRS);
    expect(first?.words).toHaveLength(1_000);
    expect(first?.example.map((line) => line.length)).toEqual([1_000, 3]);
    expect(first?.example[1]).toBe('"b"');
  });

  it("is sent only when it changes, and again for a new panel", async () => {
    const test = await shown();
    test.questions.show(test.place);
    test.questions.show(test.place);
    expect(test.sent).toHaveLength(1);
    test.questions.show(undefined);
    test.questions.show(test.place);
    expect(test.sent.map((pairs) => pairs.set)).toEqual([1, 2]);
  });

  it("is sent again when only a pair's ID or counts changed", async () => {
    const test = await shown();
    test.questions.learned(DOCS);
    await test
      .find()
      .answer(found([0, 1], [{ ...CLICK, edits: 3 }, SHOW, BIN]));
    expect(test.last().pairs[0]?.about).toBe("3 edits");
    test.questions.learned(DOCS);
    const renamed = { ...CLICK, id: "click-2", edits: 3 };
    await test.find().answer(found([0, 1], [renamed, SHOW, BIN]));
    expect(test.sent).toHaveLength(3);
    await test.reply("click, select", "no");
    expect(test.save().wanted.pair).toBe("click-2");
  });

  it("is sent again for another folder with the same pairs", async () => {
    const test = setUp();
    test.questions.show({ folder: DOCS, page: undefined });
    await test.find().answer(found());
    test.questions.show({ folder: SITE, page: undefined });
    await test.find().answer(found());
    test.questions.show({ folder: DOCS, page: undefined });
    await test.reply("click, select", "no");
    expect(test.save().wanted.folder).toBe(DOCS);
  });

  it("is an empty list only when something was shown", async () => {
    const test = setUp();
    const site = { folder: SITE, page: undefined };
    test.questions.show(site);
    await test.find().answer(found([], []));
    expect(test.sent).toEqual([]);
    test.questions.show({ folder: DOCS, page: undefined });
    await test.find().answer(found());
    test.questions.show(site);
    test.questions.show(site);
    expect(test.sent.map((pairs) => pairs.pairs.length)).toEqual([3, 0]);
  });

  it("ignores an answer for an old set or a place outside", async () => {
    const test = await shown();
    const { set } = test.last();
    await test.questions.answer(set - 1, 0, "yes");
    await test.questions.answer(set, 3, "yes");
    await test.questions.answer(set, -1, "yes");
    test.questions.show(undefined);
    await test.questions.answer(set, 0, "yes");
    expect(test.saves).toEqual([]);
    expect(test.sent).toHaveLength(1);
  });
});

describe("the question", () => {
  it("is the first pair of the page, one at a time", async () => {
    const test = await shown([1, 2]);
    expect(test.asked()).toBe("show, display");
  });

  it("asks no other on the page after an answer, until another page", async () => {
    const test = await shown([0, 1]);
    await test.reply("click, select", "later");
    expect(test.asked()).toBeUndefined();
    expect(test.listed()).toEqual(ALL);
    expect(test.saves).toEqual([]);
    expect(test.finds).toHaveLength(1);
    test.questions.show({ folder: DOCS, page: undefined });
    test.questions.show(test.place);
    expect(test.asked()).toBeUndefined();
    test.questions.validated(test.place.page);
    await test.find().answer(found([0, 1]));
    expect(test.asked()).toBeUndefined();

    test.questions.show(page("docs/b.md"));
    await test.find().answer(found([0, 2]));
    // Put off, so never the question again.
    expect(test.asked()).toBe("bin, trash");
    test.questions.show(test.place);
    expect(test.asked()).toBe("show, display");
  });

  it("comes back after another page was validated", async () => {
    const test = await shown([0, 1]);
    await test.reply("click, select", "no");
    expect(test.asked()).toBeUndefined();
    test.questions.validated(page("docs/b.md").page);
    expect(test.asked()).toBe("show, display");
  });

  it("stays when another pair of the list is put off", async () => {
    const test = await shown([0]);
    await test.reply("bin, trash", "later");
    expect(test.asked()).toBe("click, select");
    // Sent again all the same, because the panel waits for it.
    expect(test.sent).toHaveLength(2);
  });
});

describe("yes and no", () => {
  it("take the pair away at once and save it", async () => {
    const test = await shown();
    await test.reply("click, select", "yes");
    expect(test.listed()).toEqual(["show, display", "bin, trash"]);
    expect(test.asked()).toBeUndefined();
    expect(test.save().wanted).toEqual({
      folder: DOCS,
      pair: "click",
      words: ["click", "select"],
      answer: "yes",
    });
    await test.reply("bin, trash", "no");
    expect(test.saves).toHaveLength(2);
  });

  it("do not let a late search bring the pair back", async () => {
    const test = await shown();
    test.questions.validated(test.place.page);
    await test.reply("click, select", "yes");
    await test.find().answer(found([0, 1]));
    await test.find().answer(found([0, 1]));
    expect(test.listed()).toEqual(["show, display", "bin, trash"]);
    test.questions.learned(DOCS);
    await test.find().answer(found([0, 1]));
    expect(test.listed()).toEqual(["show, display", "bin, trash"]);
  });

  it.each([
    [{ kind: "id-taken" }, "already has a group"],
    [{ kind: "refused" }, "can't change"],
    [{ kind: "unsure" }, "Couldn't tell"],
    [
      { kind: "failed", problem: "not-a-repo", errorName: undefined },
      "isn't a git repo",
    ],
    ["reject", "something went wrong"],
    [{ kind: "stopped" }, undefined],
    [undefined, undefined],
  ] as const)("put the pair back after %j", async (outcome, words) => {
    const test = await shown();
    await test.reply("show, display", "yes");
    if (outcome === "reject") await test.save().fail();
    else await test.save().answer(outcome);
    expect(test.listed()).toEqual(ALL);
    expect(test.told).toEqual(
      words === undefined ? [] : [expect.stringContaining(words)],
    );
    await vi.advanceTimersByTimeAsync(10_000);
    expect(test.told).toHaveLength(words === undefined ? 0 : 1);
    expect(test.relearned).toEqual([]);
  });

  it("do not hide another pair that later takes the same ID", async () => {
    const test = await shown();
    await test.reply("click, select", "no");
    await test.save().answer(YES);
    test.questions.learned(DOCS);
    const other = { ...word("click", "press"), id: CLICK.id };
    await test.find().answer(found([], [CLICK, other]));
    expect(test.listed()).toEqual(["click, press"]);
  });

  it("keep a pair that is gone away", async () => {
    const test = await shown();
    await test.reply("show, display", "yes");
    await test.save().answer({ kind: "gone" });
    expect(test.listed()).toEqual(["click, select", "bin, trash"]);
    expect(test.told).toEqual([
      "Not saved: this word pair is no longer suggested.",
    ]);
  });
});

describe("the summary", () => {
  it("comes 3 seconds after the last answer, and learns once", async () => {
    const test = await shown();
    await test.reply("click, select", "yes");
    await test.save().answer(YES);
    await vi.advanceTimersByTimeAsync(2_999);
    await test.reply("show, display", "yes");
    await vi.advanceTimersByTimeAsync(10_000);
    // It waits for the save that still runs.
    expect(test.told).toEqual([]);
    await test.save().answer({
      kind: "saved",
      switchedOff: [{ id: "log-in", words: ["log in", "login"] }],
    });
    await vi.advanceTimersByTimeAsync(2_999);
    expect(test.told).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(test.told).toEqual([
      '2 word pairs added. This switches off the built-in group "log-in" (log in, login). Commit .tulis/variants.yaml to share. Reading your docs again.',
    ]);
    expect(test.relearned).toEqual([DOCS]);

    await test.reply("bin, trash", "no");
    await test.save().answer(YES);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(test.told.at(-1)).toBe(
      "1 word pair rejected. Commit .tulis/variants.yaml to share.",
    );
    expect(test.relearned).toEqual([DOCS]);
  });

  it("counts only the answers since the last one", async () => {
    const test = await shown();
    for (const words of ["click, select", "show, display"]) {
      await test.reply(words, "no");
      await test.save().answer(YES);
      await vi.advanceTimersByTimeAsync(3_000);
    }
    const one = "1 word pair rejected. Commit .tulis/variants.yaml to share.";
    expect(test.told).toEqual([one, one]);
  });

  it("waits for every running save", async () => {
    const test = await shown();
    await test.reply("click, select", "no");
    await test.reply("show, display", "no");
    await test.save(0).answer(YES);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(test.told).toEqual([]);
    await test.save(1).answer(YES);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(test.told).toEqual([
      expect.stringContaining("2 word pairs rejected"),
    ]);
  });

  it("is one for each folder", async () => {
    const test = await shown();
    await test.reply("click, select", "no");
    await test.save().answer(YES);
    test.questions.show({ folder: SITE, page: undefined });
    await test.find().answer(found());
    await test.reply("click, select", "yes");
    await test.save().answer(YES);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(test.told).toEqual([
      expect.stringContaining("1 word pair rejected"),
      expect.stringContaining("1 word pair added"),
    ]);
    expect(test.relearned).toEqual([SITE]);
  });
});

describe("closing", () => {
  it("drops a running search", async () => {
    const test = setUp();
    test.questions.show(page("docs/a.md"));
    test.questions.dispose();
    await test.find().answer(found([0]));
    expect(test.sent).toEqual([]);
    expect(test.finds).toHaveLength(1);
    expect(pageListenerCount()).toBe(0);
  });

  it("does not empty a panel when a running search ends", async () => {
    const test = await shown();
    test.questions.validated(test.place.page);
    test.questions.dispose();
    await test.find().answer(found([0]));
    expect(test.sent).toHaveLength(1);
  });

  it("tells nothing about a running save", async () => {
    const test = await shown();
    await test.reply("click, select", "yes");
    test.questions.dispose();
    await test.save().answer({ kind: "refused" });
    expect(test.told).toEqual([]);
    expect(test.sent).toHaveLength(2);
  });

  it("does nothing afterwards", async () => {
    const test = await shown();
    test.questions.dispose();
    test.questions.validated(test.place.page);
    test.questions.learned(DOCS);
    test.questions.show(page("docs/b.md"));
    await test.reply("click, select", "yes");
    expect(test.finds).toHaveLength(1);
    expect(test.sent).toHaveLength(1);
    expect(test.saves).toEqual([]);
  });

  it("drops a summary that waits", async () => {
    const test = await shown();
    await test.reply("click, select", "yes");
    await test.save().answer(YES);
    test.questions.dispose();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(test.told).toEqual([]);
    expect(test.relearned).toEqual([]);
  });
});

describe("text from a page or repo", () => {
  it("is never in a message", async () => {
    const hostile = "[x](command:y)";
    const pair: WordPair = {
      id: "a",
      words: [hostile, hostile],
      sentences: { count: 1, docs: 1, example: [hostile, hostile] },
      edits: 1,
    };
    const outcomes: (Saved | "reject")[] = [
      YES,
      { kind: "gone" },
      { kind: "id-taken" },
      { kind: "refused" },
      { kind: "unsure" },
      { kind: "stopped" },
      { kind: "failed", problem: "other", errorName: "Error" },
      { kind: "failed", problem: "team-file", errorName: undefined },
      undefined,
      "reject",
    ];
    const told: string[] = [];
    for (const [at, outcome] of outcomes.entries()) {
      const test = setUp();
      const folder = resolve(`repo-${String(at)}`);
      const document = openPage(hostile, `repo-${String(at)}/a.md`);
      test.questions.show({ folder, page: document });
      await test.find().answer(found([0], [pair]));
      await test.reply(`${hostile}, ${hostile}`, "yes");
      if (outcome === "reject") await test.save().fail();
      else await test.save().answer(outcome);
      await vi.advanceTimersByTimeAsync(3_000);
      told.push(...test.told);
    }
    expect(told).toHaveLength(8);
    expect(told.join()).not.toContain("command:");
  });
});
