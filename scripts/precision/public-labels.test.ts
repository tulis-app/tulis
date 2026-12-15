import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  Label,
  LabelFile,
  LabelledFlag,
  SampleFlag,
} from "./precision-types.ts";
import {
  fillLabels,
  MAX_PUBLIC_LABELS,
  parsePublicLabels,
  PublicLabelsError,
  readPublicLabels,
  renderPublicLabels,
  toPublicLabels,
  writePublicLabels,
} from "./public-labels.ts";
import type { PublicLabels } from "./public-labels.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);

function flag(key: string, label?: Label, note?: string): LabelledFlag {
  const base: SampleFlag = {
    key,
    corpus: "gitlab",
    file: "doc/a.md",
    line: 3,
    link: "https://github.com/o/r/blob/abc/doc/a.md?plain=1#L3",
    name: "Heading case",
    checkId: "heading.case.h2plus",
    lineText: "## Getting Started",
    found: "title",
    expected: "sentence",
    counts: [{ value: "sentence", docs: 4 }],
    examples: [{ file: "doc/b.md", line: 1, text: "## Other heading" }],
  };
  return {
    ...base,
    ...(label === undefined ? {} : { label }),
    ...(note === undefined ? {} : { note }),
  };
}

function labelFile(
  flags: readonly LabelledFlag[],
  retired: readonly LabelledFlag[] = [],
): LabelFile {
  return {
    version: 1,
    made: "2026-12-10",
    corpora: [
      { name: "gitlab", commit: COMMIT_A, docs: 10, flagsFound: 5 },
      { name: "kubernetes-website", commit: COMMIT_B, docs: 10, flagsFound: 5 },
    ],
    flags,
    retired,
  };
}

const K1 = "00000000000000a1";
const K2 = "00000000000000b2";
const K3 = "00000000000000c3";

function answers(
  entries: readonly [string, Label][],
  corpora: PublicLabels["corpora"] = [
    { name: "gitlab", commit: COMMIT_A },
    { name: "kubernetes-website", commit: COMMIT_B },
  ],
): PublicLabels {
  return { corpora, labels: new Map(entries) };
}

function json(patch: Record<string, unknown>): string {
  return JSON.stringify({
    version: 1,
    about: "x",
    corpora: [{ name: "gitlab", commit: COMMIT_A }],
    labels: { [K1]: "right" },
    ...patch,
  });
}

function problemOf(text: string): string {
  try {
    parsePublicLabels(text);
  } catch (error) {
    expect(error).toBeInstanceOf(PublicLabelsError);
    return error instanceof Error ? error.message : "";
  }
  return "no error";
}

describe("render and parse", () => {
  it("gives the same content back", () => {
    const original = answers([
      [K2, "wrong"],
      [K1, "right"],
      [K3, "unsure"],
    ]);
    const back = parsePublicLabels(renderPublicLabels(original));
    expect(back.corpora).toEqual(original.corpora);
    expect([...back.labels]).toEqual([
      [K1, "right"],
      [K2, "wrong"],
      [K3, "unsure"],
    ]);
  });

  it("sorts keys, ends with one newline and is the same every time", () => {
    const value = answers([
      [K3, "unsure"],
      [K1, "right"],
      [K2, "wrong"],
    ]);
    const text = renderPublicLabels(value);
    expect(text.indexOf(K1)).toBeLessThan(text.indexOf(K2));
    expect(text.indexOf(K2)).toBeLessThan(text.indexOf(K3));
    expect(text.endsWith("}\n")).toBe(true);
    expect(text.endsWith("\n\n")).toBe(false);
    expect(renderPublicLabels(value)).toBe(text);
  });

  it("starts with the version and the about text", () => {
    const text = renderPublicLabels(answers([]));
    expect(text.startsWith('{\n  "version": 1,\n  "about": "Answers for')).toBe(
      true,
    );
  });
});

describe("toPublicLabels", () => {
  it("leaves out retired flags, unlabelled flags and notes", () => {
    const file = labelFile(
      [flag(K1, "right", "my note"), flag(K2), flag(K3, "unsure")],
      [flag("00000000000000d4", "wrong")],
    );
    const result = toPublicLabels(file);
    expect([...result.labels]).toEqual([
      [K1, "right"],
      [K3, "unsure"],
    ]);
    expect(result.corpora).toEqual([
      { name: "gitlab", commit: COMMIT_A },
      { name: "kubernetes-website", commit: COMMIT_B },
    ]);
  });

  it("writes none of the doc text or notes", () => {
    const marker = "MARKER-TEXT-9f3";
    const text = (field: string): string => `${marker}-${field}`;
    const secret: LabelledFlag = {
      ...flag(K1, "right"),
      note: text("note"),
      lineText: text("lineText"),
      found: text("found"),
      expected: text("expected"),
      suggestion: text("suggestion"),
      file: text("file"),
      link: text("link"),
      examples: [{ file: text("exampleFile"), line: 1, text: text("example") }],
    };
    const rendered = renderPublicLabels(toPublicLabels(labelFile([secret])));
    expect(rendered).not.toContain(marker);
    expect(rendered).toContain(K1);
  });
});

