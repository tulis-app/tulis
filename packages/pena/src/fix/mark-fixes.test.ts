import { expectLinearTime } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import { createAdmonitionLabelFormatExtractor } from "../admonitions/admonition-label-format-extractor.js";
import type { CheckFlag } from "../checker/check-model.js";
import { createExtractorRegistry } from "../extract/registry.js";
import { runExtractors } from "../extract/run-extractors.js";
import { createHeadingEndPunctExtractor } from "../headings/heading-end-punct-extractor.js";
import { prepareDoc } from "../prepare/prepare-doc.js";
import { createStepEndPunctExtractor } from "../procedures/step-end-punct-extractor.js";
import { flagOf, outcomeOf } from "../test-support/fix-fixtures.js";
import { createUiFormatExtractor } from "../ui-labels/ui-format-extractor.js";
import { applyFixEdits } from "./apply-fix-edits.js";
import { markFixEdits } from "./mark-fixes.js";
import { planPageFixes } from "./plan-page-fixes.js";

const STEP = "procedure.step-end-punct";
const HEADING = "heading.end-punct";
const UI = "ui.format";
const NOTE = "admonition.label-format";

const REGISTRY = createExtractorRegistry([
  createStepEndPunctExtractor(),
  createHeadingEndPunctExtractor(),
  createUiFormatExtractor(),
  createAdmonitionLabelFormatExtractor(),
]);

/**
 * A flag the way the checker makes it: the real observation of the page
 * (the first one of the check whose text holds `contains`), with the house
 * style's winner.
 */
function flagFor(
  text: string,
  dimension: string,
  winner: string,
  contains?: string,
): CheckFlag {
  const doc = prepareDoc(text, "markdown");
  if (doc.kind !== "prepared") throw new Error("page not prepared");
  const result = runExtractors(REGISTRY, doc);
  expect(result.problems).toEqual([]);
  const found = result.observations.find(
    (o) =>
      o.dimension === dimension &&
      (contains === undefined ||
        text.slice(o.range.start, o.range.end).includes(contains)),
  );
  if (found === undefined) throw new Error(`no ${dimension} observation`);
  return flagOf(
    dimension,
    found.value,
    winner,
    found.range.start,
    found.range.end,
  );
}

/** A flag over `needle`, which is proven to be in the page. */
function flagOver(
  text: string,
  needle: string,
  dimension: string,
  value: string,
  winner: string,
): CheckFlag {
  const start = text.indexOf(needle);
  expect(start).toBeGreaterThanOrEqual(0);
  return flagOf(dimension, value, winner, start, start + needle.length);
}

function applied(text: string, flag: CheckFlag): string | undefined {
  const edits = markFixEdits(flag, text);
  if (edits === undefined) return undefined;
  for (const edit of edits)
    expect(edit.checkId).toBe(flag.observation.dimension);
  return applyFixEdits(text, edits);
}

/** The page after the fix of its real flag, or undefined when left alone. */
function fixed(
  text: string,
  dimension: string,
  winner: string,
  contains?: string,
): string | undefined {
  return applied(text, flagFor(text, dimension, winner, contains));
}

type Case = readonly [string, string, string, string];

