import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findGitPath } from "./git-path.js";
import {
  changeExtensions,
  extensionListenerCount,
  extensions,
  lookups,
  reset,
  state,
} from "./test-support/vscode.js";

const GIT = resolve(join("tools", "git"));

function gitExtension(exported: unknown, isActive = true): void {
  state.extension = {
    isActive,
    exports: isActive ? exported : undefined,
    activate: () => Promise.resolve(exported),
  };
}

function withPath(path: unknown): unknown {
  return { getAPI: () => ({ git: { path } }) };
}

/** Asks with nothing that closes Tulis. */
function find(): Promise<string | undefined> {
  return findGitPath(new AbortController().signal);
}

beforeEach(reset);

describe("findGitPath", () => {
  it("asks version 1 of VS Code's git extension", async () => {
    const asked: unknown[] = [];
    gitExtension({
      getAPI: (version: unknown) => {
        asked.push(version);
        return { git: { path: GIT } };
      },
    });
    await expect(find()).resolves.toBe(GIT);
    expect(lookups).toEqual(["vscode.git"]);
    expect(asked).toEqual([1]);
  });

  it("activates the git extension first if it has to", async () => {
    gitExtension(withPath(GIT), false);
    await expect(find()).resolves.toBe(GIT);
  });

  it("calls getAPI on the object that holds it", async () => {
    class GitExports {
      readonly #path = GIT;
      getAPI(): unknown {
        return { git: { path: this.#path } };
      }
    }
    gitExtension(new GitExports());
    await expect(find()).resolves.toBe(GIT);
  });

  it("gives nothing when the git extension fails to start", async () => {
    state.extension = {
      isActive: false,
      exports: undefined,
      activate: () => Promise.reject(new Error("broken")),
    };
    await expect(find()).resolves.toBeUndefined();
  });

  it("gives nothing when git is switched off", async () => {
    gitExtension({
      getAPI: () => {
        throw new Error("Git model not found");
      },
    });
    await expect(find()).resolves.toBeUndefined();
  });

  it.each<[string, unknown]>([
    ["no exports", undefined],
    ["null", null],
    ["text", "getAPI"],
    ["no getAPI", {}],
    ["getAPI that is not a function", { getAPI: 1 }],
    ["no API", { getAPI: () => undefined }],
    ["a null API", { getAPI: () => null }],
    ["no git", { getAPI: () => ({}) }],
    ["a null git", { getAPI: () => ({ git: null }) }],
    ["no path", { getAPI: () => ({ git: {} }) }],
    ["a number", withPath(7)],
    ["empty text", withPath("")],
    ["a name to look up", withPath("git")],
    ["a relative path", withPath(join("bin", "git"))],
    ["a NUL", withPath(`${GIT}\0`)],
    ["a path too long", withPath(resolve("x".repeat(32_768)))],
  ])("gives nothing for %s", async (_name, exported) => {
    gitExtension(exported);
    await expect(find()).resolves.toBeUndefined();
  });
});

describe("findGitPath's time limit", () => {
  interface Slow {
    /** What findGitPath gave, once it has. */
    readonly given: (string | undefined)[];
    readonly answer: (exported: unknown) => void;
    readonly fail: (error: Error) => void;
  }

  /** Asks a git extension that stays silent until the test answers. */
  function askSlowly(): Slow {
    let answer: Slow["answer"] = () => undefined;
    let fail: Slow["fail"] = () => undefined;
    const activation = new Promise<unknown>((done, failed) => {
      answer = done;
      fail = failed;
    });
    state.extension = {
      isActive: false,
      exports: undefined,
      activate: () => activation,
    };
    const given: (string | undefined)[] = [];
    void find().then((path) => given.push(path));
    return { given, answer, fail };
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("gives nothing after 5 seconds without an answer", async () => {
    const { given } = askSlowly();
    await vi.advanceTimersByTimeAsync(4999);
    expect(given).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(given).toEqual([undefined]);
  });

  it("takes an answer just in time, and clears the timer", async () => {
    const { given, answer } = askSlowly();
    await vi.advanceTimersByTimeAsync(4999);
    expect(vi.getTimerCount()).toBe(1);
    answer(withPath(GIT));
    await vi.advanceTimersByTimeAsync(0);
    expect(given).toEqual([GIT]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears the timer when the git extension fails", async () => {
    const { given, fail } = askSlowly();
    fail(new Error("broken"));
    await vi.advanceTimersByTimeAsync(0);
    expect(given).toEqual([undefined]);
    expect(vi.getTimerCount()).toBe(0);
  });

  // Vitest fails the run on a rejection that nothing handles.
  it.each<[string, (slow: Slow) => void]>([
    [
      "answer",
      ({ answer }) => {
        answer(withPath(GIT));
      },
    ],
    [
      "rejection",
      ({ fail }) => {
        fail(new Error("broken"));
      },
    ],
  ])("is not changed by a late %s", async (_name, finish) => {
    const slow = askSlowly();
    await vi.advanceTimersByTimeAsync(5000);
    finish(slow);
    vi.useRealTimers();
    // Unhandled rejections are reported after a turn of the event loop.
    await new Promise((done) => setImmediate(done));
    expect(slow.given).toEqual([undefined]);
  });
});

describe("findGitPath before the git extension is listed", () => {
  /** What findGitPath gave, once it has. */
  let given: (string | undefined)[];
  let closing: AbortController;

  function ask(): void {
    void findGitPath(closing.signal).then((path) => given.push(path));
  }

  function list(): void {
    gitExtension(withPath(GIT));
    changeExtensions();
  }

  function nothingLeft(): void {
    expect(vi.getTimerCount()).toBe(0);
    expect(extensionListenerCount()).toBe(0);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    given = [];
    closing = new AbortController();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not listen when it is listed already", async () => {
    gitExtension(withPath(GIT));
    ask();
    expect(extensionListenerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(given).toEqual([GIT]);
    nothingLeft();
  });

  it("finds it after one change", async () => {
    ask();
    expect(extensionListenerCount()).toBe(1);
    list();
    await vi.advanceTimersByTimeAsync(0);
    expect(given).toEqual([GIT]);
    nothingLeft();
  });

  it("goes on waiting after a change that does not list it", async () => {
    ask();
    changeExtensions();
    await vi.advanceTimersByTimeAsync(0);
    expect(given).toEqual([]);
    expect(extensionListenerCount()).toBe(1);
    list();
    await vi.advanceTimersByTimeAsync(0);
    expect(given).toEqual([GIT]);
    nothingLeft();
  });

  it("looks again once it is listening", async () => {
    // Listed between the first look and the listener, with no change event.
    let looks = 0;
    Object.defineProperty(state, "extension", {
      configurable: true,
      get: () => {
        looks += 1;
        return looks === 1
          ? undefined
          : {
              isActive: true,
              exports: withPath(GIT),
              activate: () => Promise.resolve(undefined),
            };
      },
    });
    try {
      ask();
      await vi.advanceTimersByTimeAsync(0);
      expect(given).toEqual([GIT]);
      nothingLeft();
    } finally {
      Object.defineProperty(state, "extension", {
        configurable: true,
        writable: true,
        value: undefined,
      });
    }
  });

  it("gives nothing after 5 seconds if it is never listed", async () => {
    ask();
    await vi.advanceTimersByTimeAsync(4999);
    expect(given).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(given).toEqual([undefined]);
    nothingLeft();
  });

  it("stops listening as soon as it is listed", async () => {
    ask();
    state.extension = {
      isActive: false,
      exports: undefined,
      activate: () => new Promise(() => undefined),
    };
    changeExtensions();
    await vi.advanceTimersByTimeAsync(0);
    expect(given).toEqual([]);
    expect(extensionListenerCount()).toBe(0);
  });

  it("counts activation against the same 5 seconds", async () => {
    ask();
    await vi.advanceTimersByTimeAsync(4000);
    state.extension = {
      isActive: false,
      exports: undefined,
      activate: () => new Promise(() => undefined),
    };
    changeExtensions();
    await vi.advanceTimersByTimeAsync(999);
    expect(given).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(given).toEqual([undefined]);
    nothingLeft();
  });

  it("ends the wait when Tulis is closed", async () => {
    ask();
    closing.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(given).toEqual([undefined]);
    nothingLeft();
  });

  it("asks nothing when Tulis is closed already", async () => {
    closing.abort();
    ask();
    nothingLeft();
    await vi.advanceTimersByTimeAsync(0);
    expect(lookups).toEqual([]);
    expect(given).toEqual([undefined]);
  });

  describe("when looking for it throws", () => {
    /** Throws on that look only, and finds nothing on the others. */
    function throwOnLook(number: number): void {
      let looks = 0;
      vi.spyOn(extensions, "getExtension").mockImplementation(() => {
        looks += 1;
        if (looks === number) throw new Error("broken");
        return state.extension;
      });
    }
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it.each([1, 2])("gives nothing on look %i", async (number) => {
      throwOnLook(number);
      ask();
      await vi.advanceTimersByTimeAsync(0);
      expect(given).toEqual([undefined]);
      nothingLeft();
    });

    it("goes on waiting if that was after a change", async () => {
      throwOnLook(3);
      ask();
      // VS Code catches what a listener throws; the stand-in passes it on.
      expect(changeExtensions).toThrow("broken");
      list();
      await vi.advanceTimersByTimeAsync(0);
      expect(given).toEqual([GIT]);
      nothingLeft();
    });
  });

  it.each<[string, () => Promise<unknown>]>([
    ["the time is up", () => vi.advanceTimersByTimeAsync(5000)],
    [
      "Tulis is closed",
      () => {
        closing.abort();
        return vi.advanceTimersByTimeAsync(0);
      },
    ],
  ])("ignores a change after %s", async (_name, end) => {
    ask();
    await end();
    lookups.length = 0;
    list();
    await vi.advanceTimersByTimeAsync(0);
    expect(lookups).toEqual([]);
    expect(given).toEqual([undefined]);
  });
});
