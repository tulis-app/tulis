import { describe, expect, it } from "vitest";
import {
  LabelFileError,
  mergeLabels,
  parseLabelFile,
  renderLabelFile,
} from "./label-file.ts";
import type { LabelFile, LabelledFlag } from "./precision-types.ts";

function flag(key: string, extra: Partial<LabelledFlag> = {}): LabelledFlag {
  return {
    key,
    corpus: "kubernetes-website",
    file: "content/en/docs/setup.md",
    line: 12,
    link: "https://github.com/kubernetes/website/blob/abc/content/en/docs/setup.md?plain=1#L12",
    name: "Heading case",
    checkId: "heading.case.h2plus",
    lineText: "## Getting Started With Everything",
    found: "title",
    expected: "sentence",
    counts: [
      { value: "sentence", docs: 1204 },
      { value: "title", docs: 3 },
    ],
    examples: [{ file: "docs/a.md", line: 4, text: "## Basic setup" }],
    ...extra,
  };
}

function file(
  flags: readonly LabelledFlag[] = [],
  retired: readonly LabelledFlag[] = [],
): LabelFile {
  return {
    version: 1,
    made: "2026-12-10",
    corpora: [
      {
        name: "kubernetes-website",
        commit: "a".repeat(40),
        docs: 3158,
        flagsFound: 900,
      },
    ],
    flags,
    retired,
  };
}

const KEY_A = "0123456789abcdef";
const KEY_B = "fedcba9876543210";
const KEY_C = "00ff00ff00ff00ff";

function problem(text: string): string {
  try {
    parseLabelFile(text);
  } catch (error) {
    expect(error).toBeInstanceOf(LabelFileError);
    return error instanceof Error ? error.message : "";
  }
  throw new Error("expected a LabelFileError");
}

function lineNumber(text: string, needle: string): number {
  const index = text.split("\n").findIndex((line) => line.includes(needle));
  return index + 1;
}

const BASE = renderLabelFile(file([flag(KEY_A), flag(KEY_B)]));

function change(from: string, to: string): string {
  expect(BASE).toContain(from);
  return BASE.replace(from, to);
}

describe("renderLabelFile", () => {
  it("starts with the exact guidance comments", () => {
    const lines = renderLabelFile(file()).split("\n");
    expect(lines.slice(0, 9)).toEqual([
      "# Tulis precision sample, made by pnpm precision:sample on 2026-12-10.",
      '# For each flag, write right, wrong or unsure after "label:".',
      "#   right: a writer on that team would want to be shown this.",
      "#   wrong: it's noise. The house style claim is wrong, this place is a fair exception, or the flag points at the wrong thing.",
      "#   unsure: you can't tell. It counts as neither.",
      "# Leave it empty to decide later. Making the sample again keeps your labels.",
      "# This file holds text from the docs. Never put it in the Tulis repo.",
      "version: 1",
      'made: "2026-12-10"',
    ]);
  });

  it("writes empty flags and retired as empty lists", () => {
    const text = renderLabelFile(file());
    expect(text).toContain("\nflags: []\n");
    expect(text).toContain("\nretired: []\n");
    expect(text.endsWith("\n")).toBe(true);
  });

  it("lays a flag out in order, with a blank line before it and empty label and note last", () => {
    const text = renderLabelFile(
      file([flag(KEY_A, { suggestion: "Getting started" })]),
    );
    const start = text.indexOf("\nflags:\n") + "\nflags:\n".length;
    expect(text.slice(start)).toBe(
      [
        "",
        `  - key: "${KEY_A}"`,
        '    corpus: "kubernetes-website"',
        '    file: "content/en/docs/setup.md"',
        "    line: 12",
        '    link: "https://github.com/kubernetes/website/blob/abc/content/en/docs/setup.md?plain=1#L12"',
        '    name: "Heading case"',
        '    checkId: "heading.case.h2plus"',
        '    lineText: "## Getting Started With Everything"',
        '    found: "title"',
        '    expected: "sentence"',
        '    suggestion: "Getting started"',
        "    counts:",
        '      - { value: "sentence", docs: 1204 }',
        '      - { value: "title", docs: 3 }',
        "    examples:",
        '      - file: "docs/a.md"',
        "        line: 4",
        '        text: "## Basic setup"',
        "    label:",
        "    note:",
        "retired: []",
        "",
      ].join("\n"),
    );
  });

  it("writes confidence and level right after expected, only when present", () => {
    const text = renderLabelFile(
      file([flag(KEY_A, { confidence: 0.6, level: "hint", suggestion: "S" })]),
    );
    expect(text).toContain(
      '    expected: "sentence"\n    confidence: 0.6\n    level: hint\n    suggestion: "S"\n',
    );
    const plain = renderLabelFile(file([flag(KEY_A)]));
    expect(plain).not.toContain("confidence");
    expect(plain).not.toContain("level");
  });

  it("writes a label and a note when set", () => {
    const text = renderLabelFile(
      file([flag(KEY_A, { label: "right", note: "good catch" })]),
    );
    expect(text).toContain('    label: right\n    note: "good catch"\n');
  });

  it("writes empty counts and examples as empty lists", () => {
    const text = renderLabelFile(
      file([flag(KEY_A, { counts: [], examples: [] })]),
    );
    expect(text).toContain("    counts: []\n    examples: []\n");
  });
});