describe("step end punctuation", () => {
  const adding: readonly Case[] = [
    ["plain text", "1. Save the file\n", "1. Save the file.\n", ""],
    [
      "bold in the middle",
      "1. Select **Save** in the menu\n",
      "1. Select **Save** in the menu.\n",
      "",
    ],
    [
      "a step ending in bold",
      "1. Click **Save**\n",
      "1. Click **Save**.\n",
      "",
    ],
    [
      "a link",
      "1. Run [the script](https://x.test/a)\n",
      "1. Run [the script](https://x.test/a).\n",
      "",
    ],
    ["an image", "1. Use ![img](a.png)\n", "1. Use ![img](a.png).\n", ""],
    ["inline code", "1. Run `ls`\n", "1. Run `ls`.\n", ""],
    [
      "a closing paren",
      "1. Click Cancel (optional)\n",
      "1. Click Cancel (optional).\n",
      "",
    ],
    ["emphasis", "1. Open the *file*\n", "1. Open the *file*.\n", ""],
    ["a straight quote", '1. Click "Cancel"\n', '1. Click "Cancel".\n', ""],
    ["trailing spaces kept", "1. Save the file \n", "1. Save the file. \n", ""],
    ["trailing tabs kept", "1. Save the file\t\n", "1. Save the file.\t\n", ""],
    [
      "CRLF",
      "1. Save the file\r\n2. Next step.\r\n",
      "1. Save the file.\r\n2. Next step.\r\n",
      "",
    ],
    ["no newline at the end", "1. Save the file", "1. Save the file.", ""],
  ];
  it.each(adding)("adds a period after %s", (_name, text, expected) => {
    expect(fixed(text, STEP, "period")).toBe(expected);
  });

  it("adds a period after a curly closing quote", () => {
    const close = String.fromCodePoint(0x201d);
    const open = String.fromCodePoint(0x201c);
    const text = `1. Click ${open}OK${close}\n`;
    expect(fixed(text, STEP, "period")).toBe(`1. Click ${open}OK${close}.\n`);
  });

  it("makes one insertion", () => {
    const text = "1. Run [the script](https://x.test/a)\n";
    const edits = markFixEdits(flagFor(text, STEP, "period"), text);
    expect(edits).toHaveLength(1);
    expect(edits?.[0]?.range.start).toBe(edits?.[0]?.range.end);
    expect(text.slice(0, edits?.[0]?.range.start)).toBe(
      "1. Run [the script](https://x.test/a)",
    );
  });

  const beforeMarks: readonly [string, string, string, string][] = [
    [
      "a straight quote",
      '1. Click "Cancel"\n',
      'Click "Cancel',
      '1. Click "Cancel".\n',
    ],
    [
      "a single quote",
      "1. Click 'Cancel'\n",
      "Click 'Cancel",
      "1. Click 'Cancel'.\n",
    ],
    [
      "a paren",
      "1. Click Cancel (optional)\n",
      "Click Cancel (optional",
      "1. Click Cancel (optional).\n",
    ],
    [
      "a bracket",
      "1. Click [Cancel]\n",
      "Click [Cancel",
      "1. Click [Cancel].\n",
    ],
    ["a backtick", "1. Run `ls`\n", "Run `ls", "1. Run `ls`.\n"],
    ["bold", "1. Click **Save**\n", "Click **Save", "1. Click **Save**.\n"],
    [
      "underscore bold",
      "1. Click __Save__\n",
      "Click __Save",
      "1. Click __Save__.\n",
    ],
    [
      "underscore emphasis",
      "1. Open _file_\n",
      "Open _file",
      "1. Open _file_.\n",
    ],
  ];
  it.each(beforeMarks)(
    "skips marks that follow the range: %s",
    (_name, text, needle, expected) => {
      const flag = flagOver(text, needle, STEP, "none", "period");
      expect(applied(text, flag)).toBe(expected);
    },
  );

  it("skips curly closing marks that follow the range", () => {
    const double = String.fromCodePoint(0x201d);
    const single = String.fromCodePoint(0x2019);
    const a = `1. Say ${String.fromCodePoint(0x201c)}hi${double}\n`;
    expect(
      applied(
        a,
        flagOver(
          a,
          `Say ${String.fromCodePoint(0x201c)}hi`,
          STEP,
          "none",
          "period",
        ),
      ),
    ).toBe(`1. Say ${String.fromCodePoint(0x201c)}hi${double}.\n`);
    const b = `1. Say ${String.fromCodePoint(0x2018)}hi${single}\n`;
    expect(
      applied(
        b,
        flagOver(
          b,
          `Say ${String.fromCodePoint(0x2018)}hi`,
          STEP,
          "none",
          "period",
        ),
      ),
    ).toBe(`1. Say ${String.fromCodePoint(0x2018)}hi${single}.\n`);
  });

  it("skips a reference link tail", () => {
    const text = "1. Run [the script][ref]\n\n[ref]: https://x.test\n";
    const flag = flagOver(text, "Run [the script", STEP, "none", "period");
    expect(applied(text, flag)).toBe(
      "1. Run [the script][ref].\n\n[ref]: https://x.test\n",
    );
  });

  const refused: readonly [string, string, string][] = [
    [
      "two trailing spaces (a hard break)",
      "1. Save the file  \n   then\n",
      "Save the file",
    ],
    [
      "a trailing backslash (a hard break)",
      "1. Save the file\\\n   then\n",
      "Save the file",
    ],
    [
      "more words after the range",
      "1. Save the file and more\n",
      "Save the file",
    ],
    ["a link tail with a space", "1. Run [a](b c)\n", "Run [a"],
    ["a link tail that never closes", "1. Run [a](b\n", "Run [a"],
    ["a reference tail that never closes", "1. Run [a][b\n", "Run [a"],
    ["a question mark", "1. Is it saved?\n", "Is it saved?"],
    ["a colon", "1. Run this:\n", "Run this:"],
    ["an exclamation mark", "1. Save it!\n", "Save it!"],
    [
      "an ellipsis character",
      `1. Wait${String.fromCodePoint(0x2026)}\n`,
      "Wait",
    ],
  ];
  it.each(refused)("leaves a step with %s", (_name, text, needle) => {
    const whole = needle.length === 0 ? text : needle;
    const flag = flagOver(text, whole, STEP, "none", "period");
    expect(applied(text, flag)).toBeUndefined();
  });

  const removing: readonly Case[] = [
    ["code", "1. Select `Apply`.\n", "1. Select `Apply`\n", ""],
    ["bold", "1. Click **Save**.\n", "1. Click **Save**\n", ""],
    ["plain text", "1. Save the file.\n", "1. Save the file\n", ""],
    ["CRLF", "1. Save the file.\r\n", "1. Save the file\r\n", ""],
  ];
  it.each(removing)("removes the period after %s", (_name, text, expected) => {
    expect(fixed(text, STEP, "none")).toBe(expected);
  });

  it("removes a period before a closing quote, paren and bold", () => {
    const quoted = '1. Say "hi."\n';
    expect(
      applied(quoted, flagOver(quoted, 'Say "hi."', STEP, "period", "none")),
    ).toBe('1. Say "hi"\n');
    const paren = "1. Save it (optional.)\n";
    expect(
      applied(
        paren,
        flagOver(paren, "Save it (optional.)", STEP, "period", "none"),
      ),
    ).toBe("1. Save it (optional)\n");
    const bold = "1. Save **it.**\n";
    expect(
      applied(bold, flagOver(bold, "Save **it.**", STEP, "period", "none")),
    ).toBe("1. Save **it**\n");
  });

  it("removes only the period", () => {
    const text = "1. Select `Apply`.\n";
    const edits = markFixEdits(flagFor(text, STEP, "none"), text);
    expect(edits?.map((e) => text.slice(e.range.start, e.range.end))).toEqual([
      ".",
    ]);
  });

  it("leaves an ellipsis", () => {
    const text = "1. Wait...\n";
    expect(
      applied(text, flagOver(text, "Wait...", STEP, "period", "none")),
    ).toBeUndefined();
  });

  it("leaves a range that does not end in a period", () => {
    const text = "1. Save the file\n";
    expect(
      applied(text, flagOver(text, "Save the file", STEP, "period", "none")),
    ).toBeUndefined();
  });

  it("leaves a winner it does not fix", () => {
    const text = "1. Save the file\n";
    expect(
      applied(text, flagOver(text, "Save the file", STEP, "none", "none")),
    ).toBeUndefined();
    expect(
      applied(text, flagOver(text, "Save the file", STEP, "none", "colon")),
    ).toBeUndefined();
  });
});

