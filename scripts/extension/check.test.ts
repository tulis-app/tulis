import { readFileSync } from "node:fs";
import { join, win32 } from "node:path";
import { describe, expect, it } from "vitest";
import {
  APPLIED,
  canKeepApart,
  cleanEnv,
  CLICK_CHECKS,
  CLICK_FIXED_TEXT,
  CLICK_TEXT,
  clickRows,
  judgeApplied,
  judgeHighlight,
  judgeListed,
  judgeUndone,
  judgeWent,
  parseClickState,
  type Mark,
  COMMANDS,
  DRIFT_FLAGS,
  DRIFT_TEXT,
  exitCodeFor,
  findLogErrors,
  findVsCode,
  FIX_FLAGS,
  FIX_TEXT,
  judgeActions,
  judgeCache,
  judgeFolders,
  judgeProblems,
  judgeReport,
  judgeTerm,
  judgeWholePage,
  REPORT_TITLE,
  judgeFix,
  judgeHovers,
  judgeMoves,
  judgePanel,
  judgeQuiet,
  fixCounts,
  judgeCounted,
  judgeDiscard,
  judgeReview,
  judgeUndo,
  REVIEW_TEXT,
  MOVES,
  tulisHover,
  judgeClean,
  judgeDrift,
  judgeEvidence,
  judgeGivenPage,
  judgeLearned,
  judgeNothingRan,
  judgeSaved,
  judgeValidateBeforeTrust,
  parseFlags,
  launchArgs,
  learnedLine,
  launchEnv,
  oneLine,
  parseReport,
  PAUSED_LINE,
  renameCommands,
  findProductFile,
  inLineEndings,
  windowsStopCommand,
  PROFILE_SETTINGS,
  renderTable,
  WINDOW_CHECKS,
  windowRows,
  type Validation,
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
  const paths = {
    extension: "/r/ext",
    tests: "/t/window.cjs",
    userData: "/t/u",
    extensions: "/t/e",
    sharedData: "/t/s",
    agentPlugins: "/t/a",
    folder: "/t/repo",
  };
  const args = launchArgs({ ...paths, trust: "untrusted" });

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

  it("turns workspace trust off for the trusted run only", () => {
    expect(args).not.toContain("--disable-workspace-trust");
    const trusted = launchArgs({ ...paths, trust: "trusted" });
    expect(trusted).toEqual([
      ...args.slice(0, -1),
      "--disable-workspace-trust",
      "/t/repo",
    ]);
  });

  it("asks for DevTools on file descriptors, never on a port", () => {
    expect(args).not.toContain("--remote-debugging-pipe");
    for (const trust of ["untrusted", "trusted"] as const) {
      const piped = launchArgs({ ...paths, trust, pipe: true });
      expect(piped).toContain("--remote-debugging-pipe");
      expect(piped.join(" ")).not.toMatch(/debugging-port|inspect/);
      expect(piped.at(-1)).toBe("/t/repo");
    }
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
    expect(canKeepApart("darwin", product, {})).toBe(true);
    expect(canKeepApart("linux", product, {})).toBe(true);
  });

  const github = {
    GITHUB_ACTIONS: "true",
    RUNNER_ENVIRONMENT: "github-hosted",
  };

  it("allows Windows on GitHub's own machines", () => {
    expect(canKeepApart("win32", product, github)).toBe(true);
  });

  it.each([
    ["neither setting", {}],
    ["GITHUB_ACTIONS alone", { GITHUB_ACTIONS: "true" }],
    ["RUNNER_ENVIRONMENT alone", { RUNNER_ENVIRONMENT: "github-hosted" }],
    ["GITHUB_ACTIONS as TRUE", { ...github, GITHUB_ACTIONS: "TRUE" }],
    ["GITHUB_ACTIONS as 1", { ...github, GITHUB_ACTIONS: "1" }],
    ["GITHUB_ACTIONS empty", { ...github, GITHUB_ACTIONS: "" }],
    ["a space after true", { ...github, GITHUB_ACTIONS: "true " }],
    ["a person's own runner", { ...github, RUNNER_ENVIRONMENT: "self-hosted" }],
    [
      "RUNNER_ENVIRONMENT in another case",
      { ...github, RUNNER_ENVIRONMENT: "GitHub-Hosted" },
    ],
    ["RUNNER_ENVIRONMENT empty", { ...github, RUNNER_ENVIRONMENT: "" }],
  ])("refuses Windows with %s", (_name, env) => {
    expect(canKeepApart("win32", product, env)).toBe(false);
  });

  it.each([
    ["a build that ignores the portable folder", "linux", installed],
    ["one on GitHub's Windows machines", "win32", installed],
    ["a program with no product file", "darwin", undefined],
    ["no product file on GitHub's Windows machines", "win32", undefined],
    ["a product file that can't be read", "darwin", "{"],
    ["a product file of something else", "darwin", "{}"],
  ] as const)("refuses %s", (_name, platform, text) => {
    expect(canKeepApart(platform, text, github)).toBe(false);
  });
});

