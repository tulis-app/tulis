import { expectLinearTime } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import { createCodeFenceExtractor } from "../code-blocks/code-fence-extractor.js";
import { createCodeLangNameExtractor } from "../code-blocks/code-lang-name-extractor.js";
import { createCodeShellPromptExtractor } from "../code-blocks/code-shell-prompt-extractor.js";
import { createExtractorRegistry } from "../extract/registry.js";
import { runExtractors } from "../extract/run-extractors.js";
import { prepareDoc } from "../prepare/prepare-doc.js";
import { flagOf, outcomeOf } from "../test-support/fix-fixtures.js";
import { applyFixEdits } from "./apply-fix-edits.js";
import { codeBlockFixEdits } from "./code-block-fixes.js";
import { planPageFixes } from "./plan-page-fixes.js";

const REGISTRY = createExtractorRegistry([
  createCodeLangNameExtractor(),
  createCodeFenceExtractor(),
  createCodeShellPromptExtractor(),
]);

/**
 * Flags the way the checker makes them: the real observation of the page,
 * with the house style's winner. `value` overrides what the page has.
 */
function flagFor(
  text: string,
  dimension: string,
  winner: string,
  value?: string,
) {
  const doc = prepareDoc(text, "markdown");
  if (doc.kind !== "prepared") throw new Error("page not prepared");
  const result = runExtractors(REGISTRY, doc);
  expect(result.problems).toEqual([]);
  const found = result.observations.find((o) => o.dimension === dimension);
  if (found === undefined) {
    // The extractors skip this block: flag the whole page by hand.
    if (value === undefined) throw new Error(`no ${dimension} observation`);
    return flagOf(dimension, value, winner, 0, text.trimEnd().length);
  }
  return flagOf(
    dimension,
    value ?? found.value,
    winner,
    found.range.start,
    found.range.end,
  );
}

/** The page after the fix, or undefined when Tulis leaves the flag alone. */
function fixed(
  text: string,
  dimension: string,
  winner: string,
  value?: string,
): string | undefined {
  const flag = flagFor(text, dimension, winner, value);
  const edits = codeBlockFixEdits(flag, text);
  if (edits === undefined) return undefined;
  for (const edit of edits) expect(edit.checkId).toBe(dimension);
  return applyFixEdits(text, edits);
}

/** Like `fixed`, for a page that is one block, flagged without extractors. */
function fixedWhole(
  text: string,
  dimension: string,
  value: string,
  winner: string,
): string | undefined {
  const flag = flagOf(dimension, value, winner, 0, text.trimEnd().length);
  const edits = codeBlockFixEdits(flag, text);
  return edits === undefined ? undefined : applyFixEdits(text, edits);
}

const SHELL = "code.lang-name.shell";