describe("heading end punctuation", () => {
  const cases: readonly [string, string, string, string][] = [
    [
      "a colon to none",
      "# Install the tool:\n",
      "none",
      "# Install the tool\n",
    ],
    ["a period to none", "## Setup.\n", "none", "## Setup\n"],
    ["none to a period", "## Plain\n", "period", "## Plain.\n"],
    ["none to a colon", "## Plain\n", "colon", "## Plain:\n"],
    ["a period to a colon", "## Setup.\n", "colon", "## Setup:\n"],
    ["a colon to a period", "## Setup:\n", "period", "## Setup.\n"],
    ["emphasis, a colon to none", "## **Setup:**\n", "none", "## **Setup**\n"],
    ["emphasis, a period to none", "## *Setup.*\n", "none", "## *Setup*\n"],
    ["emphasis, none to a colon", "## **Setup**\n", "colon", "## **Setup**:\n"],
    [
      "emphasis, a colon to a period",
      "## **Setup:**\n",
      "period",
      "## **Setup.**\n",
    ],
    ["trailing spaces kept", "## Plain  \n", "colon", "## Plain:  \n"],
    [
      "CRLF, none to a colon",
      "## Plain\r\n\r\ntext\r\n",
      "colon",
      "## Plain:\r\n\r\ntext\r\n",
    ],
    [
      "CRLF, a colon to none",
      "## Setup:\r\n\r\ntext\r\n",
      "none",
      "## Setup\r\n\r\ntext\r\n",
    ],
    ["a setext heading", "Plain\n=====\n", "colon", "Plain:\n=====\n"],
    ["a heading at the end of the page", "## Plain", "period", "## Plain."],
  ];
  it.each(cases)("fixes %s", (_name, text, winner, expected) => {
    expect(fixed(text, HEADING, winner)).toBe(expected);
  });

  it("deletes only the mark", () => {
    const text = "## **Setup:**\n";
    const edits = markFixEdits(flagFor(text, HEADING, "none"), text);
    expect(edits?.map((e) => text.slice(e.range.start, e.range.end))).toEqual([
      ":",
    ]);
  });

  it("reads emphasis marks that sit inside the range", () => {
    const text = "## **Setup:**\n";
    expect(
      applied(text, flagOver(text, "**Setup:**", HEADING, "colon", "none")),
    ).toBe("## **Setup**\n");
    expect(
      applied(text, flagOver(text, "**Setup:**", HEADING, "colon", "period")),
    ).toBe("## **Setup.**\n");
  });

  it("leaves an ellipsis", () => {
    const text = "## Wait...\n";
    expect(
      applied(text, flagOver(text, "Wait...", HEADING, "period", "none")),
    ).toBeUndefined();
    expect(
      applied(text, flagOver(text, "Wait...", HEADING, "period", "colon")),
    ).toBeUndefined();
  });

  it("leaves a heading with closing hashes", () => {
    const text = "## Plain ##\n";
    expect(
      applied(text, flagOver(text, "Plain", HEADING, "none", "period")),
    ).toBeUndefined();
  });

  it("leaves a heading that ends in another mark", () => {
    const text = "## Why?\n";
    expect(
      applied(text, flagOver(text, "Why?", HEADING, "none", "colon")),
    ).toBeUndefined();
  });

  it("leaves text that does not match the value", () => {
    const text = "## Plain\n";
    expect(
      applied(text, flagOver(text, "Plain", HEADING, "colon", "none")),
    ).toBeUndefined();
    expect(
      applied(text, flagOver(text, "Plain", HEADING, "period", "colon")),
    ).toBeUndefined();
  });

  it("leaves a winner or value it does not know", () => {
    const text = "## Plain.\n";
    expect(
      applied(text, flagOver(text, "Plain.", HEADING, "period", "other")),
    ).toBeUndefined();
    expect(
      applied(text, flagOver(text, "Plain.", HEADING, "other", "none")),
    ).toBeUndefined();
    expect(
      applied(text, flagOver(text, "Plain.", HEADING, "period", "period")),
    ).toBeUndefined();
  });
});