describe("parsePublicLabels", () => {
  it("accepts a good file", () => {
    expect(problemOf(json({}))).toBe("no error");
  });

  it("refuses text that is not JSON", () => {
    expect(problemOf("version: 1")).toBe(
      "The published answers are not valid JSON.",
    );
  });

  it("refuses a top-level list", () => {
    expect(problemOf("[]")).toContain("must be a set of fields");
  });

  it("refuses an unknown top-level field and a missing one", () => {
    expect(problemOf(json({ extra: 1 }))).toContain("exactly these fields");
    const text = JSON.stringify({ version: 1, about: "x", corpora: [] });
    expect(problemOf(text)).toContain("exactly these fields");
  });

  it("refuses the wrong version", () => {
    expect(problemOf(json({ version: 2 }))).toContain("version must be 1");
  });

  it("refuses an about that is not text", () => {
    expect(problemOf(json({ about: 5 }))).toContain("about must be text");
  });

  it("refuses a corpus problem: name, commit, duplicate, extra field", () => {
    const corpus = (name: string, commit: string): object => ({ name, commit });
    expect(problemOf(json({ corpora: [corpus("nope", COMMIT_A)] }))).toContain(
      "name that Tulis doesn't know",
    );
    expect(problemOf(json({ corpora: [corpus("gitlab", "abc")] }))).toContain(
      "40 lowercase hex",
    );
    expect(
      problemOf(json({ corpora: [corpus("gitlab", "A".repeat(40))] })),
    ).toContain("40 lowercase hex");
    for (const commit of [`${COMMIT_A}0`, `x${COMMIT_A}`, `${COMMIT_A}\n`]) {
      expect(
        problemOf(json({ corpora: [corpus("gitlab", commit)] })),
      ).toContain("40 lowercase hex");
    }
    expect(
      problemOf(
        json({
          corpora: [corpus("gitlab", COMMIT_A), corpus("gitlab", COMMIT_B)],
        }),
      ),
    ).toContain("gitlab is listed twice");
    expect(
      problemOf(
        json({ corpora: [{ name: "gitlab", commit: COMMIT_A, more: 1 }] }),
      ),
    ).toContain("exactly these fields");
    expect(problemOf(json({ corpora: {} }))).toContain("must be a list");
  });

  it("refuses too many corpora", () => {
    const many = Array.from({ length: 51 }, () => ({
      name: "gitlab",
      commit: COMMIT_A,
    }));
    expect(problemOf(json({ corpora: many }))).toContain("more than 50");
  });

  it("refuses a bad key, an uppercase key and a __proto__ key", () => {
    expect(problemOf(json({ labels: { abc: "right" } }))).toContain(
      "16 lowercase hex",
    );
    expect(
      problemOf(json({ labels: { "00000000000000A1": "right" } })),
    ).toContain("16 lowercase hex");
    // Too long, or with something in front: the pattern must be anchored.
    for (const key of [`${K1}0`, `x${K1}`, `${K1}\n`]) {
      expect(problemOf(json({ labels: { [key]: "right" } }))).toContain(
        "16 lowercase hex",
      );
    }
    const text = `{"version":1,"about":"x","corpora":[],"labels":{"__proto__":"right"}}`;
    expect(problemOf(text)).toContain("16 lowercase hex");
  });

  it("refuses a bad value and labels that are not a set of fields", () => {
    expect(problemOf(json({ labels: { [K1]: "maybe" } }))).toContain(
      `answer for ${K1}`,
    );
    for (const answer of ["RIGHT", "Wrong", "right "]) {
      expect(problemOf(json({ labels: { [K1]: answer } }))).toContain(
        `answer for ${K1}`,
      );
    }
    expect(problemOf(json({ labels: [] }))).toContain(
      "labels must be a set of fields",
    );
  });

  it("refuses too many entries", () => {
    const labels: Record<string, string> = {};
    for (let index = 0; index <= MAX_PUBLIC_LABELS; index += 1) {
      labels[index.toString(16).padStart(16, "0")] = "right";
    }
    expect(Object.keys(labels)).toHaveLength(MAX_PUBLIC_LABELS + 1);
    expect(problemOf(json({ labels }))).toContain("too many");
    // About 0.4 s here; slower CI machines need more than the 5 s default.
  }, 30_000);

  it("does not repeat the file's own text in a message", () => {
    const text = problemOf(
      json({ corpora: [{ name: "SECRET", commit: "x" }] }),
    );
    expect(text).not.toContain("SECRET");
  });
});