describe("round trip", () => {
  it("gives back an equal object", () => {
    const awkward = 'He said "hi": #1 \\ done';
    const original = file(
      [
        flag(KEY_A, {
          label: "wrong",
          note: "  leading spaces, a: colon, # hash",
          suggestion: "Plain",
        }),
        flag(KEY_B, {
          lineText: `  ${awkward}  caf${String.fromCodePoint(0xe9)} ${String.fromCodePoint(0x4e2d)}${String.fromCodePoint(0x6587)}`,
          found: `a${String.fromCodePoint(0x85)}b${String.fromCodePoint(0x2028)}c\td`,
          counts: [{ value: "#x: y", docs: 2 }],
          examples: [{ file: "a b/c.md", line: 9, text: ` ${awkward}` }],
          label: "unsure",
        }),
        flag(KEY_C),
      ],
      [flag("1111111111111111", { label: "right" })],
    );
    expect(parseLabelFile(renderLabelFile(original))).toEqual(original);
  });

  it("round trips confidence and level", () => {
    const original = file([
      flag(KEY_A, { confidence: 0.61, level: "hint", label: "right" }),
      flag(KEY_B, { confidence: 1, level: "strong" }),
      flag(KEY_C, { confidence: 0 }),
    ]);
    expect(parseLabelFile(renderLabelFile(original))).toEqual(original);
  });

  it("reads a file made before scores existed, and writes it back unchanged", () => {
    const text = renderLabelFile(file([flag(KEY_A), flag(KEY_B)]));
    const parsed = parseLabelFile(text);
    expect(parsed.flags[0]).not.toHaveProperty("confidence");
    expect(parsed.flags[0]).not.toHaveProperty("level");
    expect(renderLabelFile(parsed)).toBe(text);
    expect(text).toBe(BASE);
  });

  it("treats an empty confidence or level as absent", () => {
    const text = change(
      '    expected: "sentence"\n',
      '    expected: "sentence"\n    confidence:\n    level: null\n',
    );
    const parsed = parseLabelFile(text).flags[0];
    expect(parsed).not.toHaveProperty("confidence");
    expect(parsed).not.toHaveProperty("level");
  });

  it("round trips empty lists", () => {
    const original = { ...file(), corpora: [] };
    expect(parseLabelFile(renderLabelFile(original))).toEqual(original);
  });

  it("treats an empty suggestion as no suggestion", () => {
    const original = file([flag(KEY_A, { suggestion: "" })]);
    expect(renderLabelFile(original)).not.toContain("suggestion");
    const text = change(
      '    expected: "sentence"\n',
      '    expected: "sentence"\n    suggestion: ""\n',
    );
    expect(parseLabelFile(text).flags[0]).not.toHaveProperty("suggestion");
  });

  it("has no undefined-valued keys in a parsed flag", () => {
    const parsed = parseLabelFile(renderLabelFile(file([flag(KEY_A)])));
    expect(Object.keys(parsed.flags[0] ?? {})).not.toContain("label");
    expect(Object.keys(parsed.flags[0] ?? {})).not.toContain("note");
    expect(Object.keys(parsed.flags[0] ?? {})).not.toContain("suggestion");
  });
});