describe("UI label format", () => {
  const cases: readonly [string, string, string, string][] = [
    [
      "bold to quotes",
      "Select **Save** now.\n",
      "quotes",
      'Select "Save" now.\n',
    ],
    ["bold to code", "Select **Save** now.\n", "code", "Select `Save` now.\n"],
    [
      "quotes to bold",
      'Click "Cancel" now.\n',
      "bold",
      "Click **Cancel** now.\n",
    ],
    [
      "quotes to code",
      'Click "Cancel" now.\n',
      "code",
      "Click `Cancel` now.\n",
    ],
    [
      "code to bold",
      "Select `Apply` now.\n",
      "bold",
      "Select **Apply** now.\n",
    ],
    [
      "code to quotes",
      "Select `Apply` now.\n",
      "quotes",
      'Select "Apply" now.\n',
    ],
    [
      "underscore bold to quotes",
      "Select __Save__ now.\n",
      "quotes",
      'Select "Save" now.\n',
    ],
    [
      "underscore bold to code",
      "Select __Save__ now.\n",
      "code",
      "Select `Save` now.\n",
    ],
    [
      "a label of two words",
      "Select **Save as** now.\n",
      "code",
      "Select `Save as` now.\n",
    ],
    [
      "a label at the end of a list step",
      "1. Click **Save**\n",
      "quotes",
      '1. Click "Save"\n',
    ],
    ["CRLF", "Select **Save** now.\r\n", "quotes", 'Select "Save" now.\r\n'],
  ];
  it.each(cases)("changes %s", (_name, text, winner, expected) => {
    expect(fixed(text, UI, winner)).toBe(expected);
  });

  it("changes curly quotes", () => {
    const open = String.fromCodePoint(0x201c);
    const close = String.fromCodePoint(0x201d);
    const text = `Click ${open}OK${close} now.\n`;
    expect(fixed(text, UI, "bold")).toBe("Click **OK** now.\n");
    expect(fixed(text, UI, "code")).toBe("Click `OK` now.\n");
  });

  it("changes single quotes by hand-made range", () => {
    const text = "Click 'Cancel' now.\n";
    expect(
      applied(text, flagOver(text, "Click 'Cancel'", UI, "quotes", "bold")),
    ).toBe("Click **Cancel** now.\n");
    const open = String.fromCodePoint(0x2018);
    const close = String.fromCodePoint(0x2019);
    const curly = `Click ${open}Cancel${close} now.\n`;
    expect(
      applied(
        curly,
        flagOver(curly, `Click ${open}Cancel${close}`, UI, "quotes", "code"),
      ),
    ).toBe("Click `Cancel` now.\n");
  });

  it("leaves an apostrophe inside a word", () => {
    const text = "Click 'don't' now.\n";
    expect(
      applied(text, flagOver(text, "Click 'don't'", UI, "quotes", "bold")),
    ).toBeUndefined();
  });

  it("changes the second of two labels only", () => {
    const text = "Select **Save** and click **Cancel** now.\n";
    expect(fixed(text, UI, "quotes", "Cancel")).toBe(
      'Select **Save** and click "Cancel" now.\n',
    );
  });

  it("makes two edits, on the marks only", () => {
    const text = "Select **Save** now.\n";
    const edits = markFixEdits(flagFor(text, UI, "code"), text);
    expect(edits?.map((e) => text.slice(e.range.start, e.range.end))).toEqual([
      "**",
      "**",
    ]);
  });

  it("changes a code span with a longer fence", () => {
    const text = "Select ``Save`` now.\n";
    expect(
      applied(text, flagOver(text, "Select ``Save``", UI, "code", "quotes")),
    ).toBe('Select "Save" now.\n');
  });

  const refused: readonly [string, string, string, string, string][] = [
    [
      "bold marks with no verb before them",
      "**Save** now.\n",
      "**Save**",
      "bold",
      "code",
    ],
    [
      "code marks with no verb before them",
      "`Save` now.\n",
      "`Save`",
      "code",
      "bold",
    ],
    [
      "a star right before the opening mark",
      "Select ***Save** now.\n",
      "Select ***Save**",
      "bold",
      "code",
    ],
    [
      "a star right after the closing mark",
      "Select **Save*** now.\n",
      "Select **Save**",
      "bold",
      "code",
    ],
    [
      "a backtick right after the closing code mark",
      "Select ``Save``` now.\n",
      "Select ``Save``",
      "code",
      "bold",
    ],
    [
      "a lone carriage return in a code label",
      "Select `a\rb` now.\n",
      "Select `a\rb`",
      "code",
      "quotes",
    ],
    [
      "a space at the start of a label going to bold",
      "Select ` Save` now.\n",
      "Select ` Save`",
      "code",
      "bold",
    ],
    [
      "a space at the end of a label going to bold",
      "Select `Save ` now.\n",
      "Select `Save `",
      "code",
      "bold",
    ],
    ["a plain label", "Select `Save` now.\n", "Select `Save`", "plain", "bold"],
    [
      "a label in a shortcode",
      "Select `Save` now.\n",
      "Select `Save`",
      "hugo-shortcode",
      "code",
    ],
    [
      "a line break in a code label",
      "Select `a\nb` now.\n",
      "Select `a\nb`",
      "code",
      "bold",
    ],
    [
      "a backtick in a label going to code",
      "Select **a`b** now.\n",
      "Select **a`b**",
      "bold",
      "code",
    ],
    [
      "a backtick in a label going to code, from quotes",
      'Select "a`b" now.\n',
      'Select "a`b"',
      "quotes",
      "code",
    ],
    [
      "a quote in a label going to quotes",
      'Select **a"b** now.\n',
      'Select **a"b**',
      "bold",
      "quotes",
    ],
    [
      "a star in a label going to bold",
      'Select "a*b" now.\n',
      'Select "a*b"',
      "quotes",
      "bold",
    ],
    [
      "a label with spaces at its ends going to bold",
      "Select ` a ` now.\n",
      "Select ` a `",
      "code",
      "bold",
    ],
    [
      "a label with a line break",
      "Select **a\nb** now.\n",
      "Select **a\nb**",
      "bold",
      "code",
    ],
    [
      "no opening mark",
      "Select Save** now.\n",
      "Select Save**",
      "bold",
      "code",
    ],
    [
      "no opening code mark",
      "Select Save` now.\n",
      "Select Save`",
      "code",
      "bold",
    ],
    [
      "no opening quote",
      'Select Save" now.\n',
      'Select Save"',
      "quotes",
      "bold",
    ],
    ["an empty label", "Select **** now.\n", "Select ****", "bold", "code"],
    [
      "a longer run of stars",
      "Select ***Save*** now.\n",
      "Select ***Save**",
      "bold",
      "code",
    ],
    [
      "a longer run of backticks",
      "Select ```Save``` now.\n",
      "Select ```Save``",
      "code",
      "bold",
    ],
    [
      "a range that ends in plain text",
      "Select Save now.\n",
      "Select Save",
      "bold",
      "code",
    ],
    [
      "a label with a mark of a different length",
      "Select ``Save` now.\n",
      "Select ``Save`",
      "code",
      "bold",
    ],
    [
      "plain as the value",
      "Select Save now.\n",
      "Select Save",
      "plain",
      "bold",
    ],
    [
      "plain as the winner",
      "Select **Save** now.\n",
      "Select **Save**",
      "bold",
      "plain",
    ],
    [
      "hugo-shortcode as the value",
      "Select Save now.\n",
      "Select Save",
      "hugo-shortcode",
      "bold",
    ],
    [
      "hugo-shortcode as the winner",
      "Select **Save** now.\n",
      "Select **Save**",
      "bold",
      "hugo-shortcode",
    ],
    [
      "the same format",
      "Select **Save** now.\n",
      "Select **Save**",
      "bold",
      "bold",
    ],
  ];
  it.each(refused)("leaves %s", (_name, text, needle, value, winner) => {
    expect(
      applied(text, flagOver(text, needle, UI, value, winner)),
    ).toBeUndefined();
  });
});