describe("code language name", () => {
  const cases: readonly [string, string, string, string][] = [
    ["plain", "```sh\nls\n```\n", "shell", "```shell\nls\n```\n"],
    [
      "upper case in the page",
      "```Sh\nls\n```\n",
      "shell",
      "```shell\nls\n```\n",
    ],
    [
      "attributes after the name",
      '```sh title="x" {1}\nls\n```\n',
      "shell",
      '```shell title="x" {1}\nls\n```\n',
    ],
    ["tildes", "~~~sh\nls\n~~~\n", "shell", "~~~shell\nls\n~~~\n"],
    [
      "a space after the fence",
      "``` sh\nls\n```\n",
      "shell",
      "``` shell\nls\n```\n",
    ],
    ["a long fence", "````sh\nls\n````\n", "shell", "````shell\nls\n````\n"],
    ["CRLF", "```sh\r\nls\r\n```\r\n", "shell", "```shell\r\nls\r\n```\r\n"],
    [
      "inside a list item",
      "- Item\n\n  ```sh\n  ls\n  ```\n",
      "shell",
      "- Item\n\n  ```shell\n  ls\n  ```\n",
    ],
    [
      "inside a block quote",
      "> ```sh\n> ls\n> ```\n",
      "shell",
      "> ```shell\n> ls\n> ```\n",
    ],
    ["an unclosed block", "```sh\nls\n", "shell", "```shell\nls\n"],
  ];
  it.each(cases)("fixes %s", (_name, text, winner, expected) => {
    expect(fixed(text, SHELL, winner)).toBe(expected);
  });

  it("makes one edit that touches only the name", () => {
    const text = '```Sh title="x"\nls\n```\n';
    const edits = codeBlockFixEdits(flagFor(text, SHELL, "shell"), text);
    expect(edits).toHaveLength(1);
    const edit = edits?.[0];
    expect(text.slice(edit?.range.start, edit?.range.end)).toBe("Sh");
  });

  it("leaves a name that is not the flagged value", () => {
    const text = "```sh\nls\n```\n";
    expect(fixed(text, SHELL, "shell", "bash")).toBeUndefined();
  });

  it("leaves a winner that already matches the page", () => {
    expect(fixed("```shell\nls\n```\n", SHELL, "shell")).toBeUndefined();
  });

  it("leaves a winner with a space or a backtick", () => {
    const text = "```sh\nls\n```\n";
    expect(fixed(text, SHELL, "two words")).toBeUndefined();
    expect(fixed(text, SHELL, "a`b")).toBeUndefined();
    expect(fixed(text, SHELL, "")).toBeUndefined();
  });

  it("leaves a winner with a control character", () => {
    const text = "```sh\nls\n```\n";
    expect(fixed(text, SHELL, "a\u007fb")).toBeUndefined();
    expect(fixed(text, SHELL, "a\u0001b")).toBeUndefined();
  });

  it("leaves a run of only two backticks, which is not a fence", () => {
    const text = "``sh\nls\n``\n";
    expect(fixedWhole(text, SHELL, "sh", "shell")).toBeUndefined();
    expect(fixedWhole(text, "code.fence", "backticks", "tildes")).toBe(
      undefined,
    );
  });

  it("leaves an indented block, which has no language name", () => {
    const text = "Text\n\n    ls\n";
    const flag = flagOf(SHELL, "sh", "shell", 6, 12);
    expect(codeBlockFixEdits(flag, text)).toBeUndefined();
  });

  it("matches the name by ASCII case only", () => {
    const kelvin = String.fromCodePoint(0x212a);
    const text = `\`\`\`${kelvin}otlin\nx\n\`\`\`\n`;
    expect(fixedWhole(text, "code.lang-name.kotlin", "kotlin", "kts")).toBe(
      undefined,
    );
    expect(
      fixedWhole(
        "```KOTLIN\nx\n```\n",
        "code.lang-name.kotlin",
        "kotlin",
        "kts",
      ),
    ).toBe("```kts\nx\n```\n");
  });

  it("leaves a name followed by other characters", () => {
    const text = "```sh{1}\nls\n```\n";
    expect(fixedWhole(text, SHELL, "sh", "shell")).toBeUndefined();
  });
});

