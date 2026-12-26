import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { EOL, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GIT_WAIT_MS, run, type ClickSettings } from "./check-click-window.ts";
import {
  CLICK_PAGE,
  CLICK_TEXT,
  inLineEndings,
  parseClickState,
} from "./check-parts.ts";

const window = vi.hoisted(() => {
  const document = {
    getText: vi.fn<() => string>(),
    eol: 1,
    uri: { toString: () => "file:///repo/docs/clicked-page.md" },
  };
  const editor = { document, selection: { active: { line: 2 } } };
  return {
    document,
    editor,
    commands: [] as string[],
    opened: [] as string[],
  };
});

/** Stands in for another system's line ending, and for a held file. */
const system = vi.hoisted(
  (): {
    eol: string | undefined;
    /** How many more renames are refused, and with what. */
    refusals: number;
    code: string;
    renames: number;
  } => ({ eol: undefined, refusals: 0, code: "EPERM", renames: 0 }),
);

vi.mock("node:os", async (importOriginal) => {
  const os = await importOriginal<typeof import("node:os")>();
  return {
    ...os,
    get EOL() {
      return system.eol ?? os.EOL;
    },
  };
});

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    renameSync: (from: string, to: string): void => {
      system.renames += 1;
      if (system.refusals > 0) {
        system.refusals -= 1;
        throw Object.assign(new Error("refused"), { code: system.code });
      }
      fs.renameSync(from, to);
    },
  };
});

/** Stands in for VS Code's git extension, when there is one. */
const git = vi.hoisted((): { extension: unknown; looks: number } => ({
  extension: undefined,
  looks: 0,
}));

vi.mock("vscode", () => ({
  version: "1.2.3",
  extensions: {
    getExtension: (id: string) =>
      id === "vscode.git" ? git.extension : undefined,
  },
  EndOfLine: { LF: 1, CRLF: 2 },
  workspace: {
    openTextDocument: (file: string) => {
      window.opened.push(file);
      return Promise.resolve(window.document);
    },
  },
  window: {
    visibleTextEditors: [window.editor],
    showTextDocument: () => Promise.resolve(window.editor),
  },
  commands: {
    executeCommand: (command: string) => {
      window.commands.push(command);
      return Promise.resolve();
    },
  },
}));

let temp: string;
let settings: ClickSettings;

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "tulis-click-window-"));
  mkdirSync(join(temp, "docs"));
  settings = {
    folder: temp,
    stateFile: join(temp, "state.json"),
    stopFile: join(temp, "stop"),
    limitMs: 20_000,
  };
  window.commands.length = 0;
  window.document.eol = 1;
  window.document.getText.mockReturnValue(CLICK_TEXT);
  Object.assign(system, { eol: undefined, refusals: 0, code: "EPERM" });
  system.renames = 0;
  Object.assign(git, { extension: undefined, looks: 0 });
});

const realPlatform = Object.getOwnPropertyDescriptor(process, "platform");

function onPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, "platform", {
    ...realPlatform,
    value: platform,
  });
}

afterEach(() => {
  if (realPlatform) Object.defineProperty(process, "platform", realPlatform);
  vi.unstubAllGlobals();
  rmSync(temp, { recursive: true, force: true });
});

const CLOSE = "workbench.action.revertAndCloseActiveEditor";

async function state() {
  return parseClickState(await readFile(settings.stateFile, "utf8"));
}

// Long enough that the first round starts, and shorter than the pause after it.
const ONE_ROUND_MS = 50;

/** Runs the window until `limitMs` is over. */
async function runFor(limitMs: number): Promise<void> {
  vi.stubGlobal("CHECK_SETTINGS", { ...settings, limitMs });
  await run();
}

describe("the window that is clicked in", () => {
  it("opens the new page, says what it holds, and ends when told", async () => {
    vi.stubGlobal("CHECK_SETTINGS", settings);
    const running = run();
    await vi.waitFor(async () => {
      expect(await state()).toEqual({
        vscode: "1.2.3",
        line: 2,
        text: CLICK_TEXT,
        eol: "\n",
      });
    });
    expect(window.opened).toContain(join(temp, CLICK_PAGE));
    expect(await readFile(join(temp, CLICK_PAGE), "utf8")).toBe(
      inLineEndings(CLICK_TEXT, EOL),
    );
    expect(window.commands).toEqual(["workbench.action.closeAuxiliaryBar"]);

    window.document.getText.mockReturnValue("changed");
    await vi.waitFor(async () => {
      expect((await state())?.text).toBe("changed");
    });
    await vi.waitFor(() => {
      expect(existsSync(`${settings.stateFile}.new`)).toBe(false);
    });

    await writeFile(settings.stopFile, "");
    await running;
    expect(window.commands.at(-1)).toBe(CLOSE);
  });

  it.each(["\n", "\r\n"])(
    "writes the page with the system's line ending, %j",
    async (eol) => {
      system.eol = eol;
      await runFor(ONE_ROUND_MS);
      expect(await readFile(join(temp, CLICK_PAGE), "utf8")).toBe(
        inLineEndings(CLICK_TEXT, eol),
      );
    },
  );

  it("says which line ending the page has", async () => {
    window.document.eol = 2;
    await runFor(ONE_ROUND_MS);
    expect((await state())?.eol).toBe("\r\n");
  });

  it("ends by itself when its time is up", async () => {
    await runFor(ONE_ROUND_MS);
    expect(window.commands.at(-1)).toBe(CLOSE);
  });

  it.each(["EPERM", "EACCES", "EBUSY"])(
    "tries again on Windows when a rename is refused with %s",
    async (code) => {
      onPlatform("win32");
      Object.assign(system, { refusals: 2, code });
      await runFor(ONE_ROUND_MS);
      expect(system.renames).toBe(3);
      expect((await state())?.text).toBe(CLICK_TEXT);
    },
  );

  it("leaves a file that stays held for the next round", async () => {
    onPlatform("win32");
    system.refusals = 5;
    await runFor(600);
    expect(system.renames).toBeGreaterThan(5);
    expect((await state())?.text).toBe(CLICK_TEXT);
  });

  it("keeps the last whole file while every rename is refused", async () => {
    onPlatform("win32");
    await runFor(ONE_ROUND_MS);
    window.document.getText.mockReturnValue("changed");
    system.refusals = Infinity;
    system.renames = 0;
    await runFor(ONE_ROUND_MS);
    expect(system.renames).toBe(5);
    expect((await state())?.text).toBe(CLICK_TEXT);
    expect(window.commands.at(-1)).toBe(CLOSE);
  });

  it.each([
    ["another error on Windows", "win32", "ENOSPC"],
    ["a refused rename on macOS", "darwin", "EPERM"],
    ["a refused rename on Linux", "linux", "EBUSY"],
  ] as const)("fails at once with %s", async (_why, platform, code) => {
    onPlatform(platform);
    Object.assign(system, { refusals: 1, code });
    await expect(runFor(20_000)).rejects.toThrow("refused");
    expect(system.renames).toBe(1);
  });
});

