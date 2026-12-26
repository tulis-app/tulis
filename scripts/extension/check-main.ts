// Opens a real VS Code window with an empty throwaway profile on a small
// sample docs repo, once untrusted and once trusted, and checks that the built
// extension loads and works.
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { build, type Plugin } from "esbuild";
import { bundleExtension, REPO_ROOT } from "./bundle.ts";
import {
  canKeepApart,
  exitCodeFor,
  findVsCode,
  launchArgs,
  launchEnv,
  oneLine,
  parseReport,
  productFile,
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
  runProgram,
  writeTimedStarter,
} from "./check-run.ts";
import type { WindowSettings } from "./check-window.ts";

/** For each of the two windows. */
const LIMIT_MS = 180_000;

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

/** Commits the sample pages and returns how many there are. */
async function addSamplePages(repo: TestRepo): Promise<number> {
  // Sentence case headings, steps that end with a period, and "email" on all
  // but two pages: clear habits and a weaker one for Validate to find.
  const page = (title: string, word: string): string =>
    `# ${title}\n\n## Before you begin\n\nCheck your ${word} first.\n\n1. Open the menu.\n2. Click the button.\n`;
  const files: Record<string, string> = {
    "docs/guide.mdx": page("Set up the guide", "email"),
  };
  for (let i = 1; i <= 9; i += 1) {
    files[`docs/page-${String(i)}.md`] = page(
      `Set up page ${String(i)}`,
      i <= 2 ? "e-mail" : "email",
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
}

/**
 * Opens one window, with its own throwaway folders and sample repo, and
 * prints what came of it.
 */
async function checkWindow(options: WindowRun): Promise<Row[]> {
  const { program, trust, keep, stopped } = options;
  const limit = AbortSignal.timeout(LIMIT_MS);
  const signal = AbortSignal.any([stopped, limit]);
  // A short name: macOS limits how long a socket path inside it can be.
  const temp = realpathSync.native(await mkdtemp(join(tmpdir(), "tc-")));
  let repo: TestRepo | undefined;
  let noMain: TestRepo | undefined;
  try {
    repo = await createTestRepo();
    const pages = await addSamplePages(repo);
    noMain = await createTestRepo({ branch: "trunk" });
    await noMain.commit({ message: "Add docs", files: { "a.md": "# A\n" } });
    const notRepo = join(temp, "plain");
    await mkdir(notRepo);
    // The names VS Code itself uses inside a portable folder.
    const userData = join(temp, "user-data");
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
    const tests = await packChecks(temp, settings);
    await mkdir(join(userData, "User"), { recursive: true });
    // When this folder is there, VS Code keeps its temp files in it.
    await mkdir(join(temp, "tmp"));
    await writeFile(
      join(userData, "User", "settings.json"),
      JSON.stringify(PROFILE_SETTINGS, null, 2),
    );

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
      }),
      env: launchEnv(process.env, temp),
      signal,
    });
    const text = await readSmallFile(settings.resultFile);
    const report = text === undefined ? undefined : parseReport(text);
    const rows = [
      ...windowRows(report, trust),
      closed,
      checkKeptApart(temp),
      await checkLogs(userData, [
        temp,
        repo.dir,
        basename(join(repo.dir, "..")),
      ]),
    ];

    console.log(`\n${WINDOW_HEADINGS[trust]}\n${renderTable(rows)}`);
    if (report !== undefined) {
      console.log(
        `VS Code ${oneLine(report.vscode)}, Node ${oneLine(report.node)}, ` +
          `sample folder trusted: ${report.trusted ? "yes" : "no"}`,
      );
    }
    return rows;
  } finally {
    if (keep) {
      console.log(`Kept: ${temp}`);
      if (repo !== undefined) console.log(`Kept: ${repo.dir}`);
    } else {
      try {
        noMain?.cleanup();
        repo?.cleanup();
      } finally {
        await rm(temp, { recursive: true, force: true, maxRetries: 10 });
      }
    }
  }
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
    const untrusted = await checkWindow({ ...shared, trust: "untrusted" });
    const trusted = await checkWindow({ ...shared, trust: "trusted" });
    return exitCodeFor([...untrusted, ...trusted]);
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
    process.off("SIGHUP", interrupt);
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
  !canKeepApart(
    process.platform,
    await readSmallFile(productFile(realpathSync(program), process.platform)),
  )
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