describe("code fence style", () => {
  const FENCE = "code.fence";
  const cases: readonly [string, string, string, string][] = [
    ["backticks to tildes", "```sh\nls\n```\n", "tildes", "~~~sh\nls\n~~~\n"],
    [
      "tildes to backticks",
      "~~~sh\nls\n~~~\n",
      "backticks",
      "```sh\nls\n```\n",
    ],
    [
      "a four backtick fence keeps its length",
      "````sh\nls\n````\n",
      "tildes",
      "~~~~sh\nls\n~~~~\n",
    ],
    [
      "a closing fence longer than the opening one",
      "```sh\nls\n`````\n",
      "tildes",
      "~~~sh\nls\n~~~\n",
    ],
    [
      "content with a line of tildes goes longer",
      "```sh\n~~~\nls\n```\n",
      "tildes",
      "~~~~sh\n~~~\nls\n~~~~\n",
    ],
    [
      "an indented line of tildes in the content goes longer",
      "```sh\n  ~~~~\nls\n```\n",
      "tildes",
      "~~~~~sh\n  ~~~~\nls\n~~~~~\n",
    ],
    [
      "tildes in the middle of a line do not count",
      "```sh\nx ~~~~ y\n```\n",
      "tildes",
      "~~~sh\nx ~~~~ y\n~~~\n",
    ],
    [
      "content with a line of backticks goes longer",
      "~~~\n```\nx\n~~~\n",
      "backticks",
      "````\n```\nx\n````\n",
    ],
    [
      "a shorter run of the new character does not count",
      "~~~~\n``\nx\n~~~~\n",
      "backticks",
      "````\n``\nx\n````\n",
    ],
    [
      "a run as long as the old fence counts",
      "~~~\n```\nx\n~~~\n",
      "backticks",
      "````\n```\nx\n````\n",
    ],
    [
      "an info string that holds attributes",
      '```sh title="x"\nls\n```\n',
      "tildes",
      '~~~sh title="x"\nls\n~~~\n',
    ],
    [
      "a closing fence with trailing spaces",
      "```sh\nls\n```  \n",
      "tildes",
      "~~~sh\nls\n~~~  \n",
    ],
    ["CRLF", "```sh\r\nls\r\n```\r\n", "tildes", "~~~sh\r\nls\r\n~~~\r\n"],
    [
      "a fence indented by three spaces",
      "   ```sh\n   ls\n   ```\n",
      "tildes",
      "   ~~~sh\n   ls\n   ~~~\n",
    ],
    [
      "inside a list item",
      "- Item\n\n  ```sh\n  ls\n  ```\n",
      "tildes",
      "- Item\n\n  ~~~sh\n  ls\n  ~~~\n",
    ],
    [
      "a block that starts the list item",
      "- ```sh\n  ls\n  ```\n",
      "tildes",
      "- ~~~sh\n  ls\n  ~~~\n",
    ],
    [
      "a blank line inside a list item block",
      "- Item\n\n  ```sh\n  ls\n\n  pwd\n  ```\n",
      "tildes",
      "- Item\n\n  ~~~sh\n  ls\n\n  pwd\n  ~~~\n",
    ],
  ];
  it.each(cases)("fixes %s", (_name, text, winner, expected) => {
    expect(fixed(text, FENCE, winner)).toBe(expected);
  });

  it("makes two edits, on the two fences only", () => {
    const text = "```sh\nls\n```\n";
    const edits = codeBlockFixEdits(flagFor(text, FENCE, "tildes"), text);
    expect(edits?.map((e) => text.slice(e.range.start, e.range.end))).toEqual([
      "```",
      "```",
    ]);
  });

  it("leaves tildes with a backtick in the info string alone for backticks", () => {
    expect(fixed("~~~ a`b\nls\n~~~\n", FENCE, "backticks")).toBeUndefined();
  });

  it("turns backticks into tildes even with a tilde in the info string", () => {
    expect(fixed("```a~b\nls\n```\n", FENCE, "tildes")).toBe(
      "~~~a~b\nls\n~~~\n",
    );
  });

  it("leaves an unclosed fence", () => {
    expect(fixed("```sh\nls\n", FENCE, "tildes")).toBeUndefined();
    expect(fixed("- Item\n\n  ```sh\n  ls\n\n- Next\n", FENCE, "tildes")).toBe(
      undefined,
    );
  });

  it("leaves a fence with nothing after it, so no edits overlap", () => {
    expect(fixed("```", FENCE, "tildes")).toBeUndefined();
    expect(fixed("```\n", FENCE, "tildes")).toBeUndefined();
    expect(fixed("~~~\n", FENCE, "backticks")).toBeUndefined();
  });

  it("leaves a closing line that is shorter than the opening one", () => {
    expect(fixed("````sh\nls\n```\n", FENCE, "tildes")).toBeUndefined();
    expect(fixed("````sh\nls\n```", FENCE, "tildes")).toBeUndefined();
  });

  it("leaves a last line indented four spaces, which is not a closing fence", () => {
    expect(fixed("```sh\nls\n    ```", FENCE, "tildes")).toBeUndefined();
    expect(fixed("```sh\nls\n   ```", FENCE, "tildes")).toBe(
      "~~~sh\nls\n   ~~~",
    );
  });

  it("leaves a closing fence followed by text", () => {
    expect(fixed("```sh\nls\n``` x", FENCE, "tildes")).toBeUndefined();
  });

  it("never changes a fence into an indented block", () => {
    expect(fixed("```sh\nls\n```\n", FENCE, "indented")).toBeUndefined();
    expect(fixed("~~~sh\nls\n~~~\n", FENCE, "indented")).toBeUndefined();
  });

  it("leaves a fence that is already in the house style", () => {
    expect(fixed("```sh\nls\n```\n", FENCE, "backticks")).toBeUndefined();
  });

  it("leaves a block that does not start with the flagged fence", () => {
    expect(
      fixed("```sh\nls\n```\n", FENCE, "backticks", "tildes"),
    ).toBeUndefined();
    expect(fixed("~~~sh\nls\n~~~\n", FENCE, "tildes", "backticks")).toBe(
      undefined,
    );
  });

  it("leaves a block in a block quote", () => {
    expect(fixed("> ```sh\n> ls\n> ```\n", FENCE, "tildes")).toBeUndefined();
  });

  it("leaves a later line indented less than the fence", () => {
    expect(
      fixed("- Item\n\n  ```sh\nls\n  ```\n", FENCE, "tildes"),
    ).toBeUndefined();
    expect(fixed("   ```sh\nls\n   ```\n", FENCE, "tildes")).toBeUndefined();
  });

  it("leaves a later line that holds a tab where the indentation goes", () => {
    expect(
      fixed("- Item\n\n  ```sh\n\tls\n  ```\n", FENCE, "tildes"),
    ).toBeUndefined();
  });

  it("leaves a block whose first line has a tab before the fence", () => {
    const text = "- a\n\t- ```sh\n\t  ls\n\t  ```\n";
    const start = text.indexOf("```sh");
    const flag = flagOf(
      "code.fence",
      "backticks",
      "tildes",
      start,
      text.length - 1,
    );
    expect(text.slice(start, start + 5)).toBe("```sh");
    expect(codeBlockFixEdits(flag, text)).toBeUndefined();
  });

  it("leaves a block whose opening line has a tab, even with space-indented later lines", () => {
    const text = "- a\n\t- ```sh\n      ls\n      ```\n";
    const start = text.indexOf("```sh");
    const flag = flagOf(FENCE, "backticks", "tildes", start, text.length - 1);
    expect(codeBlockFixEdits(flag, text)).toBeUndefined();
    const control = text.replace("\t", "  ");
    const controlStart = control.indexOf("```sh");
    expect(
      codeBlockFixEdits(
        flagOf(FENCE, "backticks", "tildes", controlStart, control.length - 1),
        control,
      ),
    ).toHaveLength(2);
  });

  describe("indented blocks are left for the writer", () => {
    // On Hugo and Docusaurus sites indented text is often a shortcode or a
    // tag, so a fence could break the page.
    const pages: readonly [string, string][] = [
      ["plain code", "Text\n\n    ls\n    pwd\n\nAfter\n"],
      ["a shortcode line", "Text\n\n    {{< /collapse >}}\n\nAfter\n"],
      ["a tag line", 'Text\n\n    <Lightbox src="a.png" />\n\nAfter\n'],
      ["a list item", "- Item\n\n      ls\n      pwd\n\n- Next\n"],
      ["a CRLF page", "Text\r\n\r\n    ls\r\n    pwd\r\n\r\nAfter\r\n"],
      ["a tab", "Text\n\n\tls\n"],
    ];

    it.each(pages)("leaves %s", (_name, text) => {
      expect(fixed(text, FENCE, "backticks")).toBeUndefined();
      expect(fixed(text, FENCE, "tildes")).toBeUndefined();
    });

    it.each(pages)("counts %s as left in the plan", (_name, text) => {
      const plan = planPageFixes(
        {
          outcome: outcomeOf([flagFor(text, FENCE, "backticks")]),
          rewrites: [],
        },
        text,
      );
      expect(plan).toEqual({
        edits: [],
        fixed: 0,
        fixedByCheck: new Map(),
        left: 1,
        items: [
          {
            subject: flagFor(text, FENCE, "backticks"),
            status: "left",
            reason: "no-automatic-fix",
            edits: [],
          },
        ],
      });
    });
  });
});