describe("findProductFile", () => {
  const none = () => [];
  const find = (program: string, platform: NodeJS.Platform) =>
    findProductFile({
      program,
      platform,
      foldersIn: none,
      exists: () => false,
    })?.replaceAll("\\", "/");

  it("looks next to the program on macOS and Linux", () => {
    expect(find(`${MAC}/Code`, "darwin")).toBe(
      "/Applications/Visual Studio Code.app/Contents/Resources/app/product.json",
    );
    expect(find("/usr/share/code/code", "linux")).toBe(
      "/usr/share/code/resources/app/product.json",
    );
  });

  const folder = "C:\\vscode";
  const fileIn = (...build: string[]): string =>
    win32.join(folder, ...build, "resources", "app", "product.json");

  /** On Windows, with these folders beside the program and these files. */
  const onWindows = (folders: readonly string[], files: readonly string[]) => {
    const looked: string[] = [];
    const found = findProductFile({
      program: win32.join(folder, "Code.exe"),
      platform: "win32",
      foldersIn: (asked) => {
        looked.push(asked);
        return folders;
      },
      exists: (path) => files.includes(path),
    });
    expect(looked).toEqual([folder]);
    return found;
  };

  it("finds it in the program's own folder", () => {
    expect(onWindows(["resources", "bin"], [fileIn()])).toBe(fileIn());
  });

  it.each(["5333c1dd67", "ABCDEF0123"])(
    "finds it in the build folder %s",
    (build) => {
      expect(onWindows(["bin", build], [fileIn(build)])).toBe(fileIn(build));
    },
  );

  it.each([
    [
      "the program's folder and a build's",
      ["5333c1dd67"],
      [[], ["5333c1dd67"]],
    ],
    [
      "two builds",
      ["5333c1dd67", "0123456789"],
      [["5333c1dd67"], ["0123456789"]],
    ],
  ])("chooses none of those in %s", (_name, folders, places) => {
    const files = places.map((build) => fileIn(...build));
    expect(onWindows(folders, files)).toBeUndefined();
  });

  it.each(["5333c1dd6", "5333c1dd678", "5333c1dd6g", "resources.old"])(
    "does not look in a folder named %s",
    (name) => {
      expect(onWindows([name], [fileIn(name)])).toBeUndefined();
    },
  );

  it("is nothing when there is no product file", () => {
    expect(onWindows(["5333c1dd67"], [])).toBeUndefined();
  });
});

describe("windowsStopCommand", () => {
  it.each(["SystemRoot", "SYSTEMROOT"])("finds Windows through %s", (name) => {
    expect(windowsStopCommand(42, { [name]: "D:\\Win" })).toEqual({
      file: "D:\\Win\\System32\\taskkill.exe",
      args: ["/PID", "42", "/T", "/F"],
    });
  });

  it.each([{}, { SystemRoot: "" }, { SystemRoot: "Windows" }])(
    "never takes a program from a relative place: %j",
    (env) => {
      expect(windowsStopCommand(1, env).file).toBe(
        "C:\\Windows\\System32\\taskkill.exe",
      );
    },
  );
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

const passedIn = (trust: "untrusted" | "trusted") =>
  WINDOW_CHECKS[trust].map((name) => ({ name, ok: true, detail: "" }));
const passed = passedIn("untrusted");
const whole = {
  done: true,
  vscode: "1.0.0",
  node: "22.0.0",
  trusted: false,
  checks: passed,
};

describe("the result file", () => {
  it.each([
    ["untrusted", false],
    ["trusted", true],
  ] as const)(
    "passes the %s run when every check is there and passed",
    (trust, trusted) => {
      const report = { ...whole, trusted, checks: passedIn(trust) };
      const rows = windowRows(parseReport(JSON.stringify(report)), trust);
      expect(rows).toHaveLength(WINDOW_CHECKS[trust].length + 2);
      expect(exitCodeFor(rows)).toBe(0);
    },
  );

  it.each([
    ["untrusted", true],
    ["trusted", false],
  ] as const)(
    "fails the %s run when the folder's trust is the other way",
    (trust, trusted) => {
      const report = { ...whole, trusted, checks: passedIn(trust) };
      const rows = windowRows(parseReport(JSON.stringify(report)), trust);
      expect(rows.filter((row) => !row.ok).map((row) => row.name)).toEqual([
        `VS Code says the folder is ${trust}`,
      ]);
    },
  );

  it("asks each run for its own checks", () => {
    const rows = windowRows(parseReport(JSON.stringify(whole)), "trusted");
    expect(rows.filter((row) => !row.ok).map((row) => row.name)).toEqual([
      "Learns from the sample pages",
      "Validate finds the drift",
      "Validate checks the page it is given",
      "Validate leaves other pages alone",
      "Hover says what each flag is",
      "Quick fixes are offered where there is a fix",
      "Next and previous move between flags",
      "Evidence shows examples from the docs",
      "A fix is checked again, and undone",
      "Review all fixes puts in the ticked ones",
      "One undo takes the reviewed set back",
      "Discarding the review changes nothing",
      "Reviewed fixes are counted",
      "Dismissals and answers are saved",
      "A chosen term turns the flag round",
      "A folder that can't be checked says why",
      "The report page opens and answers",
      "The Problems panel lists the flags when asked",
      "The whole page is flagged when asked",
      "The cache is cleared and rebuilt",
      "Engine indexes the sample pages",
      "VS Code says the folder is trusted",
      "Window finished its checks",
    ]);
    expect(WINDOW_CHECKS.untrusted).not.toContain(
      "Engine indexes the sample pages",
    );
    expect(WINDOW_CHECKS.untrusted).not.toContain(
      "Dismissals and answers are saved",
    );
  });

  it("times the start after everything else in both runs", () => {
    for (const names of Object.values(WINDOW_CHECKS)) {
      expect(names.at(-1)).toBe("Starts within 200 ms");
    }
  });

  it("fails when the start was timed before the other checks", () => {
    const checks = [...passed.slice(-1), ...passed.slice(0, -1)];
    const report = parseReport(JSON.stringify({ ...whole, checks }));
    const rows = windowRows(report, "untrusted");
    expect(rows.filter((row) => !row.ok).map((row) => row.name)).toEqual([
      "Window finished its checks",
    ]);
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
        checks: [{ ...passed[0], ok: false }, ...passed.slice(1)],
      }),
    ],
  ])("fails when it %s", (_why, text) => {
    const report = text === undefined ? undefined : parseReport(text);
    expect(exitCodeFor(windowRows(report, "untrusted"))).toBe(1);
  });

  it("fails when there are no rows at all", () => {
    expect(exitCodeFor([])).toBe(1);
  });
});

