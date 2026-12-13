import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCli } from "@tulis/cli";
import { checkGate2 } from "./gate-check.ts";
import { prepareDemoRepo } from "./demo-repo.ts";
import type { GitRunner } from "../corpora/fetch-corpus.ts";

/** The part of a stream the demo uses: process.stdout and process.stderr fit. */
export interface DemoStream {
  write(text: string): unknown;
}

export interface DemoIo {
  readonly stdout: DemoStream;
  readonly stderr: DemoStream;
}

export interface RunDemoOptions {
  /** The Tulis repo root. */
  readonly repoRoot: string;
  readonly format: "text" | "json";
  readonly io: DemoIo;
  /** Default: `.cache/corpora/gitlab` under the repo root. */
  readonly corpusDir?: string;
  /** Default: `scripts/demo/demo-page.md`. */
  readonly pageText?: string;
  readonly runGit?: GitRunner;
}

const DEFAULT_PAGE_FILE = fileURLToPath(
  new URL("./demo-page.md", import.meta.url),
);

export const DEMO_USAGE = "Usage: pnpm demo [--format json]";

export function parseDemoArgs(
  args: readonly string[],
): { readonly format: "text" | "json" } | { readonly usage: string } {
  if (args.length === 0) {
    return { format: "text" };
  }
  if (args.length === 2 && args[0] === "--format" && args[1] === "json") {
    return { format: "json" };
  }
  return { usage: DEMO_USAGE };
}

function cliEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { PATH: process.env["PATH"] };
  const tulisGit = process.env["TULIS_GIT"];
  if (tulisGit !== undefined) {
    env["TULIS_GIT"] = tulisGit;
  }
  return env;
}

interface CliRun {
  readonly exitCode: number;
  readonly stdout: string;
}

/**
 * Runs `tulis check <page>` in the demo repo. `showStdout` and `showStderr`
 * pass the CLI's output straight through; otherwise it is captured or dropped.
 */
async function runCheck(
  cwd: string,
  page: string,
  extraArgs: string[],
  io: DemoIo,
  show: { readonly stdout: boolean; readonly stderr: boolean },
): Promise<CliRun> {
  let captured = "";
  const exitCode = await runCli(["check", page, ...extraArgs], {
    cwd,
    env: cliEnv(),
    stdout: {
      write: (text) => {
        captured += text;
        if (show.stdout) {
          io.stdout.write(text);
        }
      },
    },
    stderr: {
      write: (text) => {
        if (show.stderr) {
          io.stderr.write(text);
        }
      },
    },
    now: () => new Date(),
  });
  return { exitCode, stdout: captured };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // The text itself is never shown: it may hold doc text.
    return undefined;
  }
}

function countOf(count: number, singular: string, plural: string): string {
  return `${String(count)} ${count === 1 ? singular : plural}`;
}

export function summaryLines(result: ReturnType<typeof checkGate2>): string[] {
  if (result.passed) {
    const places = countOf(result.flags, "place", "places");
    const rewrites = countOf(
      result.rewrites,
      "rewrite suggestion",
      "rewrite suggestions",
    );
    return [
      `Gate 2 demo check passed: ${places} flagged, ${rewrites}, each with counts and examples from the docs.`,
    ];
  }
  return ["Gate 2 demo check failed:", ...result.problems.map((p) => `- ${p}`)];
}

/** Returns the exit code: 0 passed, 1 the self-check failed, 2 an error. */
export async function runDemo(options: RunDemoOptions): Promise<number> {
  const { io, format } = options;
  try {
    const pageText =
      options.pageText ?? (await readFile(DEFAULT_PAGE_FILE, "utf8"));
    const repo = await prepareDemoRepo({
      repoRoot: options.repoRoot,
      corpusDir:
        options.corpusDir ??
        join(options.repoRoot, ".cache", "corpora", "gitlab"),
      pageText,
      ...(options.runGit === undefined ? {} : { runGit: options.runGit }),
    });

    let jsonText: string;
    if (format === "text") {
      io.stdout.write(`$ tulis check ${repo.page}\n\n`);
      const text = await runCheck(repo.dir, repo.page, [], io, {
        stdout: true,
        stderr: true,
      });
      if (text.exitCode !== 0) {
        io.stderr.write(
          `tulis check stopped with exit code ${String(text.exitCode)}.\n`,
        );
        return 2;
      }
      const quiet = await runCheck(
        repo.dir,
        repo.page,
        ["--format", "json"],
        io,
        { stdout: false, stderr: false },
      );
      if (quiet.exitCode !== 0) {
        io.stderr.write(
          `tulis check --format json stopped with exit code ${String(quiet.exitCode)}.\n`,
        );
        return 2;
      }
      jsonText = quiet.stdout;
    } else {
      const run = await runCheck(
        repo.dir,
        repo.page,
        ["--format", "json"],
        io,
        { stdout: true, stderr: true },
      );
      if (run.exitCode !== 0) {
        io.stderr.write(
          `tulis check --format json stopped with exit code ${String(run.exitCode)}.\n`,
        );
        return 2;
      }
      jsonText = run.stdout;
    }

    const result = checkGate2(parseJson(jsonText));
    const summary = `${summaryLines(result).join("\n")}\n`;
    if (format === "text") {
      io.stdout.write(`\n${summary}`);
      io.stdout.write(
        `The demo repo is at ${repo.dir}. To run it again by hand, go to that folder and run: tulis check ${repo.page}\n`,
      );
    } else {
      io.stderr.write(summary);
    }
    return result.passed ? 0 : 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    io.stderr.write(`Demo failed: ${message}\n`);
    return 2;
  }
}