describe("shell prompt", () => {
  const PROMPT = "code.shell-prompt";

  describe("removing the dollar sign", () => {
    const cases: readonly [string, string, string][] = [
      [
        "every line",
        "```sh\n$ npm install\n$ npm test\n```\n",
        "```sh\nnpm install\nnpm test\n```\n",
      ],
      [
        "only lines that start with it",
        "```sh\n$ npm install\nok\n$ npm test\n```\n",
        "```sh\nnpm install\nok\nnpm test\n```\n",
      ],
      [
        "a comment first",
        "```sh\n# set up\n$ npm install\n```\n",
        "```sh\n# set up\nnpm install\n```\n",
      ],
      [
        "inside a list item",
        "- Item\n\n  ```sh\n  $ npm install\n    $ npm test\n  ```\n",
        "- Item\n\n  ```sh\n  npm install\n    npm test\n  ```\n",
      ],
      [
        "CRLF",
        "```sh\r\n$ npm install\r\n```\r\n",
        "```sh\r\nnpm install\r\n```\r\n",
      ],
      [
        "a dollar sign with no space after it kept",
        "```sh\n$ echo\n$HOME\n```\n",
        "```sh\necho\n$HOME\n```\n",
      ],
      ["tildes", "~~~sh\n$ ls\n~~~\n", "~~~sh\nls\n~~~\n"],
      ["an unclosed block", "```sh\n$ ls\n", "```sh\nls\n"],
    ];
    it.each(cases)("fixes %s", (_name, text, expected) => {
      expect(fixed(text, PROMPT, "none", "dollar")).toBe(expected);
    });

    it("fixes an unclosed block that ends without a newline", () => {
      expect(fixed("```sh\n$ ls\n$ pwd", PROMPT, "none", "dollar")).toBe(
        "```sh\nls\npwd",
      );
    });

    it("removes only the dollar sign and the space", () => {
      const text = "```sh\n  $ ls\n```\n";
      const edits = codeBlockFixEdits(
        flagFor(text, PROMPT, "none", "dollar"),
        text,
      );
      expect(edits?.map((e) => text.slice(e.range.start, e.range.end))).toEqual(
        ["$ "],
      );
    });

    it("does not touch the fence line", () => {
      expect(fixed("```$ sh\n$ ls\n```\n", PROMPT, "none", "dollar")).toBe(
        "```$ sh\nls\n```\n",
      );
    });
  });

  describe("adding the dollar sign", () => {
    const cases: readonly [string, string, string][] = [
      [
        "every line",
        "```sh\nnpm install\nnpm test\n```\n",
        "```sh\n$ npm install\n$ npm test\n```\n",
      ],
      [
        "skipping a comment and a blank line",
        "```sh\n# set up\nnpm install\n\n   \nnpm test\n```\n",
        "```sh\n# set up\n$ npm install\n\n   \n$ npm test\n```\n",
      ],
      [
        "after the indentation",
        "```sh\nif x; then\n  run\nfi\n```\n",
        "```sh\n$ if x; then\n  $ run\n$ fi\n```\n",
      ],
      [
        "inside a list item",
        "- Item\n\n  ```sh\n  npm install\n  ```\n",
        "- Item\n\n  ```sh\n  $ npm install\n  ```\n",
      ],
      [
        "CRLF",
        "```sh\r\nnpm install\r\n```\r\n",
        "```sh\r\n$ npm install\r\n```\r\n",
      ],
      [
        "a block of one comment and one command",
        "```sh\n# a\nls\n```\n",
        "```sh\n# a\n$ ls\n```\n",
      ],
    ];
    it.each(cases)("fixes %s", (_name, text, expected) => {
      expect(fixed(text, PROMPT, "dollar", "none")).toBe(expected);
    });

    const refused: readonly [string, string][] = [
      ["a continued command", "```sh\nnpm install \\\n  --save\n```\n"],
      [
        "a continued command with spaces after the backslash",
        "```sh\nnpm install \\  \n  --save\n```\n",
      ],
      ["a heredoc", "```sh\ncat <<EOF\nx\nEOF\n```\n"],
      [
        "a line that already starts with a dollar sign",
        "```sh\nls\n$ pwd\n```\n",
      ],
      ["a variable on a line", "```sh\nls\n$HOME/bin/run\n```\n"],
    ];
    it.each(refused)("leaves %s", (_name, text) => {
      expect(fixed(text, PROMPT, "dollar", "none")).toBeUndefined();
    });

    it("leaves a block with nothing to prefix", () => {
      expect(
        fixed("```sh\n# one\n# two\n```\n", PROMPT, "dollar", "none"),
      ).toBe(undefined);
    });
  });

  it("leaves a block in a block quote", () => {
    expect(
      fixed("> ```sh\n> $ ls\n> ```\n", PROMPT, "none", "dollar"),
    ).toBeUndefined();
    expect(
      fixed("> ```sh\n> ls\n> ```\n", PROMPT, "dollar", "none"),
    ).toBeUndefined();
  });

  it("leaves a block whose later line is indented less than the fence", () => {
    expect(
      fixed("- Item\n\n  ```sh\n$ ls\n  ```\n", PROMPT, "none", "dollar"),
    ).toBeUndefined();
  });

  it("leaves a winner other than a dollar sign on a block without one", () => {
    expect(fixed("```sh\nls\n```\n", PROMPT, "other", "none")).toBeUndefined();
    expect(fixed("```sh\nls\n```\n", PROMPT, "none", "none")).toBeUndefined();
  });

  it("leaves a value and winner it does not fix", () => {
    const text = "```sh\n$ ls\n```\n";
    expect(fixed(text, PROMPT, "dollar", "dollar")).toBeUndefined();
    expect(fixed(text, PROMPT, "other", "dollar")).toBeUndefined();
    expect(fixed(text, PROMPT, "none", "none")).toBeUndefined();
  });
});