const entry = (text: string): string =>
  `2026-01-01 10:00:00.000 [info] ${text}`;

describe("the line saying what was learned", () => {
  const line = entry("repo: learned from 6 docs in 1.2 s.");

  it("is found for the right number of docs", () => {
    const log = [entry("Tulis 0.0.0 started"), line, ""].join("\r\n");
    expect(learnedLine(log, 6)).toBe(line);
    expect(judgeLearned(log, 6)).toEqual({ ok: true, detail: line });
  });

  it.each([
    ["another number", entry("repo: learned from 16 docs in 1.2 s.")],
    ["a failure", entry("repo: couldn't find the main branch.")],
    [
      "a failure in a folder named like it",
      entry("x: learned from 6 docs in 1.2 s.: couldn't find the main branch."),
    ],
    ["nothing", ""],
  ])("is not found in a log with %s", (_why, log) => {
    expect(learnedLine(log, 6)).toBeUndefined();
    expect(judgeLearned(log, 6).ok).toBe(false);
  });

  it("shows how the log ends when it is missing", () => {
    const log = `${entry("one")}\n${entry("repo: not a git repo")}\n`;
    expect(judgeLearned(log, 6).detail).toContain("repo: not a git repo");
    expect(judgeLearned(undefined, 6).detail).toContain("not found");
  });
});

describe("nothing runs before trust", () => {
  const paused = entry(PAUSED_LINE);
  const quiet = { trusted: false, hasIndexFolder: false, log: paused };

  it("passes when Tulis only said it was paused", () => {
    expect(judgeNothingRan(quiet)).toEqual({ ok: true, detail: "" });
  });

  it.each([
    ["the folder is trusted", { trusted: true }, "trusted"],
    ["an index was saved", { hasIndexFolder: true }, ".git/tulis"],
    ["there is no log", { log: undefined }, "not found"],
    ["there is no paused line", { log: entry("started") }, "paused line"],
    [
      "docs were learned from",
      { log: `${paused}\n${entry("repo: learned from 6 docs in 1.0 s.")}` },
      "learned",
    ],
  ])("fails when %s", (_why, change, said) => {
    const result = judgeNothingRan({ ...quiet, ...change });
    expect(result.ok).toBe(false);
    expect(result.detail).toContain(said);
  });
});

describe("the flag panel", () => {
  it("passes only when Show Flags answers true", () => {
    expect(judgePanel(true)).toEqual({ ok: true, detail: "" });
    for (const answer of [false, undefined, "true"]) {
      expect(judgePanel(answer).ok).toBe(false);
    }
  });
});

