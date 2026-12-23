import { DISMISSALS_TO_HIDE } from "@tulis/pena";
import {
  Command,
  CommanderError,
  Option,
  type HelpConfiguration,
  type OutputConfiguration,
} from "commander";
import type { CliIo } from "./cli-io.js";
import { runCheckCommand } from "./commands/check-command.js";
import { runCleanCommand } from "./commands/clean-command.js";
import type {
  CheckFormat,
  CheckScopeOption,
  FailOn,
} from "./commands/check-result.js";
import { runFixCommand } from "./commands/fix-command.js";
import { runDismissCommand } from "./commands/dismiss-command.js";
import { runDiscoverCommand } from "./commands/discover-command.js";
import { runIndexCommand } from "./commands/index-command.js";
import { runInitCommand } from "./commands/init-command.js";
import { runStatsCommand } from "./commands/stats-command.js";
import { runVariantsReviewCommand } from "./commands/variants-review.js";
import {
  runVariantsAcceptCommand,
  runVariantsCommand,
  runVariantsRejectCommand,
} from "./commands/variants-command.js";
import type { CommandInput } from "./commands/command-input.js";
import {
  runReportCommand,
  type ReportFormat,
} from "./commands/report-command.js";
import { errorMessage } from "./error-message.js";
import { sakuraText } from "./sakura.js";
import { PLAIN_STYLE, styleFor, usesColour, type Style } from "./style.js";
import { commandHelp, topHelp, usageErrorMessage } from "./usage-messages.js";
import { readCliVersion } from "./version.js";
import { withSafeStderr } from "./workflow-log.js";

const USAGE_ERROR_EXIT_CODE = 2;

/** Prints an error on stderr and returns exit code 2. Never throws. */
function fail(io: CliIo, error: unknown): number {
  try {
    const style = styleFor(io.stderr, io.env);
    io.stderr.write(`${errorMessage(error, style)}\n`);
  } catch {
    // Nothing more can be shown when stderr itself fails.
  }
  return USAGE_ERROR_EXIT_CODE;
}

function toFormat(value: string | undefined): ReportFormat {
  return value === "json" || value === "markdown" ? value : "text";
}

const REPORT_FORMATS = ["text", "markdown", "json"] as const;
const CHECK_SCOPES = ["changed", "file"] as const;
const CHECK_FORMATS = ["text", "json", "github"] as const;
const FAIL_LEVELS = ["none", "strong", "hint"] as const;

function toCheckFormat(value: string | undefined): CheckFormat {
  return value === "json" || value === "github" ? value : "text";
}

function toFailOn(value: string | undefined): FailOn {
  return value === "strong" || value === "hint" ? value : "none";
}

/** Writes commander's help and errors to our streams, with errors in plain words. */
function outputFor(
  io: CliIo,
  commandPath: string,
  choices: Readonly<Record<string, readonly string[]>>,
): OutputConfiguration {
  return {
    writeOut: (text) => {
      io.stdout.write(text);
    },
    writeErr: (text) => {
      io.stderr.write(text);
    },
    // Without these, commander takes the codes out of our help by its own rules.
    getOutHasColors: () => usesColour(io.stdout, io.env),
    getErrHasColors: () => usesColour(io.stderr, io.env),
    outputError: (text, write) => {
      write(usageErrorMessage(text, { commandPath, choices }));
    },
  };
}

/** Help in our own short form, painted for the stream it goes to. */
function helpFor(io: CliIo): HelpConfiguration {
  let style: Style = PLAIN_STYLE;
  return {
    prepareContext: ({ error }) => {
      style = styleFor(error === true ? io.stderr : io.stdout, io.env);
    },
    formatHelp: (command) =>
      command.parent === null ? topHelp(style) : commandHelp(command, style),
  };
}