describe("codeBlockFixEdits", () => {
  it("returns undefined for a check it does not handle", () => {
    const text = "```sh\nls\n```\n";
    expect(
      codeBlockFixEdits(
        flagOf("heading.case.h2plus", "title", "sentence", 0, 13),
        text,
      ),
    ).toBeUndefined();
    expect(
      codeBlockFixEdits(flagOf("code.lang-tag", "x", "y", 0, 13), text),
    ).toBeUndefined();
  });

  it("returns undefined for a range outside the page", () => {
    const text = "```sh\nls\n```\n";
    expect(
      codeBlockFixEdits(flagOf(SHELL, "sh", "shell", 0, 99), text),
    ).toBeUndefined();
    expect(
      codeBlockFixEdits(flagOf(SHELL, "sh", "shell", 5, 5), text),
    ).toBeUndefined();
    expect(
      codeBlockFixEdits(flagOf(SHELL, "sh", "shell", -1, 5), text),
    ).toBeUndefined();
  });

  it("returns sorted edits that do not overlap", () => {
    const text = "- Item\n\n  ```sh\n  ls\n\n  pwd\n  ```\n";
    const edits = codeBlockFixEdits(
      flagFor(text, "code.fence", "tildes"),
      text,
    );
    if (edits === undefined) throw new Error("no edits");
    for (let i = 1; i < edits.length; i += 1) {
      const before = edits[i - 1];
      const edit = edits[i];
      expect(edit?.range.start).toBeGreaterThanOrEqual(before?.range.end ?? 0);
    }
  });
});

