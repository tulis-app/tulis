import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createLearnedNotice,
  MAX_REMEMBERED,
  NOTICE_KEY,
} from "./learned-notice.js";
import { createMemento, reset } from "./test-support/vscode.js";

let told: string[];

beforeEach(() => {
  reset();
  told = [];
});

const FOUND = { conventions: 23, docs: 1_200 };
const SAID = "Tulis learned 23 conventions from 1,200 docs.";

function notice(memory = createMemento()) {
  return createLearnedNotice(memory, (message) => told.push(message));
}

describe("the notice of what was learned", () => {
  it("is given once for a folder, also in a later window", () => {
    const memory = createMemento();
    const first = notice(memory);
    first("file:///a", FOUND);
    first("file:///a", FOUND);
    first("file:///b", FOUND);
    notice(memory)("file:///a", FOUND);
    expect(told).toEqual([SAID, SAID]);
    expect(memory.saved.get(NOTICE_KEY)).toEqual(["file:///a", "file:///b"]);
  });

  it("remembers every folder of a window, also one that was not saved", async () => {
    const memory = createMemento();
    const update = vi
      .spyOn(memory, "update")
      .mockRejectedValueOnce(new Error("full"));
    const give = notice(memory);
    give("file:///a", FOUND);
    give("file:///b", FOUND);
    await new Promise((done) => setImmediate(done));
    expect(update).toHaveBeenCalledTimes(2);
    expect(told).toEqual([SAID, SAID]);
    expect(memory.saved.get(NOTICE_KEY)).toEqual(["file:///a", "file:///b"]);
  });

  it("is not given, nor remembered, with no conventions", () => {
    const memory = createMemento();
    const give = notice(memory);
    give("file:///a", { conventions: 0, docs: 3 });
    expect(told).toEqual([]);
    expect(memory.saved.size).toBe(0);
    give("file:///a", FOUND);
    expect(told).toEqual([SAID]);
  });

  it.each<[string, unknown]>([
    ["nothing", undefined],
    ["null", null],
    ["text", "file:///a"],
    ["an object", { length: 1, 0: "file:///a" }],
    ["a list of other things", [1, null, {}, ["file:///a"]]],
  ])("is given when what is saved is %s", (_name, saved) => {
    const memory = createMemento(new Map([[NOTICE_KEY, saved]]));
    notice(memory)("file:///a", FOUND);
    expect(told).toEqual([SAID]);
    expect(memory.saved.get(NOTICE_KEY)).toEqual(["file:///a"]);
  });

  it("keeps only the newest folders", () => {
    const old = Array.from({ length: 5_000 }, (_, i) => `file:///${String(i)}`);
    const memory = createMemento(new Map([[NOTICE_KEY, old]]));
    notice(memory)("file:///new", FOUND);
    const kept = memory.saved.get(NOTICE_KEY);
    expect(kept).toHaveLength(MAX_REMEMBERED);
    expect(kept).toEqual([...old.slice(1 - MAX_REMEMBERED), "file:///new"]);
  });

  it.each([
    ["rejects", () => Promise.reject(new Error("full"))],
    [
      "throws",
      (): Promise<void> => {
        throw new Error("full");
      },
    ],
  ])("is given once in a window when saving %s", async (_name, update) => {
    const memory = createMemento();
    vi.spyOn(memory, "update").mockImplementation(update);
    const give = notice(memory);
    give("file:///a", FOUND);
    give("file:///a", FOUND);
    await new Promise((done) => setImmediate(done));
    expect(told).toEqual([SAID]);
  });

  it("is given when reading what is saved fails", () => {
    const memory = createMemento();
    vi.spyOn(memory, "get").mockImplementation(() => {
      throw new Error("broken");
    });
    notice(memory)("file:///a", FOUND);
    expect(told).toEqual([SAID]);
  });
});

describe("too few docs", () => {
  it("leaves the learned notice unsaid, and unmarked", () => {
    const told: string[] = [];
    const notice = createLearnedNotice(createMemento(), (message) =>
      told.push(message),
    );
    notice("a", {
      conventions: 2,
      docs: 3,
      tooFewDocs: { found: 3, needed: 5 },
    });
    expect(told).toEqual([]);
    notice("a", { conventions: 2, docs: 6, tooFewDocs: undefined });
    expect(told).toEqual(["Tulis learned 2 conventions from 6 docs."]);
  });
});
