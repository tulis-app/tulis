import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NoProdRefError, type FixHunk } from "@tulis/pena";
import {
  fixArgumentText,
  fixChangedMessage,
  fixDiffLines,
  fixDoneLine,
  fixNextLines,
  fixNothingLine,
  fixNotSavedMessage,
  fixNotUtf8Message,
  fixPageLine,
} from "./fix-messages.js";
import { noProdRefMessage } from "./messages.js";

const ESC = String.fromCodePoint(0x1b);
const RLO = String.fromCodePoint(0x202e);

function hunk(
  beforeStart: number,
  before: string[],
  after: string[],
  afterStart = beforeStart,
): FixHunk {
  return { beforeStart, before, afterStart, after };
}

function hasUnsafe(text: string): boolean {
  for (const character of text) {
    if (character === ESC || character === RLO) return true;
  }
  return false;
}

const page = (left: number, argument = "a.md", scopeIsFile = false) => ({
  left,
  argument,
  scopeIsFile,
});

describe("fix messages", () => {
  it("counts the fixes, one and many", () => {
    expect(fixNotSavedMessage(1)).toBe("1 fix, not saved yet");
    expect(fixNotSavedMessage(1234)).toBe("1,234 fixes, not saved yet");
    expect(fixDoneLine(1, page(0))).toBe("1 fix saved.");
    expect(fixDoneLine(7, page(3))).toBe(
      "7 fixes saved. 3 flags need a person: tulis check a.md",
    );
    expect(fixNothingLine(page(0))).toBe("Nothing to fix.");
    expect(fixNothingLine(page(1, "a b.md", true))).toBe(
      'Nothing to fix. 1 flag needs a person: tulis check "a b.md" --scope file',
    );
  });

  it("puts the line number beside the lines taken out and put in", () => {
    expect(
      fixDiffLines([
        hunk(
          40,
          ["To login, open the portal."],
          ["To log in, open the portal."],
        ),
        hunk(52, ["old one", "old two"], ["new"]),
        hunk(60, [], ["added"]),
      ]),
    ).toEqual([
      "  Line 40   - To login, open the portal.",
      "            + To log in, open the portal.",
      "  Line 52   - old one",
      "            - old two",
      "            + new",
      "  Line 60   + added",
    ]);
  });

  it("shows neighbouring changed lines one at a time", () => {
    expect(fixDiffLines([hunk(17, ["a", "b"], ["A", "B"])])).toEqual([
      "  Line 17   - a",
      "            + A",
      "  Line 18   - b",
      "            + B",
    ]);
    expect(fixDiffLines([hunk(5, ["a", "b", "c"], ["A", "B", "C"])])).toEqual([
      "  Line 5    - a",
      "            + A",
      "  Line 6    - b",
      "            + B",
      "  Line 7    - c",
      "            + C",
    ]);
  });

  it("keeps a hunk that adds or removes a line together", () => {
    expect(fixDiffLines([hunk(3, ["a"], ["A", "new"])])).toEqual([
      "  Line 3    - a",
      "            + A",
      "            + new",
    ]);
    expect(fixDiffLines([hunk(8, ["a", "gone"], ["A"])])).toEqual([
      "  Line 8    - a",
      "            - gone",
      "            + A",
    ]);
  });

  it("leaves out a line that did not change, and keeps the numbers", () => {
    expect(
      fixDiffLines([hunk(9, ["a", "same", "c"], ["A", "same", "C"])]),
    ).toEqual([
      "  Line 9    - a",
      "            + A",
      "  Line 11   - c",
      "            + C",
    ]);
  });

  it("lines up line numbers over 1,000", () => {
    expect(
      fixDiffLines([hunk(7, ["x"], ["X"]), hunk(1233, ["a", "b"], ["A", "B"])]),
    ).toEqual([
      "  Line 7      - x",
      "              + X",
      "  Line 1,233  - a",
      "              + A",
      "  Line 1,234  - b",
      "              + B",
    ]);
  });

  it("makes terminal codes and bidi characters in a diff line and the path safe", () => {
    const lines = fixDiffLines([hunk(1, [`a${ESC}[2Jb${RLO}`], [`c${ESC}d`])]);
    for (const line of lines) expect(hasUnsafe(line)).toBe(false);
    expect(lines.join("\n")).toContain("- a");
    expect(hasUnsafe(fixPageLine(`d${ESC}[31m${RLO}.md`))).toBe(false);
  });

  it("cuts a very long diff line", () => {
    const [removed] = fixDiffLines([hunk(1, ["x".repeat(5000)], ["y"])]);
    expect(removed?.length).toBeLessThan(2100);
  });

  it("leaves a plain argument as typed and quotes any other", () => {
    expect(fixArgumentText("docs/a_b-c.md")).toBe("docs/a_b-c.md");
    expect(fixArgumentText("docs\\a.md")).toBe("docs\\a.md");
    expect(fixArgumentText("my docs/a.md")).toBe('"my docs/a.md"');
    expect(fixArgumentText("a&b.md")).toBe("<page>");
    const accent = String.fromCodePoint(0xe9);
    expect(fixArgumentText(`${accent}.md`)).toBe(`"${accent}.md"`);
    expect(fixArgumentText("")).toBe("");
  });

  it("puts no name in a command when printing it would change it", () => {
    expect(fixArgumentText(`a${ESC}[31m${RLO}.md`)).toBe("<page>");
    expect(fixArgumentText(`${"a".repeat(300)}.md`)).toBe("<page>");
    const longest = `${"a".repeat(297)}.md`;
    expect(fixArgumentText(longest)).toBe(longest);
  });

  it.each(" ()[]{};,'+=@#~:".split(""))(
    "quotes a name that holds %j",
    (character) => {
      const name = `a${character}b.md`;
      expect(fixArgumentText(name)).toBe(`"${name}"`);
    },
  );

  it.each([
    "&",
    "$",
    "`",
    '"',
    "!",
    "%",
    "^",
    "*",
    "?",
    "|",
    "<",
    ">",
    String.fromCodePoint(0x201c),
    String.fromCodePoint(0x201d),
    String.fromCodePoint(0x201e),
  ])("puts no name that holds %j in a command", (character) => {
    expect(fixArgumentText(`a${character}b.md`)).toBe("<page>");
  });

  it("quotes letters, marks and digits of any script", () => {
    // Greek, a Devanagari letter with its mark, and an Arabic-Indic digit.
    const name = `${String.fromCodePoint(0x3a9, 0x915, 0x93f, 0x663)}.md`;
    expect(fixArgumentText(name)).toBe(`"${name}"`);
  });

  it("never lets a name end with a backslash", () => {
    expect(fixArgumentText("a b\\")).toBe("<page>");
    expect(fixArgumentText("a\\")).toBe("<page>");
    expect(fixArgumentText("a \\b.md")).toBe('"a \\b.md"');
  });

  it("prints <page> in every command, with the flags it would have had", () => {
    expect(fixNextLines(page(1, "$x.md", true))).toEqual([
      "  Save them     tulis fix <page> --scope file --write",
      "  See the rest  tulis check <page> --scope file  (1 flag needs a person)",
    ]);
    expect(fixNextLines(page(0, "-$x.md"))).toEqual([
      "  Save them  tulis fix --write -- <page>",
    ]);
    expect(fixNothingLine(page(1, "$x.md"))).toContain("tulis check <page>");
    expect(fixDoneLine(1, page(1, "$x.md"))).toContain("tulis check <page>");
  });

  it("keeps a long diff line whole up to 2000 characters", () => {
    const long = "x".repeat(1500);
    expect(fixDiffLines([hunk(1, [long], ["y"])])[0]).toBe(
      `  Line 1    - ${long}`,
    );
  });

  it("tells how to save the fixes and see the rest, carrying --scope file", () => {
    expect(fixNextLines(page(0, "docs/a.md"))).toEqual([
      "  Save them  tulis fix docs/a.md --write",
    ]);
    expect(fixNextLines(page(3, "my a.md", true))).toEqual([
      '  Save them     tulis fix "my a.md" --scope file --write',
      '  See the rest  tulis check "my a.md" --scope file  (3 flags need a person)',
    ]);
  });

  it("puts options first and -- before a page name that starts with a dash", () => {
    expect(fixNextLines(page(1, "--write.md"))).toEqual([
      "  Save them     tulis fix --write -- --write.md",
      "  See the rest  tulis check -- --write.md  (1 flag needs a person)",
    ]);
    expect(fixNextLines(page(0, "-a.md", true))).toEqual([
      "  Save them  tulis fix --scope file --write -- -a.md",
    ]);
  });

  it("explains a refused save and makes the path safe", () => {
    expect(fixChangedMessage("a.md")).toBe(
      "Not saved: a.md changed during the check. Run it again.",
    );
    expect(fixNotUtf8Message("a.md")).toBe(
      "Not saved: a.md isn't valid UTF-8, and saving would change it. Save it as UTF-8 first.",
    );
    const bad = `a${ESC}${RLO}.md`;
    expect(hasUnsafe(fixChangedMessage(bad))).toBe(false);
    expect(hasUnsafe(fixNotUtf8Message(bad))).toBe(false);
    expect(hasUnsafe(fixDoneLine(1, page(1, bad)))).toBe(false);
    expect(hasUnsafe(fixNothingLine(page(1, bad)))).toBe(false);
    expect(hasUnsafe(fixNextLines(page(1, bad)).join(" "))).toBe(false);
  });
});

