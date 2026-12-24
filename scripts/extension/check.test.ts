import { join, win32 } from "node:path";
import { describe, expect, it } from "vitest";
import {
  canKeepApart,
  cleanEnv,
  exitCodeFor,
  findLogErrors,
  findVsCode,
  launchArgs,
  launchEnv,
  oneLine,
  parseReport,
  productFile,
  PROFILE_SETTINGS,
  renderTable,
  WINDOW_CHECKS,
  windowRows,
} from "./check-parts.ts";

const MAC = "/Applications/Visual Studio Code.app/Contents/MacOS";

describe("findVsCode", () => {
  const find = (
    platform: NodeJS.Platform,
    env: NodeJS.ProcessEnv,
    there: readonly string[],
  ) => findVsCode({ platform, env, exists: (path) => there.includes(path) });

  it("takes TULIS_VSCODE, and nothing else when it is set", () => {
    const usual = `${MAC}/Code`;
    expect(
      find("darwin", { TULIS_VSCODE: "/x/code" }, ["/x/code", usual]),
    ).toBe("/x/code");
    expect(find("darwin", { TULIS_VSCODE: "/gone" }, [usual])).toBeUndefined();
    expect(find("darwin", { TULIS_VSCODE: "" }, [usual])).toBe(usual);
  });

  it("looks for Code then Electron on macOS", () => {
    expect(find("darwin", {}, [`${MAC}/Code`, `${MAC}/Electron`])).toBe(
      `${MAC}/Code`,
    );
    expect(find("darwin", {}, [`${MAC}/Electron`])).toBe(`${MAC}/Electron`);
  });

  it("looks in the usual Windows folders", () => {
    const user = win32.join(
      "C:\\Users\\a\\AppData\\Local",
      "Programs",
      "Microsoft VS Code",
      "Code.exe",
    );
    const all = win32.join(
      "C:\\Program Files",
      "Microsoft VS Code",
      "Code.exe",
    );
    const env = {
      LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local",
      ProgramFiles: "C:\\Program Files",
    };
    expect(find("win32", env, [user, all])).toBe(user);
    expect(find("win32", env, [all])).toBe(all);
    expect(find("win32", {}, [all])).toBeUndefined();
  });

  it("looks for the program itself on Linux", () => {
    const there = ["/usr/bin/code", "/usr/share/code/code"];
    expect(find("linux", {}, there)).toBe("/usr/share/code/code");
  });
});

describe("launchArgs", () => {
  const args = launchArgs({
    extension: "/r/ext",
    tests: "/t/window.cjs",
    userData: "/t/u",
    extensions: "/t/e",
    sharedData: "/t/s",
    agentPlugins: "/t/a",
    folder: "/t/repo",
  });

  it("uses only throwaway folders and opens the sample last", () => {
    expect(args).toEqual([
      "--extensionDevelopmentPath=/r/ext",
      "--extensionTestsPath=/t/window.cjs",
      "--user-data-dir=/t/u",
      "--extensions-dir=/t/e",
      "--shared-data-dir=/t/s",
      "--agent-plugins-dir=/t/a",
      "--use-inmemory-secretstorage",
      "--disable-updates",
      "--skip-welcome",
      "--skip-release-notes",
      "/t/repo",
    ]);
  });

  it("leaves workspace trust on", () => {
    expect(args).not.toContain("--disable-workspace-trust");
  });
});

describe("cleanEnv", () => {
  it("drops what a running VS Code sets and keeps the rest", () => {
    expect(
      cleanEnv({
        PATH: "/bin",
        ELECTRON_RUN_AS_NODE: "1",
        VSCODE_IPC_HOOK: "x",
        vscode_pid: "2",
        MY_VSCODE_NOTE: "keep",
      }),
    ).toEqual({ PATH: "/bin", MY_VSCODE_NOTE: "keep" });
  });
});

describe("launchEnv", () => {
  it("keeps VS Code's own files in the throwaway folder", () => {
    const own = {
      PATH: "/bin",
      VSCODE_PORTABLE: "/mine",
      VSCODE_APPDATA: "/mine",
      ELECTRON_RUN_AS_NODE: "1",
      COPILOT_HOME: "/mine",
    };
    expect(launchEnv(own, "/t")).toEqual({
      PATH: "/bin",
      VSCODE_PORTABLE: "/t",
      COPILOT_HOME: join("/t", "copilot"),
    });
  });
});