describe("large blocks", () => {
  /** A block of `count` lines, each 40 characters wide, in a fenced block. */
  function blockOf(count: number): string {
    const lines = Array.from(
      { length: count },
      (_, i) => `cmd-${String(i)} ${"x".repeat(30)}`,
    );
    return `\`\`\`sh\n${lines.join("\n")}\n\`\`\`\n`;
  }

  /** The fixes for prompt adding and the fence change, timed together. */
  function fixBlock(count: number): () => unknown {
    const text = blockOf(count);
    const end = text.length - 1;
    const prompt = flagOf("code.shell-prompt", "none", "dollar", 0, end);
    const fence = flagOf("code.fence", "backticks", "tildes", 0, end);
    return () => {
      const added = codeBlockFixEdits(prompt, text);
      const changed = codeBlockFixEdits(fence, text);
      if (added?.length !== count || changed?.length !== 2) {
        throw new Error("the block was not fixed");
      }
      return added;
    };
  }

  // Growth check: eight times more lines may take about eight times longer.
  // The limits sit far above the local time (a few milliseconds), so a slow
  // runner passes and a pass over the block for each line (a rescan from the
  // block start, 8,000 lines in about 1 s) fails.
  it(
    "fixes more lines in step with the line count",
    { timeout: 30_000 },
    () => {
      expectLinearTime({
        prepare: fixBlock,
        probe: { size: 8000, limitMs: 300 },
        sizes: [1000, 2000, 8000],
        smallLimitMs: 100,
        largeLimitMs: 300,
        slack: 4,
        floorMs: 100,
      });
    },
  );

  // Timing guard: the work on one long line is a single pass over it.
  it("fixes a 100,000 character line quickly", () => {
    const text = `\`\`\`sh\n${"x".repeat(100_000)}\n\`\`\`\n`;
    const end = text.length - 1;
    const started = performance.now();
    const edits = codeBlockFixEdits(
      flagOf("code.shell-prompt", "none", "dollar", 0, end),
      text,
    );
    const fence = codeBlockFixEdits(
      flagOf("code.fence", "backticks", "tildes", 0, end),
      text,
    );
    const elapsed = performance.now() - started;
    expect(edits).toHaveLength(1);
    expect(fence).toHaveLength(2);
    expect(elapsed).toBeLessThan(500);
  });
});