describe("the timed copy's command names", () => {
  const showLog = 'registerCommand("tulis.showLog", show);';
  const validate = 'registerCommand("tulis.validate", run);';
  const others = COMMANDS.slice(2)
    .map((command) => `registerCommand("${command}", run);`)
    .join("\n");
  const item = 'item.command = "tulis.validate";';

  it("are all changed, everywhere, and nothing else is", () => {
    const starter = `a("tulis.driftBorder");\n${showLog}\n${validate}\n${item}\n${others}`;
    expect(renameCommands(starter)).toBe(
      `a("tulis.driftBorder");\nregisterCommand("tulis.showLogTimed", show);\nregisterCommand("tulis.validateTimed", run);\nitem.command = "tulis.validateTimed";\n${COMMANDS.slice(
        2,
      )
        .map((command) => `registerCommand("${command}Timed", run);`)
        .join("\n")}`,
    );
  });

  it.each([
    ["Show Log", validate, "tulis.showLog is not in the starter"],
    ["Validate", showLog, "tulis.validate is not in the starter"],
  ])("are refused without %s", (_name, starter, said) => {
    expect(() => renameCommands(starter)).toThrow(said);
  });

  it("include the view, which can be given a provider once only", () => {
    const view = 'register("tulis.flags", provider);';
    const focus = 'run("tulis.flags.focus");';
    const starter = `${showLog}\n${validate}\n${others}\n${view}\n${focus}`;
    const renamed = renameCommands(starter);
    expect(renamed).toContain('register("tulis.flagsTimed", provider);');
    expect(renamed).toContain(focus);
  });

  it("are the manifest's commands, and the one a quick fix runs", () => {
    const manifest: unknown = JSON.parse(
      readFileSync(
        new URL("../../packages/vscode/package.json", import.meta.url),
        "utf8",
      ),
    );
    expect(manifest).toMatchObject({
      contributes: {
        commands: COMMANDS.filter(
          (command) =>
            command !== "tulis.recheckAfterFix" &&
            command !== "tulis.showEvidence",
        ).map((command) => ({ command })),
      },
    });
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

const drift: Validation = { found: DRIFT_FLAGS, ms: 312.4 };
const nothing: Validation = { found: undefined, ms: 1 };
const none: Validation = { found: [], ms: 40 };

describe("the flags Validate returns", () => {
  const flag = {
    level: "hint",
    start: { line: 1, character: 2 },
    end: { line: 1, character: 5 },
  };

  it("are read from a list", () => {
    expect(parseFlags([flag])).toEqual([flag]);
    expect(parseFlags([])).toEqual([]);
  });

  it.each([
    ["nothing", undefined],
    ["an object", {}],
    ["a flag with no level", [{ ...flag, level: undefined }]],
    ["a flag with no start", [{ ...flag, start: undefined }]],
    ["a flag with half an end", [{ ...flag, end: { line: 1 } }]],
  ])("are not read from %s", (_why, value) => {
    expect(parseFlags(value)).toBeUndefined();
  });

  it("are expected under the drifting words of the typed text", () => {
    for (const { words } of DRIFT_FLAGS) expect(DRIFT_TEXT).toContain(words);
    expect(DRIFT_FLAGS.map(({ level }) => level)).toEqual(["strong", "hint"]);
  });
});

/** Each way the answer can differ from the two expected flags. */
const wrongAnswers: [string, Validation["found"]][] = [
  ["nothing", undefined],
  ["no flags", []],
  ["one flag short", DRIFT_FLAGS.slice(1)],
  ["another level", DRIFT_FLAGS.map((flag) => ({ ...flag, level: "hint" }))],
  ["other words", DRIFT_FLAGS.map((flag) => ({ ...flag, words: "Team" }))],
  ["a flag too many", [...DRIFT_FLAGS, ...DRIFT_FLAGS.slice(1)]],
];

describe("finding the drift", () => {
  const facts = {
    pageWasActive: true,
    first: drift,
    second: { ...drift, ms: 98.6 },
    savedText: "",
  };

  it("passes with the count and both times", () => {
    expect(judgeDrift(facts)).toEqual({
      ok: true,
      detail: "2 flags (1 strong, 1 hint), first Validate 312 ms, second 99 ms",
    });
  });

  it.each(wrongAnswers)("fails when either run found %s", (_why, found) => {
    const wrong = { found, ms: 1 };
    expect(judgeDrift({ ...facts, first: wrong }).ok).toBe(false);
    expect(judgeDrift({ ...facts, second: wrong }).ok).toBe(false);
  });

  it("fails when the typed text was saved", () => {
    const result = judgeDrift({ ...facts, savedText: DRIFT_TEXT });
    expect(result).toEqual({
      ok: false,
      detail: "The file on disk holds the typed text.",
    });
  });

  it("fails when another page was the active one", () => {
    const result = judgeDrift({ ...facts, pageWasActive: false });
    expect(result).toEqual({
      ok: false,
      detail: "The typed page was not the active one.",
    });
  });

  it("says what was found instead", () => {
    const first = { found: DRIFT_FLAGS.slice(1), ms: 1 };
    expect(judgeDrift({ ...facts, first, second: nothing }).detail).toBe(
      'First: hint "e-mail". Second: nothing checked.',
    );
  });
});

describe("checking the page that was given", () => {
  const facts = { anotherWasActive: true, validation: drift };

  it("passes when the drift was found in the page that was not active", () => {
    expect(judgeGivenPage(facts)).toEqual({
      ok: true,
      detail: "2 flags, 312 ms",
    });
  });

  it("fails when no other page was active, which would prove nothing", () => {
    const result = judgeGivenPage({ ...facts, anotherWasActive: false });
    expect(result.ok).toBe(false);
  });

  it.each(wrongAnswers)("fails when it found %s", (_why, found) => {
    const validation = { found, ms: 1 };
    expect(judgeGivenPage({ ...facts, validation }).ok).toBe(false);
  });
});

describe("leaving other pages alone", () => {
  it("passes only for a check that found nothing", () => {
    const judge = (validation: Validation) =>
      judgeClean({ pageWasActive: true, validation });
    expect(judge(none)).toEqual({ ok: true, detail: "no flags, 40 ms" });
    expect(judge(drift).ok).toBe(false);
    expect(judge(nothing)).toEqual({
      ok: false,
      detail: "Found: nothing checked.",
    });
  });

  it("fails when another page was the active one", () => {
    const result = judgeClean({ pageWasActive: false, validation: none });
    expect(result).toEqual({
      ok: false,
      detail: "The page to check was not the active one.",
    });
  });
});

describe("Validate before trust", () => {
  const quiet = {
    pageWasActive: true,
    result: undefined,
    hasIndexFolder: false,
    log: `${entry("Tulis 0.0.0 started")}\n${entry(PAUSED_LINE)}`,
  };

  it("passes when nothing came back and the worker was never asked", () => {
    expect(judgeValidateBeforeTrust(quiet)).toEqual({ ok: true, detail: "" });
  });

  it.each([
    ["no page was active", { pageWasActive: false }, "not the active one"],
    ["flags came back", { result: [] }, "returned a result"],
    ["an index was saved", { hasIndexFolder: true }, ".git/tulis"],
    ["there is no log", { log: undefined }, "not found"],
    ["docs were learned from", { log: "x: learned from 6 docs" }, "worker"],
    ["a page failed", { log: "x: couldn't check a page." }, "worker"],
    ["the worker crashed", { log: "The background worker stopped." }, "worker"],
  ])("fails when %s", (_why, change, said) => {
    const result = judgeValidateBeforeTrust({ ...quiet, ...change });
    expect(result.ok).toBe(false);
    expect(result.detail).toContain(said);
  });
});

/** A hover as Tulis writes one, with its marks as numbered entities. */
function hoverFor(lines: readonly string[]): string {
  return lines.join("  \n").replaceAll('"', "&#34;").replaceAll("-", "&#45;");
}

const LINK = "[Show evidence](command:tulis.showEvidence?%5B%22a-b%22%2C0%5D)";

const goodHovers = FIX_FLAGS.map(({ hover }) => [
  "Another extension's hover",
  `${hoverFor(hover)}  \n${LINK}`,
]);

describe("the hovers over the flags", () => {
  it("are told apart and read as a writer sees them", () => {
    expect(tulisHover("**bold** words")).toBeUndefined();
    expect(tulisHover("**Coffee** \u00b7 Strong and dark")).toBeUndefined();
    expect(tulisHover(goodHovers[1]?.[1] ?? "")).toContain(
      'You wrote: "e-mail"',
    );
    expect(judgeHovers(goodHovers)).toEqual({ ok: true, detail: "" });
  });

  const [first = [], second = [], third = []] = goodHovers;
  const noFix = `${hoverFor([...(FIX_FLAGS[1]?.hover ?? []), "No automatic fix"])}  \n${LINK}`;

  it.each([
    ["one is missing", [first, second, []]],
    ["two are Tulis's", [[...first, ...first], second, third]],
    ["one says another thing", [first, third, third]],
    ["a fixable flag says it has no fix", [first, [noFix], third]],
    [
      "one has no link to its evidence",
      [first, [hoverFor(FIX_FLAGS[1]?.hover ?? [])], third],
    ],
  ])("fails when %s", (_why, hovers) => {
    expect(judgeHovers(hovers).ok).toBe(false);
  });
});

describe("the quick fixes offered", () => {
  const fixes = FIX_FLAGS.flatMap(({ fix }) =>
    fix === undefined ? [] : [fix],
  );
  const good = {
    onFlags: FIX_FLAGS.map(({ fix }) =>
      fix === undefined ? ["Other"] : [fix, "Other"],
    ),
    onPage: ["Other", ...fixes],
  };

  it("passes on exactly the expected ones, whatever others are there", () => {
    expect(judgeActions(good)).toEqual({ ok: true, detail: "" });
  });

  it.each([
    ["none are offered", { onPage: [], onFlags: [[], [], []] }],
    [
      "the flag with no fix gets one",
      { onFlags: [fixes, ...good.onFlags.slice(1)] },
    ],
    ["the page has one more", { onPage: [...fixes, "Tulis: more"] }],
  ])("fails when %s", (_why, change) => {
    expect(judgeActions({ ...good, ...change }).ok).toBe(false);
  });
});

describe("moving between flags", () => {
  const places = MOVES.map(
    ([, flag]) => FIX_FLAGS[flag]?.start ?? { line: -1, character: -1 },
  );

  it("passes only on the expected places, in order", () => {
    expect(judgeMoves(places)).toEqual({ ok: true, detail: "" });
    expect(judgeMoves(places.slice(1)).ok).toBe(false);
    expect(judgeMoves([...places].reverse()).ok).toBe(false);
    expect(judgeMoves([]).ok).toBe(false);
  });
});

describe("a fix and its undo", () => {
  const good = {
    fixed: FIX_TEXT.replace(APPLIED.before, APPLIED.after),
    undone: FIX_TEXT,
    eol: "\n",
    flaggedAfterFix: false,
    flaggedAfterUndo: true,
    rechecked: 2,
  };

  it("passes when all of it happened", () => {
    expect(judgeFix(good)).toEqual({ ok: true, detail: "" });
  });

  const crlf = (text: string): string => inLineEndings(text, "\r\n");
  const onCrlf = {
    ...good,
    fixed: crlf(good.fixed),
    undone: crlf(good.undone),
    eol: "\r\n",
  };

  it("passes on a page with CRLF line endings", () => {
    expect(judgeFix(onCrlf)).toEqual({ ok: true, detail: "" });
  });

  it.each([
    ["the fixed page is mixed", { fixed: onCrlf.fixed.replace("\r\n", "\n") }],
    [
      "the undone page is mixed",
      { undone: onCrlf.undone.replace("\r\n", "\n") },
    ],
    ["the fixed page has other endings", { fixed: good.fixed }],
  ])("fails on a CRLF page when %s", (_why, change) => {
    expect(judgeFix({ ...onCrlf, ...change }).ok).toBe(false);
  });

  it.each([
    ["the text did not change", { fixed: FIX_TEXT }],
    ["there was no new check", { rechecked: undefined }],
    ["the new check found too much", { rechecked: 3 }],
    ["the flag stayed", { flaggedAfterFix: true }],
    ["the undo left the fix", { undone: good.fixed }],
    ["the flag did not come back", { flaggedAfterUndo: false }],
  ])("fails when %s", (_why, change) => {
    expect(judgeFix({ ...good, ...change }).ok).toBe(false);
  });
});

describe("quiet before trust", () => {
  const quiet = {
    pageWasActive: true,
    hovers: ["Another extension's hover"],
    titles: ["Other"],
    cursorMoved: false,
    evidence: undefined,
  };

  it("passes when only others answered and the cursor stayed", () => {
    expect(judgeQuiet(quiet)).toEqual({ ok: true, detail: "" });
  });

  it.each([
    ["no page was active", { pageWasActive: false }],
    ["Tulis showed a hover", { hovers: goodHovers[0] ?? [] }],
    ["Tulis offered a fix", { titles: ["Tulis: change"] }],
    ["the cursor moved", { cursorMoved: true }],
    ["the hover's command answered", { evidence: {} }],
  ])("fails when %s", (_why, change) => {
    expect(judgeQuiet({ ...quiet, ...change }).ok).toBe(false);
  });
});

describe("the evidence of a flag", () => {
  const lineOf = (folder: string, name: string, line: number) =>
    folder === "docs" && name === "page-3.md" && line === 5
      ? "Check your email first."
      : undefined;
  const example = {
    place: "page-3.md:5",
    folder: "docs",
    text: "Check your email first.",
  };
  const answer = (parts: object = {}) => ({
    apply: "Apply",
    counts: { rows: [{ label: '"email"', text: "8 docs" }] },
    examples: { lines: [example] },
    ...parts,
  });

  it("passes on counts, a real example and the button", () => {
    expect(judgeEvidence(answer(), lineOf)).toEqual({
      ok: true,
      detail: "1 examples",
    });
  });

  const lines = (change: object) => ({
    examples: { lines: [example, { ...example, ...change }] },
  });

  it.each<[string, unknown]>([
    ["there is no answer", undefined],
    ["there are no counts", answer({ counts: { rows: [] } })],
    [
      "the counts are another flag's",
      answer({ counts: { rows: [{ label: "Period", text: "8 docs" }] } }),
    ],
    ["there are no examples", answer({ examples: { lines: [] } })],
    ["there is no button", answer({ apply: undefined })],
    ["a line is not there", answer(lines({ place: "page-3.md:4" }))],
    ["a page is not there", answer(lines({ place: "page-99.md:5" }))],
    ["a text is not on its line", answer(lines({ text: "Other words." }))],
    ["a text is empty", answer(lines({ text: "" }))],
  ])("fails when %s", (_why, given) => {
    expect(judgeEvidence(given, lineOf).ok).toBe(false);
  });
});

describe("the saved dismissal and answer", () => {
  const facts = {
    check: "term.email",
    words: ["press", "tap"],
    dismissed: { kind: "saved" },
    answered: { kind: "saved" },
    decisions: "- check: term.email\n",
    variants: "variants: [press, tap]\n",
  };

  it("pass when both files hold them", () => {
    expect(judgeSaved(facts)).toEqual({ ok: true, detail: "" });
  });

  it.each([
    [{ check: undefined }, "No flag"],
    [{ dismissed: { kind: "refused" } }, "refused"],
    [{ decisions: "" }, ".tulis/decisions"],
    [{ words: [] }, "No word pair"],
    [{ answered: undefined }, "The answer gave"],
    [{ variants: "variants: [press]" }, ".tulis/variants.yaml"],
  ])("fail with %j", (changed, said) => {
    const judged = judgeSaved({ ...facts, ...changed });
    expect(judged.ok).toBe(false);
    expect(judged.detail).toContain(said);
  });
});

describe("the reviewed set of fixes", () => {
  const ticked = REVIEW_TEXT.replace("e-mail", "email").replace(
    "Click the button",
    "Click the button.",
  );

  it("passes when the page holds the ticked fixes only", () => {
    expect(judgeReview(true, ticked, "\n")).toEqual({ ok: true, detail: "" });
  });

  it.each([
    ["nothing went in", REVIEW_TEXT, "it holds none"],
    [
      "the unticked one went in too",
      ticked.replace("Open the menu", "Open the menu."),
      "it holds 1, 2, 3",
    ],
    ["something else changed", `${ticked}x`, "something else changed"],
  ])("fails when %s, without the page's words", (_why, text, seen) => {
    expect(judgeReview(true, text, "\n")).toEqual({
      ok: false,
      detail: `The page should hold fixes 1, 3: ${seen}.`,
    });
  });

  it("passes on a page with CRLF line endings", () => {
    const text = inLineEndings(ticked, "\r\n");
    expect(judgeReview(true, text, "\r\n")).toEqual({ ok: true, detail: "" });
  });

  it.each([
    ["is mixed", inLineEndings(ticked, "\r\n").replace("\r\n", "\n")],
    ["has other line endings", ticked],
  ])("fails on a CRLF page that %s", (_why, text) => {
    expect(judgeReview(true, text, "\r\n").ok).toBe(false);
  });

  it("fails when the preview never showed", () => {
    expect(judgeReview(false, ticked, "\n").ok).toBe(false);
    expect(judgeDiscard({ opened: false, unchanged: true }).ok).toBe(false);
  });

  it("wants the old text and every flag back after an undo", () => {
    expect(judgeUndo({ restored: true, flagged: 3 }).ok).toBe(true);
    expect(judgeUndo({ restored: false, flagged: 3 }).ok).toBe(false);
    expect(judgeUndo({ restored: true, flagged: 2 }).detail).toBe(
      "2 of 3 flags came back.",
    );
  });

  it("wants a discard to leave the page alone", () => {
    expect(judgeDiscard({ opened: true, unchanged: true }).ok).toBe(true);
    expect(judgeDiscard({ opened: true, unchanged: false }).ok).toBe(false);
  });
});

describe("the counts of fixes", () => {
  const stats = JSON.stringify({
    fixPreviews: 2,
    fixesSaved: 3,
    checks: { "a.one": { fixed: 4 }, "a.two": { fixed: 1 } },
    teamGroups: { fixed: 2 },
  });

  it("are read from the stats file, the team's groups too", () => {
    expect(fixCounts(stats)).toEqual({ saved: 3, previews: 2, fixed: 7 });
  });

  it.each(["", "{", "null", "[]"])("are zero for the file %j", (text) => {
    expect(fixCounts(text)).toEqual({ saved: 0, previews: 0, fixed: 0 });
  });

  const before = { saved: 1, previews: 0, fixed: 1 };

  it("pass with one set of two fixes and one preview more", () => {
    const after = { saved: 2, previews: 1, fixed: 3 };
    expect(judgeCounted(before, after)).toEqual({ ok: true, detail: "" });
  });

  it.each([
    ["saved", { saved: 3, previews: 1, fixed: 3 }],
    ["previewed", { saved: 2, previews: 0, fixed: 3 }],
    ["fixed", { saved: 2, previews: 1, fixed: 4 }],
  ])("fail when another number is %s", (_what, after) => {
    expect(judgeCounted(before, after).ok).toBe(false);
  });
});

describe("judgeReport", () => {
  const facts = { answer: true, tabs: ["Other", REPORT_TITLE] };

  it("passes a page that showed a report under its title", () => {
    expect(judgeReport(facts)).toEqual({ ok: true, detail: "" });
  });

  it.each([{ answer: false }, { answer: undefined }, { tabs: ["Other"] }])(
    "fails %j",
    (changed) => {
      expect(judgeReport({ ...facts, ...changed }).ok).toBe(false);
    },
  );
});

describe("judgeProblems", () => {
  const place = (line: number) => ({ line, character: 0 });
  const range = (line: number) => ({
    start: place(line),
    end: place(line + 1),
  });
  const facts = {
    flags: [
      { level: "strong", ...range(1) },
      { level: "hint", ...range(3) },
    ],
    listed: [
      { ...range(3), severity: 2 },
      { ...range(1), severity: 2 },
    ],
    after: [],
  };

  it("passes the flags' places, all of one level, and none after", () => {
    expect(judgeProblems(facts)).toEqual({ ok: true, detail: "2 listed" });
  });

  it.each<[string, object]>([
    ["no flags", { flags: [], listed: [] }],
    ["nothing checked", { flags: undefined }],
    ["none listed", { listed: [] }],
    ["another place", { listed: [{ ...range(5), severity: 2 }] }],
    [
      "another level",
      {
        listed: [
          { ...range(1), severity: 2 },
          { ...range(3), severity: 3 },
        ],
      },
    ],
    ["some left after", { after: [{ ...range(1), severity: 2 }] }],
  ])("fails %s", (_name, changed) => {
    expect(judgeProblems({ ...facts, ...changed }).ok).toBe(false);
  });
});

describe("judgeWholePage", () => {
  it("passes more flags on the whole page", () => {
    expect(judgeWholePage({ changedOnly: 1, whole: 2 }).ok).toBe(true);
  });

  it.each([
    [1, 1],
    [2, 1],
    [0, 2],
    [undefined, 2],
    [1, undefined],
  ])("fails %s flags and then %s", (changedOnly, whole) => {
    expect(judgeWholePage({ changedOnly, whole }).ok).toBe(false);
  });
});

describe("judgeCache", () => {
  const facts = {
    cleared: true,
    rebuilt: true,
    left: ["stats.json"],
    back: ["cache", "stats.json"],
  };

  it("passes stats only, then a cache again", () => {
    expect(judgeCache(facts)).toEqual({ ok: true, detail: "" });
  });

  it.each<[string, object]>([
    ["clear saying no", { cleared: false }],
    ["rebuild saying nothing", { rebuilt: undefined }],
    ["the cache left", { left: ["cache", "stats.json"] }],
    ["the stats gone", { left: [] }],
    ["no cache after", { back: ["stats.json"] }],
  ])("fails %s", (_name, changed) => {
    expect(judgeCache({ ...facts, ...changed }).ok).toBe(false);
  });
});

describe("judgeTerm", () => {
  const facts = {
    before: ["e-mail"],
    chosen: ["email"],
    after: ["e-mail"],
    saved: { kind: "saved" },
    takenBack: { kind: "saved" },
    oldFile: "version: 1\n",
    newFile: "version: 1\n",
  };

  it("passes a flag that turns round and back", () => {
    expect(judgeTerm(facts)).toEqual({ ok: true, detail: "" });
  });

  it.each<[string, object]>([
    ["no flag before", { before: [] }],
    ["a choice refused", { saved: { kind: "refused" } }],
    ["a flag that stayed", { chosen: ["e-mail"] }],
    ["taking back refused", { takenBack: undefined }],
    ["no flag after", { after: ["email"] }],
    ["a changed file", { newFile: "version: 1\ngroups:\n" }],
  ])("fails %s", (_name, changed) => {
    expect(judgeTerm({ ...facts, ...changed }).ok).toBe(false);
  });
});

describe("judgeFolders", () => {
  const notRepo = { kind: "failed", problem: "not-a-repo" };
  const noMain = { kind: "failed", problem: "no-prod-branch" };

  it("passes the two problems", () => {
    expect(judgeFolders({ notRepo, noMain }).ok).toBe(true);
  });

  it.each([
    { notRepo: noMain },
    { noMain: notRepo },
    { notRepo: undefined },
    { noMain: { kind: "indexed" } },
  ])("fails %j", (changed) => {
    expect(judgeFolders({ notRepo, noMain, ...changed }).ok).toBe(false);
  });
});

const failedNames = (rows: readonly { name: string; ok: boolean }[]) =>
  rows.filter((row) => !row.ok).map((row) => row.name);

describe("the rows of the clicked window", () => {
  const reported = CLICK_CHECKS.map((name) => ({ name, ok: true, detail: "" }));

  it("has these rows, in this order", () => {
    expect(clickRows(reported).map((row) => row.name)).toEqual([
      "Clicking Validate draws a highlight",
      "The panel lists the flag",
      "Clicking the flag goes to its line",
      "Clicking Apply puts the fix in",
      "The undo key takes the fix back",
    ]);
    expect(exitCodeFor(clickRows(reported))).toBe(0);
  });

  it("fails each row that was not reported", () => {
    expect(failedNames(clickRows([]))).toEqual([...CLICK_CHECKS]);
    expect(failedNames(clickRows(reported.slice(1)))).toEqual([
      CLICK_CHECKS[0],
    ]);
  });

  it("keeps a failure as reported", () => {
    const failed = { name: CLICK_CHECKS[2], ok: false, detail: "why" };
    const rows = clickRows([
      ...reported.slice(0, 2),
      failed,
      ...reported.slice(3),
    ]);
    expect(rows[2]).toEqual(failed);
  });
});

describe("the clicked window's state", () => {
  const state = { vscode: "1.0.0", line: 4, text: "a", eol: "\r\n" };

  it("reads a whole state", () => {
    expect(parseClickState(JSON.stringify(state))).toEqual(state);
  });

  it.each([
    ["is cut short", JSON.stringify(state).slice(0, -2)],
    ["is not an object", "null"],
    ["has no line", JSON.stringify({ ...state, line: undefined })],
    ["has no text", JSON.stringify({ ...state, text: 1 })],
    ["has no line ending", JSON.stringify({ ...state, eol: undefined })],
    ["has another line ending", JSON.stringify({ ...state, eol: "\r" })],
    ["has no version", JSON.stringify({ ...state, vscode: undefined })],
  ])("is nothing when it %s", (_why, text) => {
    expect(parseClickState(text)).toBeUndefined();
  });
});

const word = { x: 100, y: 52, width: 40, height: 15 };
const mark: Mark = {
  x: 101,
  y: 50,
  width: 39,
  height: 19,
  background: "rgba(159, 176, 214, 0.2)",
};
const drawn = { marks: [mark], word };

describe("judgeHighlight", () => {
  const judge = (after: Partial<typeof drawn> | { word: undefined }) =>
    judgeHighlight({ before: [], after: { ...drawn, ...after } });

  it("passes a highlight drawn over the word", () => {
    expect(judge({})).toEqual({ ok: true, detail: "" });
    const solid = { ...mark, background: "rgb(1, 2, 3)" };
    expect(judge({ marks: [solid] }).ok).toBe(true);
  });

  it("fails when one was drawn before the click", () => {
    expect(judgeHighlight({ before: [mark], after: drawn })).toEqual({
      ok: false,
      detail: "A highlight was drawn before Validate was clicked.",
    });
  });

  it.each([
    ["there is none", { marks: [] }, "No highlight is drawn."],
    ["the word is gone", { word: undefined }, "not on the page"],
    ["it has no width", { marks: [{ ...mark, width: 0 }] }, "no size"],
    ["it has no height", { marks: [{ ...mark, height: 0 }] }, "no size"],
    [
      "it is see-through",
      { marks: [{ ...mark, background: "rgba(0, 0, 0, 0)" }] },
      "no background that can be seen",
    ],
    [
      "its colour is not one",
      { marks: [{ ...mark, background: "none" }] },
      "no background that can be seen",
    ],
    ["it starts elsewhere", { marks: [{ ...mark, x: 60 }] }, "not over"],
    ["it ends elsewhere", { marks: [{ ...mark, width: 80 }] }, "not over"],
    ["it is on another line", { marks: [{ ...mark, y: 68 }] }, "not over"],
    ["there is another one", { marks: [mark, { ...mark, y: 68 }] }, "not over"],
  ])("fails when %s", (_why, after, detail) => {
    const judgement = judge(after);
    expect(judgement.ok).toBe(false);
    expect(judgement.detail).toContain(detail);
  });
});

describe("judgeListed", () => {
  it("passes the one flag for the word", () => {
    expect(judgeListed(["Wording: e-mail"]).ok).toBe(true);
  });

  it.each([
    ["there is no panel", undefined, "not showing"],
    ["nothing is listed", [], "no flag"],
    ["two are listed", ["e-mail", "e-mail"], "2 flags"],
    ["it is about something else", ["Headings"], '"Headings"'],
  ])("fails when %s", (_why, flags, detail) => {
    const judgement = judgeListed(flags);
    expect(judgement.ok).toBe(false);
    expect(judgement.detail).toContain(detail);
  });
});

describe("judgeWent", () => {
  it("passes a move to the flag's line", () => {
    expect(judgeWent({ from: 0, to: 4 }).ok).toBe(true);
  });

  it.each([
    ["the cursor was there already", 4, 4, "before the click"],
    ["it did not move", 0, 0, "on line 1, not line 5"],
  ])("fails when %s", (_why, from, to, detail) => {
    const judgement = judgeWent({ from, to });
    expect(judgement.ok).toBe(false);
    expect(judgement.detail).toContain(detail);
  });
});

// The click page on each system, and one whose line endings were mixed up.
const CRLF = "\r\n";
const mixed = (text: string): string =>
  inLineEndings(text, CRLF).replace(CRLF, "\n");

describe("judgeApplied", () => {
  it.each(["\n", CRLF])(
    "passes the fixed page with %j, nothing drawn",
    (eol) => {
      const text = inLineEndings(CLICK_FIXED_TEXT, eol);
      expect(judgeApplied({ text, eol, marks: [] }).ok).toBe(true);
    },
  );

  it.each([
    ["the page is unchanged", CLICK_TEXT, "\n", [], "The page reads"],
    ["a highlight stays", CLICK_FIXED_TEXT, "\n", [mark], "still drawn"],
    ["the page is mixed", mixed(CLICK_FIXED_TEXT), CRLF, [], "The page reads"],
    ["a CRLF page lost them", CLICK_FIXED_TEXT, CRLF, [], "The page reads"],
  ])("fails when %s", (_why, text, eol, marks, detail) => {
    const judgement = judgeApplied({ text, eol, marks });
    expect(judgement.ok).toBe(false);
    expect(judgement.detail).toContain(detail);
  });
});

describe("judgeUndone", () => {
  const facts = { applied: true, text: CLICK_TEXT, eol: "\n", drawn };

  it.each(["\n", CRLF])(
    "passes the old page with %j and a highlight",
    (eol) => {
      const text = inLineEndings(CLICK_TEXT, eol);
      expect(judgeUndone({ ...facts, text, eol }).ok).toBe(true);
    },
  );

  it.each([
    ["no fix went in", { applied: false }, "no fix to take back"],
    ["the page stays fixed", { text: CLICK_FIXED_TEXT }, "The page reads"],
    [
      "the page is mixed",
      { text: mixed(CLICK_TEXT), eol: CRLF },
      "The page reads",
    ],
    ["a CRLF page lost them", { eol: CRLF }, "The page reads"],
    [
      "the highlight is not back",
      { drawn: { marks: [], word } },
      "No highlight",
    ],
  ])("fails when %s", (_why, change, detail) => {
    const judgement = judgeUndone({ ...facts, ...change });
    expect(judgement.ok).toBe(false);
    expect(judgement.detail).toContain(detail);
  });
});
