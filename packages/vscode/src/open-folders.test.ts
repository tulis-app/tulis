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

const INDEXED: HostOutcome = { kind: "indexed", docs: 2, ms: 1000 };

/** Requests stay open until the test answers them. */
function watch(): {
  asked: string[];
  lines: string[];
  answer: (request: number, outcome?: HostOutcome) => Promise<void>;
  fail: (request: number) => Promise<void>;
  learning: (path: string) => Promise<void> | undefined;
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

describe("learning", () => {
  /** Says when a promise has settled. */
  function track(promise: Promise<void> | undefined): () => boolean {
    if (promise === undefined) throw new Error("Nothing is being learned.");
    let settled = false;
    void promise.then(() => {
      settled = true;
    });
    return () => settled;
  }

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
