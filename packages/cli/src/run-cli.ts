import {
  Command,
  CommanderError,
  Option,
  type OutputConfiguration,
} from "commander";
import type { CliIo } from "./cli-io.js";
import { runCheckCommand } from "./commands/check-command.js";
import type {
  CheckFormat,
  CheckScopeOption,
  FailOn,
} from "./commands/check-result.js";
import { runFixCommand } from "./commands/fix-command.js";
import { runDismissCommand } from "./commands/dismiss-command.js";
import { runDiscoverCommand } from "./commands/discover-command.js";
import { runIndexCommand } from "./commands/index-command.js";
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
import { usageErrorMessage } from "./usage-messages.js";
import { readCliVersion } from "./version.js";
import { withSafeStderr } from "./workflow-log.js";

const USAGE_ERROR_EXIT_CODE = 2;

/** Prints an error on stderr and returns exit code 2. Never throws. */
function fail(io: CliIo, error: unknown): number {
  try {
    io.stderr.write(`${errorMessage(error)}\n`);
  } catch {
    // Nothing more can be shown when stderr itself fails.
  }
  return USAGE_ERROR_EXIT_CODE;
}

function toFormat(value: string | undefined): ReportFormat {
  return value === "json" ? "json" : "markdown";
}

const REPORT_FORMATS = ["markdown", "json"] as const;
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
    outputError: (text, write) => {
      write(usageErrorMessage(text, { commandPath, choices }));
    },
  };
}

/** Help lists an option's description as we wrote it, without commander's suffix. */
const PLAIN_HELP = {
  optionDescription: (option: Option) => option.description,
};

function buildProgram(
  io: CliIo,
  version: string,
  setExitCode: (code: number) => void,
): Command {
  const now = io.now ?? (() => new Date());
  const program = new Command();
  program
    .name("tulis")
    .description("Learns your docs' house style from git.")
    .version(version, "-V, --version", "Show the Tulis version.")
    .helpOption("-h, --help", "Show this help.")
    .helpCommand("help [command]", "Show help for a command.")
    .exitOverride()
    .configureHelp(PLAIN_HELP)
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
    .description("Read every doc on your prod branch again, from scratch.")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(outputFor(io, "tulis index", {}))
    .action(async () => {
      const input = start();
      await guarded(() => runIndexCommand(input));
    });

  const report = program
    .command("report")
    .description("Show the house style Tulis learned from your docs.")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(
      outputFor(io, "tulis report", { "--format": REPORT_FORMATS }),
    )
    .addOption(
      new Option(
        "--format <format>",
        "Report format: markdown (the default) or json.",
      )
        .choices(REPORT_FORMATS)
        .default("markdown"),
    );
  report.action(async () => {
    const input = start();
    const format = toFormat(report.opts<{ format?: string }>().format);
    await guarded(() => runReportCommand(input, format));
  });

  const check = program
    .command("check")
    .description("Check one or more pages against your house style.")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(
      outputFor(io, "tulis check", {
        "--scope": CHECK_SCOPES,
        "--format": CHECK_FORMATS,
        "--fail-on": FAIL_LEVELS,
      }),
    )
    .argument("<files...>", "The Markdown pages to check.")
    .addOption(
      new Option(
        "--scope <scope>",
        "Which lines to check: changed (only the lines you changed, the default) or file (the whole page).",
      )
        .choices(CHECK_SCOPES)
        .default("changed"),
    )
    .addOption(
      new Option(
        "--base <commit>",
        "The commit or branch to compare the page with. Default: where your branch split off from your prod branch.",
      ),
    )
    .addOption(
      new Option(
        "--fail-on <level>",
        "When to exit with code 1: none (never, the default), strong (a Strong flag) or hint (any flag).",
      )
        .choices(FAIL_LEVELS)
        .default("none"),
    )
    .addOption(
      new Option(
        "--format <format>",
        "Output format: text (the default), json, or github (notes on a GitHub pull request).",
      )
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
    .description("Fix the places in one page that Tulis can fix on its own.")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(outputFor(io, "tulis fix", { "--scope": CHECK_SCOPES }))
    .argument("<file>", "The Markdown page to fix.")
    .addOption(
      new Option(
        "--scope <scope>",
        "Which lines to fix: changed (only the lines you changed, the default) or file (the whole page).",
      )
        .choices(CHECK_SCOPES)
        .default("changed"),
    )
    .addOption(
      new Option(
        "--write",
        "Save the fixes to the page. Without it, Tulis only shows them.",
      ),
    );
  fix.action(async (file: string) => {
    const input = start();
    const opts = fix.opts<{ scope?: string; write?: boolean }>();
    const scope: CheckScopeOption = opts.scope === "file" ? "file" : "changed";
    const write = opts.write === true;
    await guarded(() => runFixCommand(input, { file, scope, write }));
  });

  program
    .command("dismiss")
    .description("Stop showing a check you disagree with as often")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(outputFor(io, "tulis dismiss", {}))
    .argument(
      "<check name>",
      'The check to dismiss, as shown on the "Check name:" line of a flag in tulis check.',
    )
    .action(async (name: string) => {
      const input = start();
      await guarded(() => runDismissCommand(input, name));
    });

  const discover = program
    .command("discover")
    .description(
      "Find words your docs spell more than one way, in one or more repos, and save them to a review file.",
    )
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(outputFor(io, "tulis discover", {}))
    .argument("<folders...>", "The docs repos to read, one folder in each.")
    .addOption(
      new Option(
        "--out <file>",
        "Where to save the review file. Default: discovery-review.yaml in this folder.",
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
    .description("List word pairs Tulis suggests as new word groups")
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
    .argument("<id>", "The ID of the pair, as shown by tulis variants.")
    .action(async (id: string) => {
      const input = start();
      await guarded(() => runVariantsAcceptCommand(input, id));
    });
  variants
    .command("reject")
    .description("Stop suggesting a pair, for your whole team")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(outputFor(io, "tulis variants reject", {}))
    .argument("<id>", "The ID of the pair, as shown by tulis variants.")
    .action(async (id: string) => {
      const input = start();
      await guarded(() => runVariantsRejectCommand(input, id));
    });

  program
    .command("stats")
    .description(
      "Show how you've used Tulis in this repo, as counts kept on this computer.",
    )
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(outputFor(io, "tulis stats", {}))
    .action(async () => {
      const input = start();
      await guarded(() => runStatsCommand(input));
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
    await program.parseAsync(args, { from: "user" });
    return exitCode;
  } catch (error) {
    if (error instanceof CommanderError) {
      return error.exitCode === 0 ? 0 : USAGE_ERROR_EXIT_CODE;
    }
    return fail(safeIo, error);
  }
}
