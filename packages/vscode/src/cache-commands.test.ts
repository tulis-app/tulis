import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createCacheCommands,
  type CacheCommandsOptions,
} from "./cache-commands.js";
import {
  folderPicks,
  informationMessages,
  openPage,
  reset,
  showPages,
  state,
  Uri,
  type FakeFolder,
} from "./test-support/vscode.js";

const folder = (name: string): FakeFolder => ({
  name,
  uri: Uri.file(resolve(name)),
});
const ONE = resolve("one");
const TWO = resolve("two");

beforeEach(() => {
  reset();
  state.folders = [folder("one")];
});

const indexed = {
  kind: "indexed",
  docs: 1_200,
  conventions: 23,
  ms: 1,
  tooFewDocs: undefined,
  shallow: false,
} as const;
const failed = {
  kind: "failed",
  problem: "other",
  errorName: "CacheError",
} as const;

function commands() {
  const order: string[] = [];
  const logged: string[] = [];
  const options = {
    clear: vi.fn<CacheCommandsOptions["clear"]>(() => {
      order.push("clear");
      return Promise.resolve({ kind: "cleared", had: true });
    }),
    relearn: vi.fn<CacheCommandsOptions["relearn"]>(() => {
      order.push("relearn");
      return Promise.resolve(indexed);
    }),
    recheck: vi.fn<CacheCommandsOptions["recheck"]>(() => {
      order.push("recheck");
    }),
    forgetPairs: vi.fn<CacheCommandsOptions["forgetPairs"]>(),
    chooseBranch: vi.fn<CacheCommandsOptions["chooseBranch"]>(),
    log: { warn: (line: string) => logged.push(line), show: vi.fn() },
  };
  return { ...options, order, logged, run: createCacheCommands(options) };
}

const said = () => informationMessages;
const only = (message: string, ...buttons: string[]) => [{ message, buttons }];
const settle = () => new Promise((done) => setImmediate(done));

describe("which folder is meant", () => {
  it("is the active page's", async () => {
    state.folders = [folder("one"), folder("two")];
    showPages(openPage("", resolve("two/a.md")));
    const made = commands();
    await made.run.clear();
    expect(made.clear).toHaveBeenCalledWith(TWO);
    expect(folderPicks).toBe(0);
  });

  it("is the only open one", async () => {
    const made = commands();
    await made.run.clear();
    expect(made.clear).toHaveBeenCalledWith(ONE);
    expect(folderPicks).toBe(0);
  });

  it("is picked among several, and closing the pick does nothing", async () => {
    state.folders = [folder("one"), folder("two")];
    const made = commands();
    await made.run.clear();
    await made.run.rebuild();
    expect(folderPicks).toBe(2);
    expect(made.order).toEqual([]);
    expect(said()).toEqual([]);
    state.pickedFolder = folder("two");
    await made.run.clear();
    expect(made.clear).toHaveBeenCalledWith(TWO);
  });

  it("is never one that is not on disk", async () => {
    const away = (name: string): FakeFolder => ({
      name,
      uri: { scheme: "vscode-vfs", fsPath: resolve(name) },
    });
    state.folders = [away("far"), folder("one")];
    const made = commands();
    await made.run.clear();
    expect(made.clear).toHaveBeenCalledWith(ONE);
    expect(folderPicks).toBe(0);
    state.folders = [away("far"), folder("one"), folder("two")];
    state.pickedFolder = away("far");
    await made.run.clear();
    expect(folderPicks).toBe(1);
    expect(made.clear).toHaveBeenCalledTimes(1);
  });

  it("is none when no folder is open", async () => {
    state.folders = undefined;
    const made = commands();
    await expect(made.run.rebuild()).resolves.toBe(false);
    expect(said()).toEqual(only("Open a folder first."));
    expect(made.order).toEqual([]);
  });
});

