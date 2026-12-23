import { stripVTControlCharacters } from "node:util";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runCli } from "./run-cli.js";
import { capture } from "./test-support.js";

function packageVersion(): string {
  const parsed: unknown = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  );
  if (
    typeof parsed === "object" &&
    parsed !== null &&
    "version" in parsed &&
    typeof parsed.version === "string"
  ) {
    return parsed.version;
  }
  throw new Error("no version");
}

// These never reach git, so any folder works.
const HERE = process.cwd();

/** Runs the CLI, checks it exited 2 with nothing on stdout, and returns stderr. */
async function usageError(args: readonly string[]): Promise<string> {
  const run = capture(HERE);
  expect(await runCli(args, run.io)).toBe(2);
  expect(run.stdout()).toBe("");
  return run.stderr();
}

describe("usage errors", () => {
  it("words an unknown command, without a suggestion", async () => {
    expect(await usageError(["foo"])).toBe(
      'No command "foo". See tulis --help\n',
    );
  });

  it("adds commander's suggestion for an unknown command", async () => {
    expect(await usageError(["chek"])).toBe(
      'No command "chek". Did you mean check?\n',
    );
  });

  it("words an unknown option on a subcommand with its real name", async () => {
    expect(await usageError(["index", "--nope"])).toBe(
      'No option "--nope". See tulis index --help\n',
    );
    expect(await usageError(["variants", "accept", "--nope"])).toBe(
      'No option "--nope". See tulis variants accept --help\n',
    );
  });

  it("adds commander's suggestion for an unknown option", async () => {
    expect(await usageError(["check", "--scop", "file"])).toBe(
      'No option "--scop". Did you mean --scope?\n',
    );
  });

  it("words an unknown option on the top level", async () => {
    expect(await usageError(["--nope"])).toBe(
      'No option "--nope". See tulis --help\n',
    );
  });

  it("words an invalid choice", async () => {
    expect(await usageError(["check", "a.md", "--scope", "all"])).toBe(
      '--scope is changed or file, not "all".\n',
    );
    expect(await usageError(["report", "--format", "x"])).toBe(
      '--format is text, markdown or json, not "x".\n',
    );
    expect(await usageError(["check", "a.md", "--format", "x"])).toBe(
      '--format is text, json or github, not "x".\n',
    );
  });

  it("words a missing option value", async () => {
    expect(await usageError(["check", "a.md", "--format"])).toBe(
      "--format needs a value: text, json or github.\n",
    );
    expect(await usageError(["check", "a.md", "--scope"])).toBe(
      "--scope needs a value: changed or file.\n",
    );
  });

  it.each<[readonly string[], string]>([
    [["check"], "Which page? For example: tulis check docs/index.md"],
    [["fix"], "Which page? For example: tulis fix docs/index.md"],
    [["dismiss"], "Which check? Copy the name from a flag in tulis check."],
    [["variants", "accept"], "Which pair? See the list: tulis variants"],
    [["variants", "reject"], "Which pair? See the list: tulis variants"],
    [["discover"], "Which folders? For example: tulis discover docs-repo"],
  ])("words the argument %j is missing", async (args, message) => {
    expect(await usageError(args)).toBe(`${message}\n`);
  });

  it("words extra arguments, one or several", async () => {
    expect(await usageError(["stats", "now"])).toBe(
      'tulis stats takes no arguments, but got "now".\n',
    );
    expect(await usageError(["report", "a", "b"])).toBe(
      'tulis report takes no arguments, but got "a b".\n',
    );
    expect(await usageError(["fix", "a.md", "b.md"])).toBe(
      'tulis fix takes one page, but got "a.md b.md".\n',
    );
    for (const command of ["accept", "reject"]) {
      expect(await usageError(["variants", command, "a", "b"])).toBe(
        `tulis variants ${command} takes one ID at a time, but got "a b".\n`,
      );
    }
  });

  it("shows help on stderr and exits 2 with no command", async () => {
    const run = capture(HERE);
    expect(await runCli([], run.io)).toBe(2);
    expect(run.stdout()).toBe("");
    expect(run.stderr()).toBe(TOP_HELP);
  });
});

const TOP_HELP = [
  "tulis <command>",
  "",
  "  check <pages>       Check pages against your house style",
  "  fix <page>          Show fixes for a page (--write saves them)",
  "  report              Show your house style",
  "  dismiss <check>     Say a check is wrong for your docs",
  "  variants            See suggested word pairs",
  "  discover <folders>  Find words spelled more than one way",
  "  index               Read every doc again",
  "  stats               Show your Tulis counts",
  "  init                Set up Tulis for this repo",
  "  clean               Clear the cache (--all clears your stats too)",
  "  <flower>            Try typing a flower's name :)",
  "",
  "Options for one command: tulis <command> --help",
  "",
].join("\n");