describe("parseLabelFile labels", () => {
  it("reads labels leniently", () => {
    const text = change(
      "    label:\n    note:",
      "    label: ' Right '\n    note:",
    );
    expect(parseLabelFile(text).flags[0]?.label).toBe("right");
    const upper = change(
      "    label:\n    note:",
      "    label: WRONG\n    note:",
    );
    expect(parseLabelFile(upper).flags[0]?.label).toBe("wrong");
  });

  it("treats empty, null and missing labels as unlabelled", () => {
    for (const edit of [
      "    label: ''",
      "    label: null",
      "    label: ~",
      "",
    ]) {
      const text = change("    label:\n    note:", `${edit}\n    note:`);
      expect(parseLabelFile(text).flags[0]).not.toHaveProperty("label");
    }
  });

  it("treats an empty or missing note as no note", () => {
    expect(parseLabelFile(BASE).flags[0]).not.toHaveProperty("note");
    const missing = change("    note:\n", "");
    expect(parseLabelFile(missing).flags[0]).not.toHaveProperty("note");
    const spaces = change("    note:\n", '    note: "   "\n');
    expect(parseLabelFile(spaces).flags[0]).not.toHaveProperty("note");
  });

  it("refuses another label word, naming the line", () => {
    const text = change("    label:\n    note:", "    label: maybe\n    note:");
    const message = problem(text);
    expect(message).toContain(
      `line ${String(lineNumber(text, "label: maybe"))}`,
    );
    expect(message).toContain("right, wrong or unsure");
    expect(message).not.toContain("maybe");
  });

  it("refuses a label that is not text", () => {
    const text = change("    label:\n    note:", "    label: 5\n    note:");
    expect(problem(text)).toContain("must be text");
  });
});

describe("parseLabelFile confidence and level", () => {
  function withExpected(extra: string): string {
    return change(
      '    expected: "sentence"\n',
      `    expected: "sentence"\n${extra}\n`,
    );
  }

  it.each([
    ["text", '    confidence: "high"'],
    ["a negative number", "    confidence: -0.1"],
    ["over 1", "    confidence: 1.5"],
    ["infinite", "    confidence: .inf"],
    ["not a number", "    confidence: .nan"],
  ])("refuses a confidence that is %s, naming the path", (_name, line) => {
    const message = problem(withExpected(line));
    expect(message).toContain("flags[1].confidence");
    expect(message).toMatch(/on line \d+: flags\[1\]\.confidence/);
  });

  it.each([
    ["an unknown word", "    level: hidden"],
    ["a number", "    level: 3"],
    ["in the wrong case", "    level: Strong"],
  ])("refuses a level that is %s, naming the path", (_name, line) => {
    const message = problem(withExpected(line));
    expect(message).toContain("flags[1].level");
    expect(message).not.toContain("hidden");
  });

  it("accepts the edges of the range", () => {
    expect(
      parseLabelFile(withExpected("    confidence: 0")).flags[0],
    ).toMatchObject({
      confidence: 0,
    });
    expect(
      parseLabelFile(withExpected("    confidence: 1")).flags[0],
    ).toMatchObject({
      confidence: 1,
    });
  });
});

