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
import { writeLines, type CommandInput } from "./commands/command-input.js";
import {
  runReportCommand,
  type ReportFormat,
} from "./commands/report-command.js";
import { errorCode } from "./error-code.js";
import { errorMessage } from "./error-message.js";
import {
  FAILED_EXIT_CODE,
  asksForJson,
  printJsonError,
} from "./json-output.js";
import { sakuraText } from "./sakura.js";
import { PLAIN_STYLE, styleFor, usesColour, type Style } from "./style.js";
import { commandHelp, topHelp, usageErrorMessage } from "./usage-messages.js";
import { readCliVersion } from "./version.js";
import { withSafeStderr } from "./workflow-log.js";

/** Prints an error on stderr, and as JSON on stdout when asked. Never throws. */
function fail(
  io: CliIo,
  error: unknown,
  jsonCommand?: string | null,
  warnings: readonly string[] = [],
): number {
  try {
    writeLines(io, warnings);
    const style = styleFor(io.stderr, io.env);
    io.stderr.write(`${errorMessage(error, style)}\n`);
    if (jsonCommand !== undefined) {
      const message = errorMessage(error);
      const problem = { code: errorCode(error), message };
      printJsonError(io, jsonCommand, problem, warnings);
    }
  } catch {
    // Nothing more can be shown when a stream itself fails.
  }
  return FAILED_EXIT_CODE;
}

/** The last usage error commander reported, for the JSON output. */
interface UsageProblem {
  readonly command: string | null;
  readonly message: string;
}

function toFormat(value: string | undefined): ReportFormat {
  return value === "json" || value === "markdown" ? value : "text";
}

const REPORT_FORMATS = ["text", "markdown", "json"] as const;
const CHECK_SCOPES = ["changed", "file"] as const;
const CHECK_FORMATS = ["text", "json", "github"] as const;
const OUTPUT_FORMATS = ["text", "json"] as const;
const FAIL_LEVELS = ["none", "strong", "hint"] as const;

function toCheckFormat(value: string | undefined): CheckFormat {
  return value === "json" || value === "github" ? value : "text";
}

function toFailOn(value: string | undefined): FailOn {
  return value === "strong" || value === "hint" ? value : "none";
}

/** `--format` for a command that has text and JSON output. */
function formatOption(): Option {
  return new Option("--format <format>", "text (default) or json")
    .choices(OUTPUT_FORMATS)
    .default("text");
}

/** `--format` may also be typed before a subcommand's name; the last one counts. */
function isJson(command: Command): boolean {
  const typed = command.getOptionValueSource("format") === "cli";
  if (typed || command.parent === null) {
    return command.opts<{ format?: string }>().format === "json";
  }
  return isJson(command.parent);
}