describe("Clear Cache", () => {
  it.each([
    [true, "Cache cleared. Tulis learns your docs again on the next Validate."],
    [false, "No cache to clear."],
  ])("says what it did: %s", async (had, message) => {
    const made = commands();
    made.clear.mockResolvedValue({ kind: "cleared", had });
    await expect(made.run.clear()).resolves.toBe(true);
    expect(said()).toEqual(only(message));
    expect(made.forgetPairs).toHaveBeenCalledWith(ONE);
    expect(made.relearn).not.toHaveBeenCalled();
    expect(made.recheck).not.toHaveBeenCalled();
  });

  it("logs the folder under its name in VS Code", async () => {
    state.folders = [{ ...folder("one"), name: "Our docs" }];
    const made = commands();
    made.clear.mockResolvedValue(failed);
    await made.run.clear();
    expect(made.logged).toEqual([
      "Our docs: couldn't clear the cache (CacheError).",
    ]);
  });

  it("offers the log when it fails, and logs no more than the class", async () => {
    state.answer = "Show Log";
    const made = commands();
    made.clear.mockResolvedValue(failed);
    await expect(made.run.clear()).resolves.toBe(false);
    await settle();
    expect(said()).toEqual(
      only("Couldn't clear the cache. See the Tulis log.", "Show Log"),
    );
    expect(made.logged).toEqual([
      "one: couldn't clear the cache (CacheError).",
    ]);
    expect(made.log.show).toHaveBeenCalled();
  });
});

describe("Rebuild Index", () => {
  it("says a clear is waited for until it is answered", async () => {
    const made = commands();
    let answer = (): void => undefined;
    made.clear.mockReturnValue(
      new Promise((done) => {
        answer = () => {
          done({ kind: "cleared", had: true });
        };
      }),
    );
    const running = made.run.rebuild();
    await settle();
    expect(made.run.clearing()).toBe(true);
    answer();
    await running;
    expect(made.run.clearing()).toBe(false);
  });

  it("clears, then learns, then checks again", async () => {
    const made = commands();
    await expect(made.run.rebuild()).resolves.toBe(true);
    expect(made.order).toEqual(["clear", "relearn", "recheck"]);
    expect(said()).toEqual(only("Rebuilt: 23 conventions from 1,200 docs."));
    expect(made.forgetPairs).toHaveBeenCalledWith(ONE);
  });

  it.each(["clear", "relearn"] as const)(
    "says so when its %s can't be asked for",
    async (step) => {
      const made = commands();
      made[step].mockRejectedValue(new Error("text from a repo"));
      await made.run.rebuild();
      expect(said()).toEqual(
        only(
          "Not rebuilt: something went wrong. See the Tulis log.",
          "Show Log",
        ),
      );
    },
  );

  it("runs once for two asks", async () => {
    const made = commands();
    await Promise.all([made.run.rebuild(), made.run.rebuild()]);
    expect(made.clear).toHaveBeenCalledTimes(1);
    expect(made.relearn).toHaveBeenCalledTimes(1);
    expect(said()).toHaveLength(1);
    await made.run.rebuild();
    expect(made.clear).toHaveBeenCalledTimes(2);
  });

  it.each([
    [
      { problem: "other" as const },
      "Not rebuilt: something went wrong. See the Tulis log.",
      ["Show Log"],
    ],
    [
      { problem: "no-prod-branch" as const },
      "Not rebuilt: can't find the main branch.",
      ["Choose Branch"],
    ],
    [
      { problem: "folder-gone" as const },
      "Not rebuilt: this folder was moved or deleted.",
      [],
    ],
  ])("says why it can't: %j", async (problem, message, buttons) => {
    const made = commands();
    made.relearn.mockReturnValue(
      Promise.resolve({ kind: "failed", errorName: undefined, ...problem }),
    );
    await expect(made.run.rebuild()).resolves.toBe(false);
    expect(said()).toEqual(only(message, ...buttons));
  });

  it("says the clear failed, although learning went well", async () => {
    const made = commands();
    made.clear.mockResolvedValue(failed);
    await made.run.rebuild();
    expect(said()).toEqual(
      only("Not rebuilt: something went wrong. See the Tulis log.", "Show Log"),
    );
    expect(made.logged).toHaveLength(1);
  });

  it("offers the branches when pressed", async () => {
    state.answer = "Choose Branch";
    const made = commands();
    made.relearn.mockReturnValue(
      Promise.resolve({
        kind: "failed",
        problem: "no-prod-branch",
        errorName: undefined,
      }),
    );
    await made.run.rebuild();
    await settle();
    expect(made.chooseBranch).toHaveBeenCalledWith(ONE, undefined);
  });

  it("says nothing when Tulis has stopped", async () => {
    const made = commands();
    made.clear.mockResolvedValue({ kind: "stopped" });
    made.relearn.mockReturnValue(Promise.resolve({ kind: "stopped" }));
    await expect(made.run.rebuild()).resolves.toBe(false);
    await expect(made.run.clear()).resolves.toBe(false);
    made.clear.mockResolvedValue({ kind: "cleared", had: true });
    await expect(made.run.rebuild()).resolves.toBe(false);
    expect(said()).toEqual([]);
  });
});
