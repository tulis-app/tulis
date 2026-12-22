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
      'Tulis has no command called "foo". Run tulis --help to see the commands.\n',
    );
  });

  it("adds commander's suggestion for an unknown command", async () => {
    expect(await usageError(["indx"])).toBe(
      'Tulis has no command called "indx". Did you mean "index"? Run tulis --help to see the commands.\n',
    );
  });

  it("words an unknown option on a subcommand with its real name", async () => {
    expect(await usageError(["index", "--nope"])).toBe(
      'Tulis doesn\'t know the option "--nope". Run tulis index --help to see the options.\n',
    );
    expect(await usageError(["check", "--nope"])).toContain(
      "Run tulis check --help to see the options.",
    );
  });

  it("adds commander's suggestion for an unknown option", async () => {
    expect(await usageError(["report", "--forma", "json"])).toBe(
      'Tulis doesn\'t know the option "--forma". Did you mean "--format"? Run tulis report --help to see the options.\n',
    );
  });

  it("words an unknown option on the top level", async () => {
    expect(await usageError(["--nope"])).toBe(
      'Tulis doesn\'t know the option "--nope". Run tulis --help to see the options.\n',
    );
  });

  it("words an invalid choice", async () => {
    expect(await usageError(["report", "--format", "x"])).toBe(
      '"x" isn\'t a choice for --format. Use markdown or json.\n',
    );
    expect(await usageError(["check", "a.md", "--format", "html"])).toBe(
      '"html" isn\'t a choice for --format. Use text, json or github.\n',
    );
  });

  it("words a missing option value", async () => {
    expect(await usageError(["report", "--format"])).toBe(
      "--format needs a value. Use markdown or json.\n",
    );
    expect(await usageError(["check", "a.md", "--scope"])).toBe(
      "--scope needs a value. Use changed or file.\n",
    );
  });

  it("words a missing argument", async () => {
    expect(await usageError(["check"])).toBe(
      "Tell Tulis which page to check, for example: tulis check docs/index.md\n",
    );
  });

  it("asks for the pair ID of variants accept and reject", async () => {
    for (const action of ["accept", "reject"]) {
      expect(await usageError(["variants", action])).toBe(
        `Tell Tulis which pair to ${action}, for example: tulis variants ${action} <id>. Run tulis variants to see the IDs.\n`,
      );
    }
  });

  it("words extra arguments, one or several", async () => {
    expect(await usageError(["index", "extra"])).toBe(
      `tulis index doesn't take anything after it, but got "extra".\n`,
    );
    expect(await usageError(["report", "a", "b"])).toBe(
      `tulis report doesn't take anything after it, but got "a b".\n`,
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
    expect(run.stderr()).toContain("Usage: tulis");
    expect(run.stderr().replace(/\s+/g, " ")).toContain(
      "Read every doc on your prod branch again, from scratch.",
    );
  });
});

describe("help and version", () => {
  async function helpText(args: readonly string[]): Promise<string> {
    const run = capture(HERE);
    expect(await runCli(args, run.io)).toBe(0);
    expect(run.stderr()).toBe("");
    // Help wraps long descriptions, so compare with single spaces.
    return run.stdout().replace(/\s+/g, " ");
  }

  it.each([["--help"], ["-h"]])("%s prints help on stdout", async (flag) => {
    const text = await helpText([flag]);
    expect(text).toContain("Usage: tulis");
    expect(text).toContain("Learns your docs' house style from git.");
    expect(text).toContain(
      "Read every doc on your prod branch again, from scratch.",
    );
    expect(text).toContain(
      "Show the house style Tulis learned from your docs.",
    );
    expect(text).toContain("Check one or more pages against your house style.");
    expect(text).toContain(
      "Find words your docs spell more than one way, in one or more repos, and save them to a review file.",
    );
    expect(text).toContain("Show the Tulis version.");
    expect(text).toContain("Show this help.");
    expect(text).toContain("Show help for a command.");
    expect(text).not.toContain("choices:");
    expect(text).not.toContain("default:");
    expect(text).not.toContain("output the version number");
    expect(text).not.toContain("display help");
  });

  it("describes the index command", async () => {
    const text = await helpText(["index", "--help"]);
    expect(text).toContain(
      "Read every doc on your prod branch again, from scratch.",
    );
    expect(text).toContain("Show this help.");
    expect(text).not.toContain("display help");
  });

  it("describes the report command and its format option", async () => {
    const text = await helpText(["report", "--help"]);
    expect(text).toContain(
      "Show the house style Tulis learned from your docs.",
    );
    expect(text).toContain("Report format: markdown (the default) or json.");
    expect(text).toContain("Show this help.");
    expect(text).not.toContain("choices:");
    expect(text).not.toContain("default:");
  });

  it("describes the check command and its options", async () => {
    const text = await helpText(["check", "--help"]);
    expect(text).toContain("Check one or more pages against your house style.");
    expect(text).toContain("The Markdown pages to check.");
    expect(text).toContain(
      "When to exit with code 1: none (never, the default), strong (a Strong flag) or hint (any flag).",
    );
    expect(text).toContain(
      "Which lines to check: changed (only the lines you changed, the default) or file (the whole page).",
    );
    expect(text).toContain(
      "Output format: text (the default), json, or github (notes on a GitHub pull request).",
    );
    expect(text).toContain("Show this help.");
    expect(text).not.toContain("choices:");
    expect(text).not.toContain("default:");
  });

  it("describes the discover command and its option", async () => {
    const text = await helpText(["discover", "--help"]);
    expect(text).toContain("Usage: tulis discover [options] <folders...>");
    expect(text).toContain(
      "Find words your docs spell more than one way, in one or more repos, and save them to a review file.",
    );
    expect(text).toContain("The docs repos to read, one folder in each.");
    expect(text).toContain(
      "Where to save the review file. Default: discovery-review.yaml in this folder.",
    );
    expect(text).toContain("Show this help.");
    expect(text).not.toContain("choices:");
    expect(text).not.toContain("default:");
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