describe("fillLabels", () => {
  it("fills empty labels and counts every case", () => {
    const file = labelFile([
      flag(K1),
      flag(K2, "right"),
      flag(K3, "wrong"),
      flag("00000000000000e5"),
    ]);
    const result = fillLabels(
      file,
      answers([
        [K1, "right"],
        [K2, "right"],
        [K3, "right"],
        ["00000000000000f6", "wrong"],
        ["00000000000000f7", "wrong"],
      ]),
    );
    expect(result.filled).toBe(1);
    expect(result.same).toBe(1);
    expect(result.kept).toBe(1);
    expect(result.unanswered).toBe(1);
    expect(result.unused).toBe(2);
    expect(result.file.flags.map((item) => item.label)).toEqual([
      "right",
      "right",
      "wrong",
      undefined,
    ]);
  });

  it("leaves notes, retired and flag order unchanged", () => {
    const retired = [flag("00000000000000d4", "wrong", "old")];
    const file = labelFile(
      [flag(K2, undefined, "keep me"), flag(K1, "right", "me too")],
      retired,
    );
    const result = fillLabels(
      file,
      answers([
        [K1, "right"],
        [K2, "unsure"],
      ]),
    );
    expect(result.file.flags.map((item) => item.key)).toEqual([K2, K1]);
    expect(result.file.flags.map((item) => item.note)).toEqual([
      "keep me",
      "me too",
    ]);
    expect(result.file.retired).toEqual(retired);
    expect(result.file.corpora).toEqual(file.corpora);
    expect(result.file.made).toBe(file.made);
  });

  it("throws on a commit that differs, naming both short commits", () => {
    const other = answers(
      [[K1, "right"]],
      [
        { name: "gitlab", commit: "c".repeat(40) },
        { name: "kubernetes-website", commit: COMMIT_B },
      ],
    );
    expect(() => fillLabels(labelFile([flag(K1)]), other)).toThrow(
      /gitlab is at commit aaaaaaa, but the published answers are for ccccccc\. Run pnpm corpora and make the sample again\./,
    );
  });

  it("throws on a corpus missing from the answers", () => {
    const other = answers(
      [[K1, "right"]],
      [{ name: "gitlab", commit: COMMIT_A }],
    );
    expect(() => fillLabels(labelFile([flag(K1)]), other)).toThrow(
      /kubernetes-website is at commit bbbbbbb, but the published answers are for none/,
    );
  });

  it("accepts answers with a corpus the file does not have", () => {
    const file: LabelFile = {
      ...labelFile([flag(K1)]),
      corpora: [{ name: "gitlab", commit: COMMIT_A, docs: 1, flagsFound: 1 }],
    };
    const result = fillLabels(file, answers([[K1, "right"]]));
    expect(result.filled).toBe(1);
  });
});

describe("files on disk", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tulis-public-labels-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("writes and reads back, and a missing file is undefined", async () => {
    const path = join(dir, "labels.json");
    expect(await readPublicLabels(path)).toBeUndefined();
    const value = answers([[K1, "right"]]);
    await writePublicLabels(path, value);
    expect(readFileSync(path, "utf8")).toBe(renderPublicLabels(value));
    const back = await readPublicLabels(path);
    expect([...(back?.labels ?? [])]).toEqual([[K1, "right"]]);
    await writePublicLabels(path, answers([[K2, "wrong"]]));
    expect([...((await readPublicLabels(path))?.labels ?? [])]).toEqual([
      [K2, "wrong"],
    ]);
  });

  it("refuses a bad file with the plain message", async () => {
    const path = join(dir, "labels.json");
    writeFileSync(path, "nope");
    await expect(readPublicLabels(path)).rejects.toBeInstanceOf(
      PublicLabelsError,
    );
  });
});

describe("the committed answers", () => {
  it("is in the canonical form", () => {
    const path = fileURLToPath(new URL("./labels.json", import.meta.url));
    const text = readFileSync(path, "utf8");
    expect(renderPublicLabels(parsePublicLabels(text))).toBe(text);
  });
});
