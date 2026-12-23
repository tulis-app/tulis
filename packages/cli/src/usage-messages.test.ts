import { describe, expect, it } from "vitest";
import { usageErrorMessage, type UsageContext } from "./usage-messages.js";

const ESC = String.fromCodePoint(0x1b);

const TOP: UsageContext = { commandPath: "tulis", choices: {} };
const REPORT: UsageContext = {
  commandPath: "tulis report",
  choices: { "--format": ["markdown", "json"] },
};
const CHECK: UsageContext = {
  commandPath: "tulis check",
  choices: { "--scope": ["changed", "file"], "--format": ["text", "json"] },
};
const INDEX: UsageContext = { commandPath: "tulis index", choices: {} };

describe("usageErrorMessage", () => {
  it("words an unknown command", () => {
    expect(usageErrorMessage("error: unknown command 'foo'\n", TOP)).toBe(
      'No command "foo". See tulis --help\n',
    );
  });

  it("puts a suggestion after the first sentence", () => {
    const raw = "error: unknown command 'indx'\n(Did you mean index?)\n";
    expect(usageErrorMessage(raw, TOP)).toBe(
      'No command "indx". Did you mean index?\n',
    );
  });

  it("words an unknown option, with the command's own name", () => {
    expect(usageErrorMessage("error: unknown option '--x'\n", INDEX)).toBe(
      'No option "--x". See tulis index --help\n',
    );
    expect(usageErrorMessage("error: unknown option '--x'\n", TOP)).toBe(
      'No option "--x". See tulis --help\n',
    );
  });

  it("puts an option suggestion after the first sentence", () => {
    const raw = "error: unknown option '--forma'\n(Did you mean --format?)\n";
    expect(usageErrorMessage(raw, REPORT)).toBe(
      'No option "--forma". Did you mean --format?\n',
    );
  });

  it("quotes every name when commander suggests several", () => {
    const raw =
      "error: unknown option '--s'\n(Did you mean one of --scope, --silent?)\n";
    expect(usageErrorMessage(raw, CHECK)).toContain(
      "Did you mean one of --scope, --silent?",
    );
  });

  it("words an invalid choice with two and three choices", () => {
    expect(
      usageErrorMessage(
        "error: option '--format <format>' argument 'x' is invalid. Allowed choices are markdown, json.\n",
        REPORT,
      ),
    ).toBe('--format is markdown or json, not "x".\n');
    expect(
      usageErrorMessage(
        "error: option '--mode <mode>' argument 'q' is invalid. Allowed choices are a, b, c.\n",
        TOP,
      ),
    ).toBe('--mode is a, b or c, not "q".\n');
  });

  it("keeps a value with quotes in it whole", () => {
    expect(
      usageErrorMessage(
        "error: option '--format <format>' argument 'it's' is invalid. Allowed choices are markdown, json.\n",
        REPORT,
      ),
    ).toBe('--format is markdown or json, not "it\'s".\n');
  });

  it("words a missing option value from the command's choices", () => {
    expect(
      usageErrorMessage(
        "error: option '--format <format>' argument missing\n",
        REPORT,
      ),
    ).toBe("--format needs a value: markdown or json.\n");
    expect(
      usageErrorMessage(
        "error: option '--scope <scope>' argument missing\n",
        CHECK,
      ),
    ).toBe("--scope needs a value: changed or file.\n");
    expect(
      usageErrorMessage("error: option '--x <x>' argument missing\n", TOP),
    ).toBe("--x needs a value.\n");
  });

  it("words a missing argument", () => {
    expect(
      usageErrorMessage("error: missing required argument 'file'\n", CHECK),
    ).toBe("Which page? For example: tulis check docs/index.md\n");
  });

  it("words a missing page for fix", () => {
    expect(
      usageErrorMessage("error: missing required argument 'file'\n", {
        commandPath: "tulis fix",
        choices: {},
      }),
    ).toBe("Which page? For example: tulis fix docs/index.md\n");
  });

  it.each(["accept", "reject"])(
    "words a missing pair ID for variants %s",
    (action) => {
      expect(
        usageErrorMessage("error: missing required argument 'id'\n", {
          commandPath: `tulis variants ${action}`,
          choices: {},
        }),
      ).toBe("Which pair? See the list: tulis variants\n");
    },
  );

  it("words a missing folder for discover", () => {
    expect(
      usageErrorMessage("error: missing required argument 'folders'\n", {
        commandPath: "tulis discover",
        choices: {},
      }),
    ).toBe("Which folders? For example: tulis discover docs-repo\n");
  });

  it("words a missing check name for dismiss", () => {
    expect(
      usageErrorMessage("error: missing required argument 'check name'\n", {
        commandPath: "tulis dismiss",
        choices: {},
      }),
    ).toBe("Which check? Copy the name from a flag in tulis check.\n");
  });

  it("words extra arguments for dismiss", () => {
    expect(
      usageErrorMessage(
        "error: too many arguments for 'dismiss'. Expected 1 argument but got 2: a, b.\n",
        { commandPath: "tulis dismiss", choices: {} },
      ),
    ).toBe(`tulis dismiss dismisses one check at a time, but got "a b".\n`);
  });

  it("keeps commander's words for a command with no wording of its own", () => {
    expect(
      usageErrorMessage(
        "error: too many arguments for 'other'. Expected 1 argument but got 2: a, b.\n",
        { commandPath: "tulis other", choices: {} },
      ),
    ).toBe(
      "Too many arguments for 'other'. Expected 1 argument but got 2: a, b.\n",
    );
  });

  it("words extra arguments", () => {
    for (const command of ["accept", "reject"]) {
      expect(
        usageErrorMessage(
          `error: too many arguments for '${command}'. Expected 1 argument but got 2: a, b.\n`,
          { commandPath: `tulis variants ${command}`, choices: {} },
        ),
      ).toBe(
        `tulis variants ${command} takes one ID at a time, but got "a b".\n`,
      );
    }
    expect(
      usageErrorMessage(
        "error: too many arguments for 'index'. Expected 0 arguments but got 1: extra.\n",
        INDEX,
      ),
    ).toBe(`tulis index takes no arguments, but got "extra".\n`);
    expect(
      usageErrorMessage(
        "error: too many arguments for 'report'. Expected 0 arguments but got 2: a, b.\n",
        REPORT,
      ),
    ).toBe(`tulis report takes no arguments, but got "a b".\n`);
    expect(
      usageErrorMessage(
        "error: too many arguments for 'fix'. Expected 1 argument but got 2: a.md, b.md.\n",
        {
          commandPath: "tulis fix",
          choices: { "--scope": ["changed", "file"] },
        },
      ),
    ).toBe(`tulis fix takes one page, but got "a.md b.md".\n`);
  });

  it("drops the prefix and capitalises any other message", () => {
    expect(usageErrorMessage("error: something else went wrong\n", TOP)).toBe(
      "Something else went wrong\n",
    );
    expect(usageErrorMessage("already fine\n", TOP)).toBe("Already fine\n");
  });

  it("makes every echoed word safe", () => {
    const hostile = `a${ESC}[31m`;
    const raws = [
      `error: unknown command '${hostile}'\n`,
      `error: unknown option '--${hostile}'\n`,
      `error: option '--format <format>' argument '${hostile}' is invalid. Allowed choices are markdown, json.\n`,
      `error: too many arguments for 'index'. Expected 0 arguments but got 1: ${hostile}.\n`,
      `error: something '${hostile}'\n`,
      `error: unknown command 'x'\n(Did you mean ${hostile}?)\n`,
      `error: option '--${hostile} <x>' argument 'y' is invalid. Allowed choices are a, b.\n`,
      `error: option '--format <format>' argument 'y' is invalid. Allowed choices are a, ${hostile}.\n`,
      `error: option '--${hostile} <x>' argument missing\n`,
      `error: option '--mode <mode>' argument missing\n`,
    ];
    const context = {
      ...REPORT,
      choices: { ...REPORT.choices, "--mode": ["a", hostile] },
    };
    for (const raw of raws) {
      const text = usageErrorMessage(raw, context);
      expect(text).not.toContain(ESC);
      expect(text).toContain("a?[31m");
    }
  });

  it("handles odd input without throwing", () => {
    for (const raw of ["", "\n", "error: ", "error: unknown command '", "'"]) {
      expect(typeof usageErrorMessage(raw, TOP)).toBe("string");
    }
  });
});