describe("parseLabelFile problems", () => {
  it("refuses text that is not YAML, naming the line", () => {
    const message = problem("version: 1\nflags: [1, 2\n  - x\n");
    expect(message).toContain("not valid YAML");
    expect(message).toMatch(/line \d+/);
  });

  it("refuses a file that is not a set of fields", () => {
    expect(problem("- a\n- b\n")).toContain("must be a set of fields");
    expect(problem("")).toContain("must be a set of fields");
  });

  it("refuses the wrong version", () => {
    const text = change("version: 1", "version: 2");
    const message = problem(text);
    expect(message).toContain("line 8");
    expect(message).toContain("version");
  });

  it("refuses a missing field, naming the flag's line", () => {
    const text = change('    found: "title"\n', "");
    const message = problem(text);
    expect(message).toContain(
      `line ${String(lineNumber(text, `key: "${KEY_A}"`))}`,
    );
    expect(message).toContain("found");
    expect(message).toContain("is missing");
  });

  it("refuses a missing top-level field", () => {
    const text = BASE.replace("\nretired: []\n", "\n");
    expect(problem(text)).toContain("retired is missing");
  });

  it("refuses a field of the wrong type", () => {
    const text = change('    found: "title"', "    found: 12");
    const message = problem(text);
    expect(message).toContain(`line ${String(lineNumber(text, "found: 12"))}`);
    expect(message).toContain("must be text");
  });

  it("refuses an unknown key, without repeating its name", () => {
    const text = change(
      '    found: "title"',
      '    found: "title"\n    sneaky: 1',
    );
    const message = problem(text);
    expect(message).toContain(`line ${String(lineNumber(text, "sneaky"))}`);
    expect(message).toContain("has a field that Tulis doesn't know");
    expect(message).not.toContain("sneaky");
    expect(problem(`${BASE}extra: 1\n`)).toContain(
      "has a field that Tulis doesn't know",
    );
  });

  it("refuses an unknown key inside a count and an example", () => {
    expect(
      problem(
        change(
          '{ value: "sentence", docs: 1204 }',
          '{ value: "sentence", docs: 1204, x: 1 }',
        ),
      ),
    ).toContain("field that Tulis doesn't know");
    expect(
      problem(change("        line: 4\n", "        line: 4\n        x: 1\n")),
    ).toContain("field that Tulis doesn't know");
  });

  it("refuses a key that is not 16 lowercase hex characters", () => {
    for (const bad of [
      "0123456789ABCDEF",
      "0123456789abcde",
      "0123456789abcdeg",
      "0123456789abcdef0",
    ]) {
      const text = change(`key: "${KEY_A}"`, `key: "${bad}"`);
      const message = problem(text);
      expect(message).toContain(`line ${String(lineNumber(text, bad))}`);
      expect(message).toContain("16 lowercase hex characters");
      expect(message).not.toContain(bad);
    }
  });

  it("refuses a line that is not a positive whole number", () => {
    for (const bad of ["0", "-3", "2.5", '"7"']) {
      const text = change("    line: 12", `    line: ${bad}`);
      const message = problem(text);
      expect(message).toContain(
        `line ${String(lineNumber(text, `line: ${bad}`))}`,
      );
      expect(message).toMatch(/whole number|1 or more/);
    }
  });

  it("refuses a docs count that is not a positive whole number", () => {
    for (const bad of ["0", "1.5", "many"]) {
      const text = change("docs: 1204 }", `docs: ${bad} }`);
      const message = problem(text);
      expect(message).toContain(
        `line ${String(lineNumber(text, `docs: ${bad}`))}`,
      );
      expect(message).toMatch(/whole number|1 or more/);
    }
  });

  it("refuses an example line of 0", () => {
    const text = change("        line: 4", "        line: 0");
    expect(problem(text)).toContain("1 or more");
  });

  it("refuses a duplicate key within flags, naming the later line", () => {
    const text = renderLabelFile(file([flag(KEY_A), flag(KEY_A)]));
    const message = problem(text);
    const second = text.split("\n").lastIndexOf(`  - key: "${KEY_A}"`) + 1;
    expect(message).toContain(`line ${String(second)}`);
    expect(message).toContain("earlier flag");
  });

  it("allows a key in both flags and retired", () => {
    const text = renderLabelFile(file([flag(KEY_A)], [flag(KEY_A)]));
    expect(parseLabelFile(text).retired).toHaveLength(1);
  });

  it("refuses a flag whose corpus is not listed, but not a retired one", () => {
    const text = change(
      'corpus: "kubernetes-website"',
      'corpus: "secret-corpus"',
    );
    const message = problem(text);
    expect(message).toContain(
      `line ${String(lineNumber(text, "secret-corpus"))}`,
    );
    expect(message).toContain("flags[1].corpus is not listed under corpora");
    expect(message).not.toContain("secret-corpus");
    const retired = file([], [flag(KEY_A, { corpus: "elsewhere" })]);
    expect(parseLabelFile(renderLabelFile(retired))).toEqual(retired);
  });

  it("refuses more than 10,000 entries in flags or retired", () => {
    const many = Array.from({ length: 10_001 }, () => "{}").join(", ");
    const head = BASE.slice(0, BASE.indexOf("\nflags:\n"));
    const inFlags = `${head}\nflags: [${many}]\nretired: []\n`;
    expect(problem(inFlags)).toContain("more than 10000 entries");
    const inRetired = BASE.replace("retired: []", `retired: [${many}]`);
    const message = problem(inRetired);
    expect(message).toContain("more than 10000 entries");
    expect(message).toContain("retired");
  });

  it("refuses a string over 2,000 characters", () => {
    const long = "x".repeat(2001);
    const text = change('found: "title"', `found: "${long}"`);
    const message = problem(text);
    expect(message).toContain("longer than 2000 characters");
    expect(message).toContain(`line ${String(lineNumber(text, "found:"))}`);
    expect(message).not.toContain("xxxx");
  });

  it("accepts a string of exactly 2,000 characters", () => {
    const text = change('found: "title"', `found: "${"x".repeat(2000)}"`);
    expect(parseLabelFile(text).flags[0]?.found).toHaveLength(2000);
  });

  it("refuses a made date that is not a date", () => {
    expect(problem(change('made: "2026-12-10"', 'made: "soon"'))).toContain(
      "must be a date",
    );
  });

  it("refuses a flags value that is not a list", () => {
    expect(problem(BASE.replace("retired: []", "retired: 5"))).toContain(
      "must be a list",
    );
  });

  it("does not repeat doc text in any message", () => {
    const text = change(
      'lineText: "## Getting Started With Everything"',
      "lineText: 4",
    );
    expect(problem(text)).not.toContain("Getting Started");
  });
});