describe("note label format", () => {
  const pages: Record<string, string> = {
    "title-case-colon": "> **Note:** hi\n",
    "title-case-colon-outside": "> **Note**: hi\n",
    "upper-case-colon": "> **NOTE:** hi\n",
    "upper-case-colon-outside": "> **NOTE**: hi\n",
    "title-case": "> **Note** hi\n",
  };
  const cases: readonly [string, string, string, string][] = [
    [
      "a colon inside, to upper case",
      "title-case-colon",
      "upper-case-colon",
      "> **NOTE:** hi\n",
    ],
    [
      "a colon inside, to no colon",
      "title-case-colon",
      "title-case",
      "> **Note** hi\n",
    ],
    [
      "a colon outside, to upper case",
      "title-case-colon-outside",
      "upper-case-colon",
      "> **NOTE**: hi\n",
    ],
    [
      "a colon outside, to no colon",
      "title-case-colon-outside",
      "title-case",
      "> **Note** hi\n",
    ],
    [
      "upper case with a colon inside, to title case",
      "upper-case-colon",
      "title-case-colon",
      "> **Note:** hi\n",
    ],
    [
      "upper case with a colon inside, to no colon",
      "upper-case-colon",
      "title-case",
      "> **Note** hi\n",
    ],
    [
      "upper case with a colon outside, to title case",
      "upper-case-colon-outside",
      "title-case-colon",
      "> **Note**: hi\n",
    ],
    [
      "upper case with a colon outside, to no colon",
      "upper-case-colon-outside",
      "title-case",
      "> **Note** hi\n",
    ],
    [
      "no colon, to title case with a colon",
      "title-case",
      "title-case-colon",
      "> **Note:** hi\n",
    ],
    [
      "no colon, to upper case with a colon",
      "title-case",
      "upper-case-colon",
      "> **NOTE:** hi\n",
    ],
  ];
  it.each(cases)("fixes %s", (_name, page, winner, expected) => {
    const text = pages[page];
    if (text === undefined) throw new Error("unknown page");
    expect(fixed(text, NOTE, winner)).toBe(expected);
  });

  it("keeps CRLF", () => {
    expect(fixed("> **Note:** hi\r\n", NOTE, "upper-case-colon")).toBe(
      "> **NOTE:** hi\r\n",
    );
    expect(fixed("> **NOTE**: hi\r\n", NOTE, "title-case")).toBe(
      "> **Note** hi\r\n",
    );
  });

  it("works on a note that is not in a quote", () => {
    expect(fixed("**Note:** hi\n", NOTE, "upper-case-colon")).toBe(
      "**NOTE:** hi\n",
    );
  });

  it("replaces only the word's letters", () => {
    const text = "> **Note:** hi\n";
    const edits = markFixEdits(flagFor(text, NOTE, "upper-case-colon"), text);
    expect(edits?.map((e) => text.slice(e.range.start, e.range.end))).toEqual([
      "Note",
    ]);
  });

  it("deletes only the colon", () => {
    const text = "> **Note**: hi\n";
    const edits = markFixEdits(flagFor(text, NOTE, "title-case"), text);
    expect(edits?.map((e) => text.slice(e.range.start, e.range.end))).toEqual([
      ":",
    ]);
  });

  it("works with underscore marks", () => {
    const text = "> __Note:__ hi\n";
    const flag = flagOver(
      text,
      "__Note:__",
      NOTE,
      "title-case-colon",
      "title-case",
    );
    expect(applied(text, flag)).toBe("> __Note__ hi\n");
  });

  const refused: readonly [string, string, string, string][] = [
    [
      "a title case colon value on upper case text",
      "> **NOTE:** hi\n",
      "title-case-colon",
      "title-case",
    ],
    [
      "a value that does not match the page",
      "> **Note:** hi\n",
      "upper-case-colon",
      "title-case",
    ],
    [
      "a title case value on upper case text",
      "> **NOTE** hi\n",
      "title-case",
      "title-case-colon",
    ],
    [
      "an upper case value on title case text",
      "> **Note** hi\n",
      "upper-case-colon",
      "title-case",
    ],
    [
      "the same format",
      "> **Note:** hi\n",
      "title-case-colon",
      "title-case-colon",
    ],
    ["an unknown winner", "> **Note:** hi\n", "title-case-colon", "other"],
    [
      "a label that is not letters",
      "> **No te:** hi\n",
      "title-case-colon",
      "title-case",
    ],
    ["a label of digits", "> **12:** hi\n", "title-case-colon", "title-case"],
    [
      "a node that is not a strong one",
      "> *Note:* hi\n",
      "title-case-colon",
      "title-case",
    ],
  ];
  it.each(refused)("leaves %s", (_name, text, value, winner) => {
    const start = text.indexOf("*") === -1 ? 2 : text.indexOf("*");
    const stop = text.indexOf(" hi");
    const flag = flagOf(NOTE, value, winner, start, stop);
    expect(text.slice(start, stop).length).toBeGreaterThan(0);
    expect(markFixEdits(flag, text)).toBeUndefined();
  });

  it("leaves a mismatched mark pair", () => {
    const text = "> **Note:__ hi\n";
    const flag = flagOver(
      text,
      "**Note:__",
      NOTE,
      "title-case-colon",
      "title-case",
    );
    expect(applied(text, flag)).toBeUndefined();
  });
});