/** Each command's help, as lines. */
const COMMAND_HELP: readonly (readonly [string, readonly string[]])[] = [
  [
    "init",
    [
      "tulis init",
      "",
      "Set up Tulis for this repo",
      "",
      "  --format <format>   text (default) or json",
    ],
  ],
  [
    "clean",
    [
      "tulis clean",
      "",
      "Clear the cache",
      "",
      "  --all               clear your stats too",
      "  --format <format>   text (default) or json",
    ],
  ],
  [
    "check",
    [
      "tulis check <pages>",
      "",
      "  --scope <lines>     changed (default) or file",
      "  --base <commit>     Compare with this commit or branch",
      "  --fail-on <level>   Exit code 1 on: none (default), strong or hint",
      "  --format <format>   text (default), json or github",
    ],
  ],
  [
    "fix",
    [
      "tulis fix <page>",
      "",
      "Show fixes for a page",
      "",
      "  --scope <lines>     changed (default) or file",
      "  --write             save the fixes",
      "  --format <format>   text (default) or json",
    ],
  ],
  [
    "report",
    [
      "tulis report",
      "",
      "Show your house style",
      "",
      "  --format <format>   text (default), markdown or json",
    ],
  ],
  [
    "dismiss",
    [
      "tulis dismiss <check>",
      "",
      "Say a check is wrong for your docs. 5 dismissals hide it",
      "",
      "  --format <format>   text (default) or json",
    ],
  ],
  [
    "discover",
    [
      "tulis discover <folders>",
      "",
      "Find words spelled more than one way",
      "",
      "  --out <file>        review file (default discovery-review.yaml)",
      "  --format <format>   text (default) or json",
    ],
  ],
  [
    "variants",
    [
      "tulis variants",
      "",
      "See suggested word pairs",
      "",
      "  review              Answer the suggested pairs one at a time",
      "  accept <ID>         Add a suggested pair to your word groups",
      "  reject <ID>         Stop suggesting a pair, for your whole team",
      "  --format <format>   text (default) or json",
    ],
  ],
  [
    "variants review",
    ["tulis variants review", "", "Answer the suggested pairs one at a time"],
  ],
  [
    "variants accept",
    [
      "tulis variants accept <ID>",
      "",
      "Add a suggested pair to your word groups",
      "",
      "  --format <format>   text (default) or json",
    ],
  ],
  [
    "variants reject",
    [
      "tulis variants reject <ID>",
      "",
      "Stop suggesting a pair, for your whole team",
      "",
      "  --format <format>   text (default) or json",
    ],
  ],
  [
    "index",
    [
      "tulis index",
      "",
      "Read every doc on your prod branch again",
      "",
      "  --format <format>   text (default) or json",
    ],
  ],
  [
    "stats",
    [
      "tulis stats",
      "",
      "Show your Tulis counts, kept on this computer",
      "",
      "  --format <format>   text (default) or json",
    ],
  ],
];

describe("help and version", () => {
  async function helpText(args: readonly string[]): Promise<string> {
    const run = capture(HERE);
    expect(await runCli(args, run.io)).toBe(0);
    expect(run.stderr()).toBe("");
    return run.stdout();
  }

  it.each([["--help"], ["-h"], ["help"]])(
    "%s prints the list of commands on stdout",
    async (word) => {
      expect(await helpText([word])).toBe(TOP_HELP);
    },
  );

  it.each(COMMAND_HELP)("describes tulis %s", async (command, lines) => {
    const words = command.split(" ");
    expect(await helpText([...words, "--help"])).toBe(`${lines.join("\n")}\n`);
  });

  it("shows a command's help through tulis help too", async () => {
    expect(await helpText(["help", "check"])).toBe(
      await helpText(["check", "-h"]),
    );
  });

  it("paints names and the usage line bold on a terminal, and nothing else", async () => {
    const bold = (text: string): string => `\u001b[1m${text}\u001b[22m`;
    const write = async (args: readonly string[]): Promise<string> => {
      const run = capture(HERE);
      let out = "";
      const stdout = {
        isTTY: true,
        write: (text: string) => {
          out += text;
        },
      };
      const env = {
        ...process.env,
        NO_COLOR: undefined,
        CI: undefined,
        TERM: undefined,
        GITHUB_ACTIONS: undefined,
      };
      expect(await runCli(args, { ...run.io, env, stdout })).toBe(0);
      return out;
    };
    const top = await write(["--help"]);
    expect(top).toContain(`${bold("tulis <command>")}\n`);
    expect(top).toContain(`  ${bold("check")} <pages>       Check pages`);
    expect(top).toContain("  <flower>            Try");
    const check = await write(["check", "--help"]);
    expect(check).toContain(`${bold("tulis check <pages>")}\n`);
    expect(check).toContain(`  ${bold("--scope")} <lines>     changed`);
    expect(stripVTControlCharacters(top)).toBe(TOP_HELP);
  });

  it.each([["--version"], ["-V"]])(
    "%s prints the package version on stdout",
    async (flag) => {
      const run = capture(HERE);
      expect(await runCli([flag], run.io)).toBe(0);
      expect(run.stdout()).toBe(`${packageVersion()}\n`);
      expect(run.stderr()).toBe("");
    },
  );
});