describe("the throwaway settings", () => {
  it("turn off everything that calls out or writes elsewhere", () => {
    expect(PROFILE_SETTINGS).toEqual({
      "telemetry.telemetryLevel": "off",
      "update.mode": "none",
      "update.showReleaseNotes": false,
      "workbench.enableExperiments": false,
      "extensions.autoUpdate": false,
      "extensions.autoCheckUpdates": false,
      "chat.disableAIFeatures": true,
    });
  });
});

describe("canKeepApart", () => {
  const product = JSON.stringify({ dataFolderName: ".vscode" });
  const installed = JSON.stringify({
    dataFolderName: ".vscode",
    target: "user",
  });

  it("allows a macOS or Linux build that keeps to the portable folder", () => {
    expect(canKeepApart("darwin", product)).toBe(true);
    expect(canKeepApart("linux", product)).toBe(true);
  });

  it.each([
    ["Windows", "win32", product],
    ["a build that ignores the portable folder", "linux", installed],
    ["a program with no product file", "darwin", undefined],
    ["a product file that can't be read", "darwin", "{"],
    ["a product file of something else", "darwin", "{}"],
  ] as const)("refuses %s", (_name, platform, text) => {
    expect(canKeepApart(platform, text)).toBe(false);
  });

  it("looks for the product file next to the program", () => {
    expect(productFile(`${MAC}/Code`, "darwin").replaceAll("\\", "/")).toBe(
      "/Applications/Visual Studio Code.app/Contents/Resources/app/product.json",
    );
    expect(
      productFile("/usr/share/code/code", "linux").replaceAll("\\", "/"),
    ).toBe("/usr/share/code/resources/app/product.json");
  });
});

describe("findLogErrors", () => {
  const at = "2026-01-01 10:00:00.000";

  it("finds errors that name Tulis, with their stack lines", () => {
    const log = [
      `${at} [info] Activating tulis-app.tulis`,
      `${at} [error] Activating extension tulis-app.tulis failed`,
      `${at} [error] Error: boom`,
      "    at activate (/x/packages/vscode/tulis/extension.js:1:1)",
      `${at} [error] Something else broke`,
    ].join("\r\n");
    const found = findLogErrors(log, []);
    expect(found).toHaveLength(2);
    expect(found[0]).toContain("failed");
    expect(found[1]).toContain("boom");
  });

  it("does not count the name of a temp folder", () => {
    const log = `${at} [error] git failed in /tmp/tulis-testkit-1/repo`;
    expect(findLogErrors(log, ["/tmp/tulis-testkit-1/repo"])).toEqual([]);
    expect(findLogErrors(log, [])).toHaveLength(1);
  });

  it("ignores warnings and other extensions", () => {
    const log = `${at} [warning] tulis\n${at} [error] another extension`;
    expect(findLogErrors(log, [])).toEqual([]);
  });
});

const passed = WINDOW_CHECKS.map((name) => ({ name, ok: true, detail: "" }));
const whole = {
  done: true,
  vscode: "1.0.0",
  node: "22.0.0",
  trusted: false,
  checks: passed,
};

describe("the result file", () => {
  it("passes when every check is there and passed", () => {
    const rows = windowRows(parseReport(JSON.stringify(whole)));
    expect(rows).toHaveLength(WINDOW_CHECKS.length + 1);
    expect(exitCodeFor(rows)).toBe(0);
  });

  it.each([
    ["is missing", undefined],
    ["is cut short", JSON.stringify(whole).slice(0, -5)],
    ["is empty", ""],
    ["is not a result", "[]"],
    ["has a broken row", JSON.stringify({ ...whole, checks: [{}] })],
    ["was never finished", JSON.stringify({ ...whole, done: false })],
    ["lacks a check", JSON.stringify({ ...whole, checks: passed.slice(1) })],
    ["has no checks", JSON.stringify({ ...whole, checks: [] })],
    [
      "has a failed check",
      JSON.stringify({
        ...whole,
        checks: [...passed, { ...passed[0], ok: false }],
      }),
    ],
  ])("fails when it %s", (_why, text) => {
    const report = text === undefined ? undefined : parseReport(text);
    expect(exitCodeFor(windowRows(report))).toBe(1);
  });

  it("fails when there are no rows at all", () => {
    expect(exitCodeFor([])).toBe(1);
  });
});

describe("the table", () => {
  it("lines up names and keeps each result on one line", () => {
    expect(
      renderTable([
        { name: "Short", ok: true, detail: "" },
        { name: "Much longer", ok: false, detail: "two\r\nlines\u001b[31m" },
      ]),
    ).toBe("Short        pass\nMuch longer  FAIL  two lines [31m");
  });

  it("cuts a very long detail", () => {
    expect(oneLine("x".repeat(500))).toHaveLength(200);
  });
});
