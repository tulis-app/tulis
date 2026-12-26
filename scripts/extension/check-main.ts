// Opens a real VS Code window with an empty throwaway profile on a small
// sample docs repo, once untrusted and once trusted, and checks that the built
// extension loads and works. A third window is used with real clicks.
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { build, type Plugin } from "esbuild";
import { bundleExtension, REPO_ROOT } from "./bundle.ts";
import type { ClickSettings } from "./check-click-window.ts";
import { driveClicks, type ClickResult } from "./check-clicks.ts";
import {
  canKeepApart,
  CLICK_HEADING,
  clickRows,
  exitCodeFor,
  findProductFile,
  findVsCode,
  launchArgs,
  launchEnv,
  oneLine,
  parseReport,
  PROFILE_SETTINGS,
  renderTable,
  WINDOW_HEADINGS,
  windowRows,
  type Row,
  type Trust,
} from "./check-parts.ts";
import {
  checkKeptApart,
  checkLogs,
  readSmallFile,
  type DebugPipe,
  runProgram,
  writeTimedStarter,
} from "./check-run.ts";
import type { WindowSettings } from "./check-window.ts";

/** For each of the windows. */
const LIMIT_MS = 180_000;

/** How long the clicked window waits to be told to close. */
const CLICK_WINDOW_MS = 150_000;

const EXTENSION = join(REPO_ROOT, "packages", "vscode");

const DIST = join(EXTENSION, "dist");

/** Points an import name at a built file, to be loaded when the check runs. */
function builtFile(name: string, file: string): Plugin {
  const url = pathToFileURL(file).href;
  return {
    name,
    setup(setup) {
      setup.onResolve({ filter: new RegExp(`^${name}$`) }, () => ({
        // The query gives a fresh copy that nothing has loaded yet.
        path: `${url}?check`,
        external: true,
      }));
    },
  };
}

async function packChecks(
  temp: string,
  settings: WindowSettings,
): Promise<string> {
  const shared = { bundle: true, platform: "node", target: "node22" } as const;
  await build({
    ...shared,
    format: "esm",
    entryPoints: [join(REPO_ROOT, "scripts", "extension", "check-worker.ts")],
    outfile: settings.workerFile,
    plugins: [
      builtFile("tulis:engine", join(DIST, "bundle", "engine", "index.js")),
    ],
    logLevel: "warning",
  });
  const tests = join(temp, "window.cjs");
  const timed = await writeTimedStarter(DIST, join(temp, "timed"));
  await build({
    ...shared,
    format: "cjs",
    entryPoints: [join(REPO_ROOT, "scripts", "extension", "check-window.ts")],
    outfile: tests,
    external: ["vscode"],
    define: { CHECK_SETTINGS: JSON.stringify(settings) },
    plugins: [builtFile("tulis:starter", timed)],
    logLevel: "warning",
  });
  return tests;
}

async function packClickChecks(
  temp: string,
  settings: ClickSettings,
): Promise<string> {
  const tests = join(temp, "click-window.cjs");
  await build({
    bundle: true,
    platform: "node",
    target: "node22",
    format: "cjs",
    entryPoints: [
      join(REPO_ROOT, "scripts", "extension", "check-click-window.ts"),
    ],
    outfile: tests,
    external: ["vscode"],
    define: { CHECK_SETTINGS: JSON.stringify(settings) },
    logLevel: "warning",
  });
  return tests;
}

/**
 * Commits the sample pages and returns how many there are. `hyphenated` of
 * them write "e-mail".
 */
async function addSamplePages(
  repo: TestRepo,
  hyphenated: number,
): Promise<number> {
  // Sentence case headings, steps that end with a period, and "email" on all
  // but a few pages: clear habits and a weaker one for Validate to find.
  const page = (title: string, word: string): string =>
    `# ${title}\n\n## Before you begin\n\nCheck your ${word} first.\n\n1. Open the menu.\n2. Click the button.\n`;
  const files: Record<string, string> = {
    "docs/guide.mdx": page("Set up the guide", "email"),
  };
  for (let i = 1; i <= 9; i += 1) {
    files[`docs/page-${String(i)}.md`] = page(
      `Set up page ${String(i)}`,
      i <= hyphenated ? "e-mail" : "email",
    );
  }
  // One word pair to ask about: two sentences that differ only by the word,
  // on two pages, so that they count as a habit.
  const words =
    "# Set up the words\n\n## Before you begin\n\nPress the big round button.\n\nTap the big round button.\n\nPress the small side handle.\n\nTap the small side handle.\n";
  files["docs/words-1.md"] = words;
  files["docs/words-2.md"] = words;
  // One page numbers its steps its own way, so the whole-page setting has
  // something to find on a line nobody changed.
  files["docs/changed-page.md"] =
    "# Set up the changed page\n\n## Before you begin\n\nCheck your email first.\n\n1. Open the menu.\n1. Click the button.\n";
  await repo.commit({ message: "Add docs", files });
  // A dismissal is saved under the writer's git name.
  await repo.git(["config", "user.name", "Sam Lee"]);
  return Object.keys(files).length;
}