describe("mergeLabels", () => {
  it("restores labels and notes by key and counts kept", () => {
    const fresh = file([flag(KEY_A), flag(KEY_B), flag(KEY_C)]);
    const previous = file([
      flag(KEY_A, { label: "right", note: "ok" }),
      flag(KEY_B, { label: "unsure" }),
      flag(KEY_C),
    ]);
    const result = mergeLabels(fresh, previous);
    expect(result.kept).toBe(2);
    expect(result.retired).toBe(0);
    expect(result.file.flags[0]).toEqual(
      flag(KEY_A, { label: "right", note: "ok" }),
    );
    expect(result.file.flags[1]).toEqual(flag(KEY_B, { label: "unsure" }));
    expect(result.file.flags[2]).toEqual(flag(KEY_C));
    expect(result.file.flags[2]).not.toHaveProperty("label");
  });

  it("moves labelled flags that are no longer picked to retired, sorted by key", () => {
    const fresh = file([flag(KEY_A)]);
    const previous = file([
      flag(KEY_B, { label: "wrong" }),
      flag(KEY_C, { note: "see later" }),
      flag(KEY_A, { label: "right" }),
    ]);
    const result = mergeLabels(fresh, previous);
    expect(result.file.retired.map((entry) => entry.key)).toEqual([
      KEY_C,
      KEY_B,
    ]);
    expect(result.file.retired[0]?.note).toBe("see later");
    expect(result.retired).toBe(2);
    expect(result.kept).toBe(1);
  });

  it("drops unlabelled flags that are no longer picked", () => {
    const result = mergeLabels(
      file([flag(KEY_A)]),
      file([flag(KEY_B), flag(KEY_C)]),
    );
    expect(result.file.retired).toEqual([]);
    expect(result.retired).toBe(0);
    expect(result.kept).toBe(0);
  });

  it("restores a label from retired when a flag comes back", () => {
    const previous = file([], [flag(KEY_B, { label: "wrong", note: "n" })]);
    const result = mergeLabels(file([flag(KEY_B)]), previous);
    expect(result.file.flags[0]).toEqual(
      flag(KEY_B, { label: "wrong", note: "n" }),
    );
    expect(result.file.retired).toEqual([]);
    expect(result.kept).toBe(1);
  });

  it("keeps retired flags that are still not picked, without duplicates", () => {
    const old = flag(KEY_B, { label: "right" });
    const previous = file([old], [old, flag(KEY_C, { label: "wrong" })]);
    const result = mergeLabels(file([flag(KEY_A)]), previous);
    expect(result.file.retired.map((entry) => entry.key)).toEqual([
      KEY_C,
      KEY_B,
    ]);
    expect(result.retired).toBe(2);
  });

  it("takes version, made and corpora from the fresh file", () => {
    const fresh = { ...file([flag(KEY_A)]), made: "2027-01-02" };
    const previous = {
      ...file([flag(KEY_A, { label: "right" })]),
      made: "2026-01-01",
      corpora: [],
    };
    const result = mergeLabels(fresh, previous);
    expect(result.file.made).toBe("2027-01-02");
    expect(result.file.corpora).toEqual(fresh.corpora);
  });

  it("returns the fresh file when there is no earlier one", () => {
    const fresh = file([flag(KEY_A), flag(KEY_B)]);
    const result = mergeLabels(fresh, undefined);
    expect(result.file).toEqual(fresh);
    expect(result.kept).toBe(0);
    expect(result.retired).toBe(0);
  });

  it("uses the fresh flag's own details, not the earlier ones", () => {
    const fresh = file([flag(KEY_A, { line: 99 })]);
    const previous = file([flag(KEY_A, { line: 5, label: "right" })]);
    expect(mergeLabels(fresh, previous).file.flags[0]?.line).toBe(99);
  });

  it("takes confidence and level from the fresh sample and answers from the old file", () => {
    const fresh = file([
      flag(KEY_A, { confidence: 0.7, level: "strong" }),
      flag(KEY_B, { confidence: 0.2, level: "hint" }),
    ]);
    const previous = file([
      flag(KEY_A, {
        confidence: 0.3,
        level: "hint",
        label: "right",
        note: "n",
      }),
      flag(KEY_B, { label: "wrong" }),
    ]);
    const merged = mergeLabels(fresh, previous).file.flags;
    expect(merged[0]).toMatchObject({
      confidence: 0.7,
      level: "strong",
      label: "right",
      note: "n",
    });
    expect(merged[1]).toMatchObject({
      confidence: 0.2,
      level: "hint",
      label: "wrong",
    });
  });

  it("merges an older file that has no scores, keeping its answers", () => {
    const fresh = file([flag(KEY_A, { confidence: 0.5, level: "hint" })]);
    const previous = file([flag(KEY_A, { label: "wrong" })]);
    const result = mergeLabels(fresh, previous);
    expect(result.kept).toBe(1);
    expect(result.file.flags[0]).toMatchObject({
      confidence: 0.5,
      level: "hint",
      label: "wrong",
    });
  });
});
