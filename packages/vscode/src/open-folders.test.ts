import { resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { HostOutcome } from "./engine-host.js";
import { indexOpenFolders } from "./open-folders.js";
import {
  changeFolders,
  reset,
  state,
  type FakeFolder,
} from "./test-support/vscode.js";

function folder(name: string, scheme = "file"): FakeFolder {
  return { name, uri: { scheme, fsPath: resolve(name) } };
}

const INDEXED: HostOutcome = {
  kind: "indexed",
  docs: 2,
  conventions: 0,
  ms: 1000,
  tooFewDocs: undefined,
  shallow: false,
};

/** Requests stay open until the test answers them. */
function watch(): {
  asked: string[];
  lines: string[];
  answer: (request: number, outcome?: HostOutcome) => Promise<void>;
  fail: (request: number) => Promise<void>;
  learning: (path: string) => Promise<void> | undefined;
  relearn: (path: string) => Promise<void> | undefined;
  dispose: () => void;
} {
  const asked: string[] = [];
  const lines: string[] = [];
  const waiting: {
    resolve: (outcome: HostOutcome | undefined) => void;
    reject: (error: Error) => void;
  }[] = [];
  const watcher = indexOpenFolders(
    (path) => {
      asked.push(path);
      return new Promise((done, failed) => {
        waiting.push({ resolve: done, reject: failed });
      });
    },
    {
      info: (line: string) => lines.push(`info: ${line}`),
      warn: (line: string) => lines.push(`warn: ${line}`),
    },
  );
  // One turn of the event loop lets the waiting code run.
  const settled = (): Promise<void> =>
    new Promise((done) => setImmediate(done));
  return {
    asked,
    lines,
    answer: (request, outcome) => {
      waiting[request]?.resolve(outcome);
      return settled();
    },
    fail: (request) => {
      waiting[request]?.reject(new Error("text from a repo"));
      return settled();
    },
    learning: (path) => watcher.learning(resolve(path)),
    relearn: (path) => watcher.relearn(resolve(path))?.then(() => undefined),
    dispose: () => {
      watcher.dispose();
    },
  };
}

beforeEach(reset);

describe("indexOpenFolders", () => {
  it("asks for each folder on disk and logs each result", async () => {
    state.folders = [
      folder("one"),
      folder("remote", "vscode-vfs"),
      folder("two"),
    ];
    const { asked, lines, answer } = watch();
    expect(asked).toEqual([resolve("one"), resolve("two")]);
    await answer(1, {
      kind: "failed",
      problem: "no-git",
      errorName: undefined,
    });
    await answer(0, INDEXED);
    expect(lines).toEqual([
      "warn: two: Tulis needs Git 2.25 or later and couldn't use one.",
      "info: one: learned from 2 docs in 1.0 s.",
    ]);
  });

  it("asks for folders added later, but not ones that are not on disk", () => {
    const { asked } = watch();
    expect(asked).toEqual([]);
    changeFolders({ added: [folder("new"), folder("virtual", "untitled")] });
    expect(asked).toEqual([resolve("new")]);
  });

  it("asks once for a listed folder that is then reported as added", async () => {
    state.folders = [folder("docs")];
    const { asked, answer } = watch();
    changeFolders({ added: [folder("docs")] });
    await answer(0, INDEXED);
    changeFolders({ added: [folder("docs")] });
    expect(asked).toEqual([resolve("docs")]);
  });

  it("does not log the result of a removed folder", async () => {
    const gone = folder("gone");
    state.folders = [gone, folder("kept")];
    const { lines, answer } = watch();
    changeFolders({ removed: [gone] });
    await answer(0, INDEXED);
    await answer(1, INDEXED);
    expect(lines).toEqual(["info: kept: learned from 2 docs in 1.0 s."]);
  });

  it("still logs a folder when one with its path elsewhere is removed", async () => {
    const elsewhere = folder("docs", "vscode-vfs");
    state.folders = [folder("docs"), elsewhere];
    const { lines, answer } = watch();
    changeFolders({ removed: [elsewhere] });
    await answer(0, INDEXED);
    expect(lines).toEqual(["info: docs: learned from 2 docs in 1.0 s."]);
  });

  it("logs a folder once when it is removed and added again", async () => {
    const back = folder("back");
    state.folders = [back];
    const { asked, lines, answer } = watch();
    changeFolders({ removed: [back] });
    changeFolders({ added: [back] });
    expect(asked).toHaveLength(2);
    await answer(0, INDEXED);
    expect(lines).toEqual([]);
    await answer(1, INDEXED);
    expect(lines).toHaveLength(1);
  });

  it("logs the new name when a folder is renamed", async () => {
    const before = folder("same");
    const after = { ...before, name: "renamed" };
    state.folders = [before];
    const { lines, answer } = watch();
    changeFolders({ removed: [before], added: [after] });
    await answer(0, INDEXED);
    await answer(1, INDEXED);
    expect(lines).toEqual(["info: renamed: learned from 2 docs in 1.0 s."]);
  });

  it.each<[string, HostOutcome | undefined]>([
    ["the worker stays off", { kind: "stopped" }],
    ["Tulis closed first", undefined],
  ])("logs nothing when %s", async (_name, outcome) => {
    state.folders = [folder("one")];
    const { lines, answer } = watch();
    await answer(0, outcome);
    expect(lines).toEqual([]);
  });

  it("logs a failed request without the error's text", async () => {
    state.folders = [folder("one")];
    const { lines, fail } = watch();
    await fail(0);
    expect(lines).toEqual(["warn: one: couldn't learn from this folder."]);
  });

  it("logs and asks nothing once disposed", async () => {
    state.folders = [folder("one")];
    const { asked, lines, answer, dispose } = watch();
    dispose();
    changeFolders({ added: [folder("late")] });
    await answer(0, INDEXED);
    expect(asked).toHaveLength(1);
    expect(lines).toEqual([]);
  });
});

/** Says when a promise has settled. */
function track(promise: Promise<void> | undefined): () => boolean {
  if (promise === undefined) throw new Error("Nothing is being learned.");
  let settled = false;
  void promise.then(() => {
    settled = true;
  });
  return () => settled;
}

describe("learning", () => {
  it("is defined only while that folder is being learned", async () => {
    state.folders = [folder("one"), folder("two")];
    const { learning, answer } = watch();
    const one = track(learning("one"));
    const two = track(learning("two"));
    expect(learning("other")).toBeUndefined();
    await answer(1, INDEXED);
    expect([one(), two()]).toEqual([false, true]);
    expect(learning("two")).toBeUndefined();
    expect(learning("one")).toBeDefined();
    await answer(0, INDEXED);
    expect(one()).toBe(true);
    expect(learning("one")).toBeUndefined();
  });

  it("ends when the request fails", async () => {
    state.folders = [folder("one")];
    const { learning, fail } = watch();
    const one = track(learning("one"));
    await fail(0);
    expect(one()).toBe(true);
    expect(learning("one")).toBeUndefined();
  });

  it("is told for a folder that is added later", async () => {
    const { learning, answer } = watch();
    changeFolders({ added: [folder("late")] });
    expect(learning("late")).toBeDefined();
    await answer(0, INDEXED);
    expect(learning("late")).toBeUndefined();
  });

  it("follows the newest request of a folder added again", async () => {
    const back = folder("back");
    state.folders = [back];
    const { learning, answer } = watch();
    changeFolders({ removed: [back] });
    expect(learning("back")).toBeUndefined();
    changeFolders({ added: [back] });
    await answer(0, INDEXED);
    expect(learning("back")).toBeDefined();
    await answer(1, INDEXED);
    expect(learning("back")).toBeUndefined();
  });

  it("is over once disposed", () => {
    state.folders = [folder("one")];
    const { learning, dispose } = watch();
    dispose();
    expect(learning("one")).toBeUndefined();
  });
});

describe("relearn", () => {
  it("asks for an open folder again and logs what came of it", async () => {
    state.folders = [folder("one"), folder("two")];
    const { asked, lines, learning, relearn, answer } = watch();
    await answer(0, INDEXED);
    await answer(1, INDEXED);
    lines.length = 0;
    const again = track(relearn("two"));
    const running = track(learning("two"));
    expect(asked).toEqual([resolve("one"), resolve("two"), resolve("two")]);
    expect(learning("one")).toBeUndefined();
    await answer(2, INDEXED);
    expect([again(), running()]).toEqual([true, true]);
    expect(learning("two")).toBeUndefined();
    expect(lines).toEqual(["info: two: learned from 2 docs in 1.0 s."]);
  });

  it("asks again while the folder is being learned", async () => {
    state.folders = [folder("one")];
    const { asked, lines, learning, relearn, answer } = watch();
    const again = track(relearn("one"));
    const newest = track(learning("one"));
    expect(asked).toHaveLength(2);
    await answer(0, INDEXED);
    expect([again(), newest()]).toEqual([false, false]);
    expect(learning("one")).toBeDefined();
    // The older answer may no longer match the team's files.
    expect(lines).toEqual([]);
    await answer(1, INDEXED);
    expect([again(), newest()]).toEqual([true, true]);
    expect(learning("one")).toBeUndefined();
    expect(lines).toHaveLength(1);
  });

  it("asks nothing for a folder that is not open", () => {
    const gone = folder("gone");
    state.folders = [gone, folder("remote", "vscode-vfs")];
    const { asked, learning, relearn } = watch();
    changeFolders({ removed: [gone] });
    for (const path of ["gone", "remote", "never"]) {
      expect(relearn(path)).toBeUndefined();
      expect(learning(path)).toBeUndefined();
    }
    expect(asked).toHaveLength(1);
  });

  it("asks nothing once disposed", () => {
    state.folders = [folder("one")];
    const { asked, relearn, dispose } = watch();
    dispose();
    expect(relearn("one")).toBeUndefined();
    expect(asked).toHaveLength(1);
  });

  it("works for a folder added later, under its newest name", async () => {
    const before = folder("same");
    const { lines, relearn, answer } = watch();
    changeFolders({ added: [before] });
    changeFolders({
      removed: [before],
      added: [{ ...before, name: "renamed" }],
    });
    void relearn("same");
    await answer(2, INDEXED);
    expect(lines).toEqual(["info: renamed: learned from 2 docs in 1.0 s."]);
  });

  it("does not log a folder that is removed meanwhile", async () => {
    const gone = folder("gone");
    state.folders = [gone];
    const { lines, relearn, answer } = watch();
    await answer(0, INDEXED);
    lines.length = 0;
    const again = track(relearn("gone"));
    changeFolders({ removed: [gone] });
    await answer(1, INDEXED);
    expect(again()).toBe(true);
    expect(lines).toEqual([]);
  });

  it("ends, and says so in the log, when the request fails", async () => {
    state.folders = [folder("one")];
    const { lines, learning, relearn, answer, fail } = watch();
    await answer(0, INDEXED);
    lines.length = 0;
    const again = track(relearn("one"));
    await fail(1);
    expect(again()).toBe(true);
    expect(learning("one")).toBeUndefined();
    expect(lines).toEqual(["warn: one: couldn't learn from this folder."]);
  });
});

describe("how far each folder has got", () => {
  function counting() {
    const asked: {
      readonly report: (done: number) => void;
      readonly answer: (outcome: HostOutcome) => Promise<void>;
    }[] = [];
    const changes: string[] = [];
    const learned: string[] = [];
    state.folders = [folder("one")];
    const watcher = indexOpenFolders(
      (_path, onProgress) =>
        new Promise((done) => {
          asked.push({
            report: (number) => {
              onProgress({ done: number, total: 9 });
            },
            answer: async (outcome) => {
              done(outcome);
              await new Promise((next) => setImmediate(next));
            },
          });
        }),
      { info: () => undefined, warn: () => undefined },
      (uri) => learned.push(uri.fsPath),
    );
    const path = resolve("one");
    watcher.onDidChange((changed) => {
      changes.push(`${changed === path ? "one" : changed} ${now()}`);
    });
    const now = () => String(watcher.progress(path)?.done ?? "-");
    const at = (number: number) => {
      const request = asked[number];
      if (request === undefined) throw new Error("Not asked.");
      return request;
    };
    return { watcher, path, at, changes, learned, now };
  }

  it("is known from the first number until the learning ends", async () => {
    const { at, changes, learned, now } = counting();
    expect(now()).toBe("-");
    at(0).report(0);
    at(0).report(5);
    expect(now()).toBe("5");
    await at(0).answer(INDEXED);
    expect(changes).toEqual(["one 0", "one 5", "one -"]);
    expect(learned).toEqual([resolve("one")]);
  });

  it("drops the late numbers of an older learning", async () => {
    const { watcher, path, at, changes, learned, now } = counting();
    at(0).report(5);
    void watcher.relearn(path);
    expect(now()).toBe("-");
    at(0).report(7);
    expect(now()).toBe("-");
    at(1).report(1);
    at(0).report(8);
    await at(0).answer(INDEXED);
    expect(now()).toBe("1");
    expect(learned).toEqual([]);
    expect(changes).toEqual(["one 5", "one -", "one 1"]);
  });

  it("is gone with a removed folder", async () => {
    const { at, learned, now } = counting();
    at(0).report(5);
    changeFolders({ removed: state.folders?.slice() ?? [] });
    expect(now()).toBe("-");
    at(0).report(6);
    expect(now()).toBe("-");
    await at(0).answer(INDEXED);
    expect(learned).toEqual([]);
  });

  it.each<HostOutcome>([
    { kind: "stopped" },
    { kind: "failed", problem: "no-git", errorName: undefined },
  ])("tells of no learning that $kind", async (outcome) => {
    const { at, learned } = counting();
    await at(0).answer(outcome);
    expect(learned).toEqual([]);
  });
});