interface WindowRun {
  readonly program: string;
  readonly trust: Trust;
  readonly keep: boolean;
  /** Fires when you stop the check. */
  readonly stopped: AbortSignal;
  /** How many of the sample pages write "e-mail". */
  readonly hyphenated: number;
}

/** The throwaway things one window is opened with. */
interface Throwaway {
  readonly temp: string;
  readonly repo: TestRepo;
  readonly pages: number;
  readonly userData: string;
  /** Fires when you stop the check, or this window's time is up. */
  readonly signal: AbortSignal;
  /** Has a repo made for this window removed with it. */
  readonly remove: (repo: TestRepo) => void;
}

/** What one kind of window runs, and how its result is read. */
interface WindowPlan {
  /** The packed file VS Code runs inside the window. */
  readonly tests: string;
  /** When set, the window is also driven from outside. */
  readonly pipe?: (pipe: DebugPipe, closed: AbortSignal) => void;
  /** Read once VS Code has closed. */
  readonly result: () => Promise<{
    readonly heading: string;
    readonly rows: readonly Row[];
    /** A line under the table. */
    readonly about: string | undefined;
  }>;
}

/**
 * Opens one window, with its own throwaway folders and sample repo, and
 * prints what came of it.
 */
async function inWindow(
  options: WindowRun,
  plan: (throwaway: Throwaway) => Promise<WindowPlan>,
): Promise<Row[]> {
  const { program, trust, keep, stopped, hyphenated } = options;
  const limit = AbortSignal.timeout(LIMIT_MS);
  const signal = AbortSignal.any([stopped, limit]);
  // A short name: macOS limits how long a socket path inside it can be.
  const temp = realpathSync.native(await mkdtemp(join(tmpdir(), "tc-")));
  let repo: TestRepo | undefined;
  const others: TestRepo[] = [];
  try {
    repo = await createTestRepo();
    const pages = await addSamplePages(repo, hyphenated);
    // The names VS Code itself uses inside a portable folder.
    const userData = join(temp, "user-data");
    const { tests, pipe, result } = await plan({
      temp,
      repo,
      pages,
      userData,
      signal,
      remove: (other) => others.push(other),
    });
    await mkdir(join(userData, "User"), { recursive: true });
    // When this folder is there, VS Code keeps its temp files in it.
    await mkdir(join(temp, "tmp"));
    await writeFile(
      join(userData, "User", "settings.json"),
      JSON.stringify(PROFILE_SETTINGS, null, 2),
    );

    const gone = new AbortController();
    const closed = await runProgram({
      program,
      args: launchArgs({
        extension: EXTENSION,
        tests,
        userData,
        extensions: join(temp, "extensions"),
        sharedData: join(temp, "shared-data"),
        agentPlugins: join(temp, "agent-plugins"),
        folder: repo.dir,
        trust,
        pipe: pipe !== undefined,
      }),
      env: launchEnv(process.env, temp),
      signal,
      ...(pipe === undefined
        ? {}
        : {
            pipe: (streams) => {
              pipe(streams, AbortSignal.any([signal, gone.signal]));
            },
          }),
    });
    gone.abort();
    const { heading, rows: found, about } = await result();
    const rows = [
      ...found,
      closed,
      checkKeptApart(temp),
      await checkLogs(userData, [
        temp,
        repo.dir,
        basename(join(repo.dir, "..")),
      ]),
    ];

    console.log(`\n${heading}\n${renderTable(rows)}`);
    if (about !== undefined) console.log(about);
    return rows;
  } finally {
    if (keep) {
      console.log(`Kept: ${temp}`);
      if (repo !== undefined) console.log(`Kept: ${repo.dir}`);
    } else {
      try {
        for (const other of others) other.cleanup();
        repo?.cleanup();
      } finally {
        await rm(temp, { recursive: true, force: true, maxRetries: 10 });
      }
    }
  }
}