function buildProgram(
  io: CliIo,
  version: string,
  setExitCode: (code: number) => void,
): Command {
  const now = io.now ?? (() => new Date());
  const program = new Command();
  program
    .name("tulis")
    .version(version, "-V, --version", "Show the Tulis version.")
    .helpOption("-h, --help", "Show this help.")
    .helpCommand("help [command]", "Show help for a command.")
    .exitOverride()
    .configureHelp(helpFor(io))
    .configureOutput(outputFor(io, "tulis", {}));

  const start = (): CommandInput => ({
    io,
    now,
    startedAt: performance.now(),
  });
  const guarded = async (run: () => Promise<number>): Promise<void> => {
    try {
      setExitCode(await run());
    } catch (error) {
      setExitCode(fail(io, error));
    }
  };

  program
    .command("index")
    .description("Read every doc on your prod branch again")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(outputFor(io, "tulis index", {}))
    .action(async () => {
      const input = start();
      await guarded(() => runIndexCommand(input));
    });

  const report = program
    .command("report")
    .description("Show your house style")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(
      outputFor(io, "tulis report", { "--format": REPORT_FORMATS }),
    )
    .addOption(
      new Option("--format <format>", "text (default), markdown or json")
        .choices(REPORT_FORMATS)
        .default("text"),
    );
  report.action(async () => {
    const input = start();
    const format = toFormat(report.opts<{ format?: string }>().format);
    await guarded(() => runReportCommand(input, format));
  });

  const check = program
    .command("check")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(
      outputFor(io, "tulis check", {
        "--scope": CHECK_SCOPES,
        "--format": CHECK_FORMATS,
        "--fail-on": FAIL_LEVELS,
      }),
    )
    .argument("<pages...>")
    .addOption(
      new Option("--scope <lines>", "changed (default) or file")
        .choices(CHECK_SCOPES)
        .default("changed"),
    )
    .addOption(
      new Option("--base <commit>", "Compare with this commit or branch"),
    )
    .addOption(
      new Option(
        "--fail-on <level>",
        "Exit code 1 on: none (default), strong or hint",
      )
        .choices(FAIL_LEVELS)
        .default("none"),
    )
    .addOption(
      new Option("--format <format>", "text (default), json or github")
        .choices(CHECK_FORMATS)
        .default("text"),
    );
  check.action(async (files: string[]) => {
    const input = start();
    const opts = check.opts<{
      scope?: string;
      base?: string;
      format?: string;
      failOn?: string;
    }>();
    const scope: CheckScopeOption = opts.scope === "file" ? "file" : "changed";
    const format = toCheckFormat(opts.format);
    const { base } = opts;
    const failOn = toFailOn(opts.failOn);
    await guarded(() =>
      runCheckCommand(input, { files, scope, base, format, failOn }),
    );
  });

  const fix = program
    .command("fix")
    .description("Show fixes for a page")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(outputFor(io, "tulis fix", { "--scope": CHECK_SCOPES }))
    .argument("<page>")
    .addOption(
      new Option("--scope <lines>", "changed (default) or file")
        .choices(CHECK_SCOPES)
        .default("changed"),
    )
    .addOption(new Option("--write", "save the fixes"));
  fix.action(async (file: string) => {
    const input = start();
    const opts = fix.opts<{ scope?: string; write?: boolean }>();
    const scope: CheckScopeOption = opts.scope === "file" ? "file" : "changed";
    const write = opts.write === true;
    await guarded(() => runFixCommand(input, { file, scope, write }));
  });

  program
    .command("dismiss")
    .description(
      `Say a check is wrong for your docs. ${String(DISMISSALS_TO_HIDE)} dismissals hide it`,
    )
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(outputFor(io, "tulis dismiss", {}))
    .argument("<check>")
    .action(async (name: string) => {
      const input = start();
      await guarded(() => runDismissCommand(input, name));
    });

  const discover = program
    .command("discover")
    .description("Find words spelled more than one way")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(outputFor(io, "tulis discover", {}))
    .argument("<folders...>")
    .addOption(
      new Option(
        "--out <file>",
        "review file (default discovery-review.yaml)",
      ).default("discovery-review.yaml"),
    );
  discover.action(async (folders: string[]) => {
    const input = start();
    const out =
      discover.opts<{ out?: string }>().out ?? "discovery-review.yaml";
    await guarded(() => runDiscoverCommand(input, { folders, out }));
  });

  const variants = program
    .command("variants")
    .description("See suggested word pairs")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(outputFor(io, "tulis variants", {}));
  variants.action(async () => {
    const input = start();
    await guarded(() => runVariantsCommand(input));
  });
  variants
    .command("review")
    .description("Answer the suggested pairs one at a time")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(outputFor(io, "tulis variants review", {}))
    .action(async () => {
      const input = start();
      await guarded(() => runVariantsReviewCommand(input));
    });
  variants
    .command("accept")
    .description("Add a suggested pair to your word groups")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(outputFor(io, "tulis variants accept", {}))
    .argument("<ID>")
    .action(async (id: string) => {
      const input = start();
      await guarded(() => runVariantsAcceptCommand(input, id));
    });
  variants
    .command("reject")
    .description("Stop suggesting a pair, for your whole team")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(outputFor(io, "tulis variants reject", {}))
    .argument("<ID>")
    .action(async (id: string) => {
      const input = start();
      await guarded(() => runVariantsRejectCommand(input, id));
    });

  program
    .command("stats")
    .description("Show your Tulis counts, kept on this computer")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(outputFor(io, "tulis stats", {}))
    .action(async () => {
      const input = start();
      await guarded(() => runStatsCommand(input));
    });

  program
    .command("init")
    .description("Set up Tulis for this repo")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(outputFor(io, "tulis init", {}))
    .action(async () => {
      const input = start();
      await guarded(() => runInitCommand(input));
    });

  const clean = program
    .command("clean")
    .description("Clear the cache")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(outputFor(io, "tulis clean", {}))
    .addOption(new Option("--all", "clear your stats too"));
  clean.action(async () => {
    const input = start();
    const all = clean.opts<{ all?: boolean }>().all === true;
    await guarded(() => runCleanCommand(input, all));
  });

  // Left out of help and of the suggestions for a mistyped command.
  program
    .command("sakura", { hidden: true })
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(outputFor(io, "tulis sakura", {}))
    .action(() => {
      io.stdout.write(sakuraText(io.stdout, io.env));
    });

  return program;
}

/**
 * Runs the tulis command. Resolves with the exit code: 0; 1 when `tulis check`
 * found a flag that meets --fail-on; or 2 when it could not run.
 */
export async function runCli(
  args: readonly string[],
  io: CliIo,
): Promise<number> {
  let exitCode = 0;
  // Covers errors and usage messages too: they can repeat what was typed.
  const safeIo = withSafeStderr(io);
  try {
    const program = buildProgram(safeIo, readCliVersion(), (code) => {
      exitCode = code;
    });
    if (args.length === 0) {
      program.outputHelp({ error: true });
      return USAGE_ERROR_EXIT_CODE;
    }
    // The one command that may be typed in any letter case.
    const [first = "", ...rest] = args;
    const typed = first.toLowerCase() === "sakura" ? ["sakura", ...rest] : args;
    await program.parseAsync(typed, { from: "user" });
    return exitCode;
  } catch (error) {
    if (error instanceof CommanderError) {
      return error.exitCode === 0 ? 0 : USAGE_ERROR_EXIT_CODE;
    }
    return fail(safeIo, error);
  }
}