describe.skipIf(process.platform === "win32")(
  "a printed command pasted into sh",
  () => {
    // Every name here would run "touch pwned", write a file or read one if the
    // shell took part of it as more than text.
    const QUOTED = [
      "a;touch pwned;.md",
      "(touch pwned).md",
      "a\\ ; touch pwned.md",
      "it's; touch pwned '.md",
      "#touch pwned.md",
      "{a,b} ~ [ab] = @ + ,.md",
      "-a;touch pwned.md",
    ];
    const WITHHELD = [
      "a&touch pwned&.md",
      "a && touch pwned.md",
      "$(touch pwned).md",
      "`touch pwned`.md",
      'a";touch pwned;".md',
      'a"$(touch pwned)".md',
      "-$(touch pwned).md",
      "a|touch pwned.md",
      "a>pwned.md",
      "${IFS}a.md",
      "a.md\ntouch pwned",
      "a.md\\",
    ];

    /** What `tulis` got, and the files left in an empty folder afterwards. */
    function paste(command: string): { args: string[]; files: string[] } {
      const folder = mkdtempSync(join(tmpdir(), "tulis-paste-"));
      try {
        // Stand-ins that print their arguments, each ended by a NUL.
        const script = `tulis() { printf '%s\\0' "$@"; }\ngit() { tulis "$@"; }\n${command}\n`;
        const run = spawnSync("sh", ["-c", script], {
          cwd: folder,
          encoding: "utf8",
        });
        return {
          args: run.stdout.split("\0").slice(0, -1),
          files: readdirSync(folder),
        };
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    }

    function saveCommand(name: string): string {
      const [line = ""] = fixNextLines(page(0, name));
      return line.slice(line.indexOf("tulis "));
    }

    function fetchCommand(branch: string): string {
      const message = noProdRefMessage(new NoProdRefError(branch, []));
      return message.slice(
        message.indexOf("git fetch"),
        message.lastIndexOf(", or set"),
      );
    }

    // git accepts every one of these as a branch name.
    const QUOTED_BRANCHES = ["a;b", "(a)", "a;b'", "#a", "{a,b}", "a=b@c+d,e"];
    const WITHHELD_BRANCHES = [
      "a;$(>pwned)",
      "a;`>pwned`",
      'a";>pwned;"',
      "a&&b",
      "a&>pwned",
      "a|>pwned",
      "a;>pwned",
    ];

    it("runs a branch name that is pasted as it stands", () => {
      expect(paste("git fetch origin a;>pwned").files).toEqual(["pwned"]);
    });

    it.each(QUOTED_BRANCHES)(
      "passes the branch %j on as one name",
      (branch) => {
        expect(paste(fetchCommand(branch))).toEqual({
          args: ["fetch", "origin", branch],
          files: [],
        });
      },
    );

    it.each(WITHHELD_BRANCHES)("runs nothing for the branch %j", (branch) => {
      const command = fetchCommand(branch);
      expect(command).toBe("git fetch origin <branch>");
      expect(paste(command).files).toEqual([]);
    });

    it("runs what it quotes when the quoting is only double quotes", () => {
      const { files } = paste('tulis fix "$(touch pwned).md" --write');
      expect(files).toEqual(["pwned"]);
    });

    it.each(QUOTED)("passes %j on as one name and runs nothing", (name) => {
      const expected = name.startsWith("-")
        ? ["fix", "--write", "--", name]
        : ["fix", name, "--write"];
      expect(paste(saveCommand(name))).toEqual({ args: expected, files: [] });
    });

    it.each(WITHHELD)("runs nothing for %j", (name) => {
      const command = saveCommand(name);
      expect(command).toContain("<page>");
      expect(paste(command).files).toEqual([]);
    });
  },
);