function checkWindow(options: Shared, trust: Trust): Promise<Row[]> {
  // Two of the pages, so that there is also a weaker habit to find.
  const run: WindowRun = { ...options, trust, hyphenated: 2 };
  return inWindow(run, async (throwaway) => {
    const { temp, repo, pages, userData, remove } = throwaway;
    const noMain = await createTestRepo({ branch: "trunk" });
    remove(noMain);
    await noMain.commit({ message: "Add docs", files: { "a.md": "# A\n" } });
    const notRepo = join(temp, "plain");
    await mkdir(notRepo);
    const settings: WindowSettings = {
      resultFile: join(temp, "result.json"),
      workerFile: join(temp, "worker.mjs"),
      folder: repo.dir,
      pages,
      notRepo,
      noMain: noMain.dir,
      userData,
      trust,
    };
    return {
      tests: await packChecks(temp, settings),
      result: async () => {
        const text = await readSmallFile(settings.resultFile);
        const report = text === undefined ? undefined : parseReport(text);
        return {
          heading: WINDOW_HEADINGS[trust],
          rows: windowRows(report, trust),
          about:
            report === undefined
              ? undefined
              : `VS Code ${oneLine(report.vscode)}, Node ${oneLine(report.node)}, ` +
                `sample folder trusted: ${report.trusted ? "yes" : "no"}`,
        };
      },
    };
  });
}

type Shared = Omit<WindowRun, "trust" | "hyphenated">;

function checkClicks(options: Shared): Promise<Row[]> {
  // Validate is only offered in a trusted folder. With "email" on every page
  // it is a clear habit, which is drawn with a background.
  const run: WindowRun = { ...options, trust: "trusted", hyphenated: 0 };
  return inWindow(run, async ({ temp, repo }) => {
    const settings: ClickSettings = {
      folder: repo.dir,
      stateFile: join(temp, "state.json"),
      stopFile: join(temp, "stop"),
      limitMs: CLICK_WINDOW_MS,
    };
    let clicked: Promise<ClickResult> = Promise.resolve({
      rows: [],
      vscode: undefined,
    });
    return {
      tests: await packClickChecks(temp, settings),
      pipe: (pipe, signal) => {
        clicked = driveClicks({
          pipe,
          stateFile: settings.stateFile,
          stopFile: settings.stopFile,
          platform: process.platform,
          signal,
        });
      },
      result: async () => {
        const { rows, vscode } = await clicked;
        return {
          heading: CLICK_HEADING,
          rows: clickRows(rows),
          about:
            vscode === undefined ? undefined : `VS Code ${oneLine(vscode)}`,
        };
      },
    };
  });
}

async function check(program: string, keep: boolean): Promise<number> {
  const stopper = new AbortController();
  const interrupt = (): void => {
    stopper.abort();
  };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  process.on("SIGHUP", interrupt);
  try {
    await bundleExtension();
    const shared = { program, keep, stopped: stopper.signal };
    // One after the other: two windows at once would skew the start time.
    const untrusted = await checkWindow(shared, "untrusted");
    const trusted = await checkWindow(shared, "trusted");
    const clicked = await checkClicks(shared);
    return exitCodeFor([...untrusted, ...trusted, ...clicked]);
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
    process.off("SIGHUP", interrupt);
  }
}

function foldersIn(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
}

/** The text of the program's product file, when there is one to be read. */
async function readProduct(program: string): Promise<string | undefined> {
  try {
    const file = findProductFile({
      program: realpathSync(program),
      platform: process.platform,
      foldersIn,
      exists: existsSync,
    });
    return file === undefined ? undefined : await readSmallFile(file);
  } catch {
    return undefined;
  }
}

const program = findVsCode({
  platform: process.platform,
  env: process.env,
  exists: existsSync,
});
if (program === undefined) {
  console.error(
    "VS Code was not found. Set TULIS_VSCODE to the path of the program.",
  );
  process.exitCode = 2;
} else if (
  !canKeepApart(process.platform, await readProduct(program), process.env)
) {
  console.error(
    "This check can't be sure to leave your own VS Code settings alone here, so it did not start.",
  );
  process.exitCode = 2;
} else {
  try {
    process.exitCode = await check(program, process.argv.includes("--keep"));
  } catch (error) {
    console.error(`The check could not run: ${oneLine(String(error), 500)}`);
    process.exitCode = 1;
  }
}