describe("markFixEdits", () => {
  it("returns undefined for a check it does not handle", () => {
    const text = "1. Save the file\n";
    expect(
      markFixEdits(flagOf("term.sign-in", "x", "y", 3, 7), text),
    ).toBeUndefined();
    expect(
      markFixEdits(flagOf("code.fence", "backticks", "tildes", 3, 7), text),
    ).toBeUndefined();
  });

  it("returns undefined for a range outside the page", () => {
    const text = "1. Save the file\n";
    expect(
      markFixEdits(flagOf(STEP, "none", "period", 3, 999), text),
    ).toBeUndefined();
    expect(
      markFixEdits(flagOf(STEP, "none", "period", 4, 4), text),
    ).toBeUndefined();
  });
});

describe("planPageFixes with mark fixes", () => {
  it("fixes a UI label and a step period on one step", () => {
    const text = '1. Click "Cancel" in the menu\n2. Next.\n';
    const plan = planPageFixes(
      {
        outcome: outcomeOf([
          flagFor(text, UI, "bold"),
          flagFor(text, STEP, "period", "menu"),
        ]),
        rewrites: [],
      },
      text,
    );
    expect(applyFixEdits(text, plan.edits)).toBe(
      "1. Click **Cancel** in the menu.\n2. Next.\n",
    );
    expect(plan.fixed).toBe(2);
    expect(plan.left).toBe(0);
  });

  it("fixes a label at the end of a step, with the period right after it", () => {
    const text = '1. Click "Cancel"\n2. Next.\n';
    const plan = planPageFixes(
      {
        outcome: outcomeOf([
          flagFor(text, UI, "bold"),
          flagFor(text, STEP, "period", "Cancel"),
        ]),
        rewrites: [],
      },
      text,
    );
    expect(applyFixEdits(text, plan.edits)).toBe(
      "1. Click **Cancel**.\n2. Next.\n",
    );
    expect(plan.fixed).toBe(2);
    expect(plan.left).toBe(0);
  });
});

