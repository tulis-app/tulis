import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run, type ClickSettings } from "./check-click-window.ts";
import { CLICK_PAGE, CLICK_TEXT, parseClickState } from "./check-parts.ts";

const window = vi.hoisted(() => {
  const document = { getText: vi.fn<() => string>() };
  const editor = { document, selection: { active: { line: 2 } } };
  return {
    document,
    editor,
    commands: [] as string[],
    opened: [] as string[],
  };
});

vi.mock("vscode", () => ({
  version: "1.2.3",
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
  window.document.getText.mockReturnValue(CLICK_TEXT);
});

afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(temp, { recursive: true, force: true });
});

const CLOSE = "workbench.action.revertAndCloseActiveEditor";

async function state() {
  return parseClickState(await readFile(settings.stateFile, "utf8"));
}

// The check never opens a window on Windows, where a file can't be renamed
// over while something reads it, as the first test does.
const isWindows = process.platform === "win32";

describe("the window that is clicked in", () => {
  it.skipIf(isWindows)(
    "opens the new page, says what it holds, and ends when told",
    async () => {
      vi.stubGlobal("CHECK_SETTINGS", settings);
      const running = run();
      while (!existsSync(settings.stateFile)) await sleep(5);
      expect(await state()).toEqual({
        vscode: "1.2.3",
        line: 2,
        text: CLICK_TEXT,
      });
      expect(window.opened).toContain(join(temp, CLICK_PAGE));
      expect(await readFile(join(temp, CLICK_PAGE), "utf8")).toBe(CLICK_TEXT);
      expect(window.commands).toEqual(["workbench.action.closeAuxiliaryBar"]);

      window.document.getText.mockReturnValue("changed");
      while ((await state())?.text !== "changed") await sleep(5);
      expect(existsSync(`${settings.stateFile}.new`)).toBe(false);

      await writeFile(settings.stopFile, "");
      await running;
      expect(window.commands.at(-1)).toBe(CLOSE);
    },
  );

  it("ends by itself when its time is up", async () => {
    vi.stubGlobal("CHECK_SETTINGS", { ...settings, limitMs: 30 });
    await run();
    expect(window.commands.at(-1)).toBe(CLOSE);
  });
});