/** A git extension whose repositories are what `repositories` gives. */
function gitWith(repositories: () => unknown): unknown {
  const api = {
    get repositories() {
      git.looks += 1;
      return repositories();
    },
  };
  return { isActive: true, exports: { getAPI: () => api } };
}

const PAGE_URI = "file:///repo/docs/clicked-page.md";

/** A repository that lists the file at `address` as changed. */
const listing = (name: string, address: string): unknown => ({
  state: {
    workingTreeChanges: [],
    untrackedChanges: [],
    [name]: [{ uri: { toString: () => address } }],
  },
});

describe("before the window says it is ready", () => {
  /** Runs with a long wait for git, and tells whether it went on. */
  function start(gitWaitMs = 20_000) {
    vi.stubGlobal("CHECK_SETTINGS", { ...settings, gitWaitMs });
    const running = run();
    return {
      ready: () => existsSync(settings.stateFile),
      async end() {
        await writeFile(settings.stopFile, "");
        await running;
      },
    };
  }

  const lookedAtLeast = (looks: number) =>
    vi.waitFor(() => {
      expect(git.looks).toBeGreaterThanOrEqual(looks);
    });

  it.each(["workingTreeChanges", "untrackedChanges"])(
    "waits for git to list the page in %s, in a repository that opens late",
    async (name) => {
      let repositories: unknown[] = [];
      git.extension = gitWith(() => repositories);
      const window = start();
      await lookedAtLeast(2);
      expect(window.ready()).toBe(false);

      // Another file is not the page.
      repositories = [listing(name, `${PAGE_URI}.other`)];
      await lookedAtLeast(git.looks + 2);
      expect(window.ready()).toBe(false);

      repositories = [listing(name, PAGE_URI)];
      await vi.waitFor(() => {
        expect(window.ready()).toBe(true);
      });
      await window.end();
    },
  );

  it.each([
    ["win32", true],
    ["linux", false],
  ] as const)(
    "compares addresses as %s compares names",
    async (platform, same) => {
      onPlatform(platform);
      git.extension = gitWith(() => [
        listing("untrackedChanges", PAGE_URI.toUpperCase()),
      ]);
      const window = start(same ? 600_000 : 500);
      if (same) {
        await vi.waitFor(() => {
          expect(window.ready()).toBe(true);
        });
      } else {
        await lookedAtLeast(2);
        expect(window.ready()).toBe(false);
      }
      await window.end();
    },
  );

  it("goes on anyway when the wait is over", async () => {
    git.extension = gitWith(() => []);
    const window = start(300);
    await lookedAtLeast(1);
    expect(window.ready()).toBe(false);
    await vi.waitFor(() => {
      expect(window.ready()).toBe(true);
    });
    await window.end();
  });

  it("goes on when the git extension never starts", async () => {
    git.extension = {
      isActive: false,
      activate: () => new Promise(() => undefined),
    };
    const window = start(100);
    await vi.waitFor(() => {
      expect(window.ready()).toBe(true);
    });
    await window.end();
  });

  it("waits 15 seconds at the most", () => {
    expect(GIT_WAIT_MS).toBe(15_000);
  });

  const off = (): never => {
    throw new Error("Git model not found");
  };

  it.each([
    ["there is no git extension", undefined],
    ["it gives nothing", { isActive: true, exports: undefined }],
    ["it has no getAPI", { isActive: true, exports: { getAPI: 1 } }],
    ["git is off", { isActive: true, exports: { getAPI: off } }],
    [
      "it can't start",
      { isActive: false, activate: () => Promise.reject(new Error("no")) },
    ],
    ["it gives no API", { isActive: true, exports: { getAPI: () => null } }],
    ["the repositories are no list", gitWith(() => "none")],
    ["a repository has no state", gitWith(() => [{}])],
    ["a repository has no lists", gitWith(() => [{ state: {} }])],
  ])("goes on at once when %s", async (_why, extension) => {
    git.extension = extension;
    // The wait is far longer than this test may take.
    const window = start(600_000);
    await vi.waitFor(() => {
      expect(window.ready()).toBe(true);
    });
    await window.end();
  });

  it("goes on at once when a change has no address", async () => {
    git.extension = gitWith(() => [
      { state: { workingTreeChanges: [null, {}] } },
      listing("untrackedChanges", PAGE_URI),
    ]);
    const window = start(600_000);
    await vi.waitFor(() => {
      expect(window.ready()).toBe(true);
    });
    await window.end();
  });
});