describe("long input", () => {
  /** One very long line for each kind of fix, `size` characters each. */
  function fixLongLines(size: number): () => unknown {
    const stars = `1. Save${"*".repeat(size)}\n`;
    const tails = `1. Run [a${"](x)".repeat(size / 4)}\n`;
    const ended = `1. Save.${"*".repeat(size)}\n`;
    const heading = `## ${"a".repeat(size)}\n`;
    const bold = `Select **${"a ".repeat(size / 2)}** now.\n`;
    const code = `Select \`${"a``b".repeat(size / 4)}\` now.\n`;
    const flags: readonly [string, CheckFlag, number][] = [
      [stars, flagOver(stars, "Save", STEP, "none", "period"), 1],
      [ended, flagOver(ended, ended.slice(3, -1), STEP, "period", "none"), 1],
      [tails, flagOver(tails, "Run [a", STEP, "none", "period"), 1],
      [
        heading,
        flagOver(heading, "a".repeat(size), HEADING, "none", "colon"),
        1,
      ],
      [bold, flagOver(bold, bold.slice(0, -6), UI, "bold", "code"), 2],
      [code, flagOver(code, code.slice(0, -6), UI, "code", "quotes"), 2],
    ];
    return () => {
      for (const [text, flag, count] of flags) {
        if (markFixEdits(flag, text)?.length !== count) {
          throw new Error("the line was not fixed");
        }
      }
      return flags;
    };
  }

  // Growth check: eight times more text may take about eight times longer.
  // Limits sit far above the local time (a few milliseconds), so a slow runner
  // passes and a rescan for each closing mark fails.
  it(
    "fixes longer lines in step with their length",
    { timeout: 30_000 },
    () => {
      expectLinearTime({
        prepare: fixLongLines,
        probe: { size: 100_000, limitMs: 300 },
        sizes: [12_000, 24_000, 96_000],
        smallLimitMs: 100,
        largeLimitMs: 300,
        slack: 4,
        floorMs: 100,
      });
    },
  );
});