/** Writes commander's help and errors to our streams, with errors in plain words. */
function outputFor(
  io: CliIo,
  commandPath: string,
  choices: Readonly<Record<string, readonly string[]>>,
  onUsageError: (problem: UsageProblem) => void,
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
      const message = usageErrorMessage(text, { commandPath, choices });
      write(message);
      const command = commandPath.replace(/^tulis ?/, "");
      onUsageError({
        command: command === "" ? null : command,
        message: message.trimEnd(),
      });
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
  onUsageError: (problem: UsageProblem) => void,
): Command {
  const now = io.now ?? (() => new Date());
  const output = (
    commandPath: string,
    choices: Readonly<Record<string, readonly string[]>> = {},
  ): OutputConfiguration => outputFor(io, commandPath, choices, onUsageError);
  const textOrJson = { "--format": OUTPUT_FORMATS };
  const program = new Command();
  program
    .name("tulis")
    .version(version, "-V, --version", "Show the Tulis version.")
    .helpOption("-h, --help", "Show this help.")
    .helpCommand("help [command]", "Show help for a command.")
    .exitOverride()
    // So `--format` after `variants accept` belongs to accept, not to variants.
    .enablePositionalOptions()
    .configureHelp(helpFor(io))
    .configureOutput(output("tulis"));

  const start = (command: string, json: boolean): CommandInput => ({
    io,
    now,
    startedAt: performance.now(),
    command,
    json,
    collected: [],
  });
  const guarded = async (
    input: CommandInput,
    run: () => Promise<number>,
  ): Promise<void> => {
    try {
      setExitCode(await run());
    } catch (error) {
      const command = input.json ? input.command : undefined;
      setExitCode(fail(io, error, command, input.collected));
    }
  };

  program
    .command("index")
    .description("Read every doc on your prod branch again")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(output("tulis index", textOrJson))
    .addOption(formatOption())
    .action(async (_options: unknown, command: Command) => {
      const input = start("index", isJson(command));
      await guarded(input, () => runIndexCommand(input));
    });

  const report = program
    .command("report")
    .description("Show your house style")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(output("tulis report", { "--format": REPORT_FORMATS }))
    .addOption(
      new Option("--format <format>", "text (default), markdown or json")
        .choices(REPORT_FORMATS)
        .default("text"),
    );
  report.action(async () => {
    const format = toFormat(report.opts<{ format?: string }>().format);
    const input = start("report", format === "json");
    await guarded(input, () => runReportCommand(input, format));
  });

  const check = program
    .command("check")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(
      output("tulis check", {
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
    const opts = check.opts<{
      scope?: string;
      base?: string;
      format?: string;
      failOn?: string;
    }>();
    const format = toCheckFormat(opts.format);
    const input = start("check", format === "json");
    const scope: CheckScopeOption = opts.scope === "file" ? "file" : "changed";
    const { base } = opts;
    const failOn = toFailOn(opts.failOn);
    await guarded(input, () =>
      runCheckCommand(input, { files, scope, base, format, failOn }),
    );
  });

  const fix = program
    .command("fix")
    .description("Show fixes for a page")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(
      output("tulis fix", { "--scope": CHECK_SCOPES, ...textOrJson }),
    )
    .argument("<page>")
    .addOption(
      new Option("--scope <lines>", "changed (default) or file")
        .choices(CHECK_SCOPES)
        .default("changed"),
    )
    .addOption(new Option("--write", "save the fixes"))
    .addOption(formatOption());
  fix.action(async (file: string) => {
    const input = start("fix", isJson(fix));
    const opts = fix.opts<{ scope?: string; write?: boolean }>();
    const scope: CheckScopeOption = opts.scope === "file" ? "file" : "changed";
    const write = opts.write === true;
    await guarded(input, () => runFixCommand(input, { file, scope, write }));
  });

  program
    .command("dismiss")
    .description(
      `Say a check is wrong for your docs. ${String(DISMISSALS_TO_HIDE)} dismissals hide it`,
    )
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(output("tulis dismiss", textOrJson))
    .argument("<check>")
    .addOption(formatOption())
    .action(async (name: string, _options: unknown, command: Command) => {
      const input = start("dismiss", isJson(command));
      await guarded(input, () => runDismissCommand(input, name));
    });

  const discover = program
    .command("discover")
    .description("Find words spelled more than one way")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(output("tulis discover", textOrJson))
    .argument("<folders...>")
    .addOption(
      new Option(
        "--out <file>",
        "review file (default discovery-review.yaml)",
      ).default("discovery-review.yaml"),
    )
    .addOption(formatOption());
  discover.action(async (folders: string[]) => {
    const input = start("discover", isJson(discover));
    const out =
      discover.opts<{ out?: string }>().out ?? "discovery-review.yaml";
    await guarded(input, () => runDiscoverCommand(input, { folders, out }));
  });

  const variants = program
    .command("variants")
    .description("See suggested word pairs")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(output("tulis variants", textOrJson))
    .addOption(formatOption());
  variants.action(async () => {
    const input = start("variants", isJson(variants));
    await guarded(input, () => runVariantsCommand(input));
  });
  variants
    .command("review")
    .description("Answer the suggested pairs one at a time")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(output("tulis variants review"))
    .action(async (_options: unknown, command: Command) => {
      // `--format json` typed before `review` fails as it does after it.
      if (isJson(command)) {
        command.error("error: unknown option '--format'");
      }
      const input = start("variants review", false);
      await guarded(input, () => runVariantsReviewCommand(input));
    });
  variants
    .command("accept")
    .description("Add a suggested pair to your word groups")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(output("tulis variants accept", textOrJson))
    .argument("<ID>")
    .addOption(formatOption())
    .action(async (id: string, _options: unknown, command: Command) => {
      const input = start("variants accept", isJson(command));
      await guarded(input, () => runVariantsAcceptCommand(input, id));
    });
  variants
    .command("reject")
    .description("Stop suggesting a pair, for your whole team")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(output("tulis variants reject", textOrJson))
    .argument("<ID>")
    .addOption(formatOption())
    .action(async (id: string, _options: unknown, command: Command) => {
      const input = start("variants reject", isJson(command));
      await guarded(input, () => runVariantsRejectCommand(input, id));
    });

  program
    .command("stats")
    .description("Show your Tulis counts, kept on this computer")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(output("tulis stats", textOrJson))
    .addOption(formatOption())
    .action(async (_options: unknown, command: Command) => {
      const input = start("stats", isJson(command));
      await guarded(input, () => runStatsCommand(input));
    });

  program
    .command("init")
    .description("Set up Tulis for this repo")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(output("tulis init", textOrJson))
    .addOption(formatOption())
    .action(async (_options: unknown, command: Command) => {
      const input = start("init", isJson(command));
      await guarded(input, () => runInitCommand(input));
    });

  const clean = program
    .command("clean")
    .description("Clear the cache")
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(output("tulis clean", textOrJson))
    .addOption(new Option("--all", "clear your stats too"))
    .addOption(formatOption());
  clean.action(async () => {
    const input = start("clean", isJson(clean));
    const all = clean.opts<{ all?: boolean }>().all === true;
    await guarded(input, () => runCleanCommand(input, all));
  });

  // Left out of help and of the suggestions for a mistyped command.
  program
    .command("sakura", { hidden: true })
    .helpOption("-h, --help", "Show this help.")
    .configureOutput(output("tulis sakura"))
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
  let usageProblem: UsageProblem | undefined;
  // Covers errors and usage messages too: they can repeat what was typed.
  const safeIo = withSafeStderr(io);
  try {
    const program = buildProgram(
      safeIo,
      readCliVersion(),
      (code) => {
        exitCode = code;
      },
      (problem) => {
        usageProblem = problem;
      },
    );
    if (args.length === 0) {
      program.outputHelp({ error: true });
      return FAILED_EXIT_CODE;
    }
    // The one command that may be typed in any letter case.
    const [first = "", ...rest] = args;
    const typed = first.toLowerCase() === "sakura" ? ["sakura", ...rest] : args;
    await program.parseAsync(typed, { from: "user" });
    return exitCode;
  } catch (error) {
    if (error instanceof CommanderError) {
      if (error.exitCode === 0) {
        return 0;
      }
      if (usageProblem !== undefined && asksForJson(args)) {
        const { command, message } = usageProblem;
        printJsonError(safeIo, command, { code: "usage", message });
      }
      return FAILED_EXIT_CODE;
    }
    return fail(safeIo, error, asksForJson(args) ? null : undefined);
  }
}
