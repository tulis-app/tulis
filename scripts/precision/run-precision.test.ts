import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseLabelFile } from "./label-file.ts";
import type { MakeSampleOptions } from "./make-sample.ts";
import type { CorpusSample, SampleFlag } from "./precision-types.ts";
import { parseArgs, runPrecision, USAGE } from "./run-precision.ts";
import type { ParsedArgs, RunPrecisionOptions } from "./run-precision.ts";
import { SNAPSHOT_CORPORA } from "../snapshots/snapshot-types.ts";

const NAMES = SNAPSHOT_CORPORA.map((corpus) => corpus.name);

function sampleFlag(corpus: string, key: string): SampleFlag {
  return {
    key,
    corpus,
    file: "docs/a.md",
    line: 3,
    link: "https://github.com/o/r/blob/abc/docs/a.md?plain=1#L3",
    name: "Heading case",
    checkId: "heading.case.h2plus",
    lineText: "## Getting Started",
    found: "title",
    expected: "sentence",
    counts: [{ value: "sentence", docs: 4 }],
    examples: [],
  };
}

/** Each corpus gets the keys listed for it. */
function stub(keys: Record<string, readonly string[]>): {
  readonly makeSample: (options: MakeSampleOptions) => Promise<CorpusSample>;
  readonly calls: MakeSampleOptions[];
} {
  const calls: MakeSampleOptions[] = [];
  return {
    calls,
    makeSample: (options) => {
      calls.push(options);
      const name = options.corpus.name;
      const list = keys[name] ?? [];
      return Promise.resolve({
        info: {
          name,
          commit: "a".repeat(40),
          docs: 10,
          flagsFound: list.length,
        },
        flags: list.map((key) => sampleFlag(name, key)),
      });
    },
  };
}

const K1 = "0000000000000001";
const K2 = "0000000000000002";
const K3 = "0000000000000003";

let dir = "";
let out: string[] = [];
let err: string[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tulis-run-precision-"));
  mkdirSync(join(dir, "repo", "scripts", "precision"), { recursive: true });
  out = [];
  err = [];
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function parsed(argv: readonly string[]): Exclude<ParsedArgs, { ok: false }> {
  const result = parseArgs(argv);
  if (!result.ok) {
    throw new Error(result.message);
  }
  return result;
}

function options(
  argv: readonly string[],
  makeSample: RunPrecisionOptions["makeSample"],
): RunPrecisionOptions {
  return {
    args: parsed(argv),
    repoRoot: join(dir, "repo"),
    corporaDir: join(dir, "repo", ".cache", "corpora"),
    corpusUrls: new Map(
      NAMES.map((name) => [name, `https://github.com/o/${name}`]),
    ),
    makeSample,
    today: () => new Date("2026-12-10T23:30:00Z"),
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
  };
}

describe("parseArgs", () => {
  it("reads sample with its defaults", () => {
    const args = parsed(["sample", "x.yaml"]);
    expect(args).toEqual({
      ok: true,
      command: "sample",
      file: "x.yaml",
      corpora: SNAPSHOT_CORPORA,
      flags: 100,
    });
    expect(args).not.toHaveProperty("pages");
  });

  it("reads every option", () => {
    const args = parsed([
      "sample",
      "x.yaml",
      "--corpus",
      "gitlab",
      "--corpus",
      "medplum",
      "--flags",
      "5",
      "--pages",
      "20",
    ]);
    expect(args).toMatchObject({ flags: 5, pages: 20 });
    expect(
      args.command === "sample" && args.corpora.map((c) => c.name),
    ).toEqual(["gitlab", "medplum"]);
  });

  it("reads score", () => {
    expect(parsed(["score", "x.yaml"])).toEqual({
      ok: true,
      command: "score",
      file: "x.yaml",
    });
  });

  it("reads score with --cutoffs", () => {
    expect(parsed(["score", "x.yaml", "--cutoffs"])).toEqual({
      ok: true,
      command: "score",
      file: "x.yaml",
      cutoffs: true,
    });
  });

  it("refuses other extra arguments after score", () => {
    const usage = { ok: false, message: USAGE };
    expect(parseArgs(["score", "x.yaml", "--other"])).toEqual(usage);
    expect(parseArgs(["score", "x.yaml", "--cutoffs", "extra"])).toEqual(usage);
    expect(parseArgs(["score", "x.yaml", "--cutoffs", "--cutoffs"])).toEqual(
      usage,
    );
    expect(parseArgs(["export", "x.yaml", "--cutoffs"])).toEqual(usage);
  });

  it("refuses bad numbers", () => {
    for (const bad of ["0", "-1", "1.5", "abc", "10001", "", "1e3"]) {
      for (const option of ["--flags", "--pages"]) {
        const result = parseArgs(["sample", "x.yaml", option, bad]);
        expect(result).toEqual({
          ok: false,
          message: `${option} must be a whole number from 1 to 10000.`,
        });
      }
    }
    expect(parseArgs(["sample", "x.yaml", "--flags"]).ok).toBe(false);
    expect(parsed(["sample", "x.yaml", "--flags", "10000"])).toMatchObject({
      flags: 10000,
    });
  });

  it("refuses an unknown corpus and names the valid ones", () => {
    const result = parseArgs(["sample", "x.yaml", "--corpus", "nope"]);
    expect(result).toEqual({
      ok: false,
      message: `Unknown corpus. Valid names: ${NAMES.join(", ")}`,
    });
  });

  it("gives the usage for anything else", () => {
    const usage = { ok: false, message: USAGE };
    expect(USAGE).toBe(
      "Usage: pnpm precision:sample <label file> [--corpus <name>]... [--flags <n>] [--pages <n>]\n       pnpm precision:score <label file> [--cutoffs]\n       pnpm precision:export <label file>\n       pnpm precision:import <label file>",
    );
    for (const argv of [
      [],
      ["sample"],
      ["score"],
      ["other", "x.yaml"],
      ["sample", "--flags", "5"],
      ["sample", "x.yaml", "--wat"],
      ["score", "x.yaml", "extra"],
      ["score", "x.yaml", "--pages", "3"],
    ]) {
      expect(parseArgs(argv)).toEqual(usage);
    }
  });
});

describe("runPrecision sample", () => {
  it("writes a file that reads back, and prints the exact lines", async () => {
    const file = join(dir, "out", "labels.yaml");
    const { makeSample, calls } = stub({
      "kubernetes-website": [K1, K2],
      gitlab: [K3],
    });
    const code = await runPrecision(
      options(["sample", file, "--flags", "7", "--pages", "9"], makeSample),
    );
    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(out).toEqual([
      `Wrote 3 flags from 6 corpora to ${file}.`,
      "Kept 0 labels from the earlier file.",
    ]);
    const labels = parseLabelFile(readFileSync(file, "utf8"));
    expect(labels.made).toBe("2026-12-10");
    expect(labels.corpora.map((c) => c.name)).toEqual(NAMES);
    expect(labels.flags.map((f) => f.key)).toEqual([K1, K2, K3]);
    expect(labels.retired).toEqual([]);
    expect(calls.map((c) => c.corpus.name)).toEqual(NAMES);
    expect(calls[0]).toMatchObject({
      flags: 7,
      pages: 9,
      repoUrl: "https://github.com/o/kubernetes-website",
    });
  });

  it("uses the singular for one flag, one corpus and one label", async () => {
    const file = join(dir, "labels.yaml");
    const run = (): Promise<number> =>
      runPrecision(
        options(
          ["sample", file, "--corpus", "gitlab"],
          stub({ gitlab: [K1] }).makeSample,
        ),
      );
    await run();
    expect(out[0]).toBe(`Wrote 1 flag from 1 corpus to ${file}.`);
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace("    label:\n", "    label: right\n"),
    );
    out = [];
    await run();
    expect(out).toEqual([
      `Wrote 1 flag from 1 corpus to ${file}.`,
      "Kept 1 label from the earlier file.",
    ]);
  });

  it("keeps labels written into the file through a second sample", async () => {
    const file = join(dir, "labels.yaml");
    const { makeSample } = stub({ gitlab: [K1, K2] });
    await runPrecision(options(["sample", file], makeSample));
    let text = readFileSync(file, "utf8");
    text = text.replace("    label:\n", "    label: right\n");
    text = text.replace("    label:\n", "    label: ' Wrong '\n");
    writeFileSync(file, text);
    out = [];
    expect(await runPrecision(options(["sample", file], makeSample))).toBe(0);
    expect(out[1]).toBe("Kept 2 labels from the earlier file.");
    expect(out).toHaveLength(2);
    const labels = parseLabelFile(readFileSync(file, "utf8"));
    expect(labels.flags.map((f) => f.label)).toEqual(["right", "wrong"]);
  });

  it("retires a labelled flag that is no longer picked", async () => {
    const file = join(dir, "labels.yaml");
    await runPrecision(
      options(["sample", file], stub({ gitlab: [K1, K2, K3] }).makeSample),
    );
    writeFileSync(
      file,
      readFileSync(file, "utf8").replaceAll(
        "    label:\n",
        "    label: right\n",
      ),
    );
    out = [];
    await runPrecision(
      options(["sample", file], stub({ gitlab: [K1] }).makeSample),
    );
    expect(out).toEqual([
      `Wrote 1 flag from 6 corpora to ${file}.`,
      "Kept 1 label from the earlier file.",
      '2 labelled flags are no longer picked; they are kept under "retired" and not scored.',
    ]);
    const labels = parseLabelFile(readFileSync(file, "utf8"));
    expect(labels.retired.map((f) => f.key)).toEqual([K2, K3]);
    out = [];
    await runPrecision(
      options(["sample", file], stub({ gitlab: [K1, K2] }).makeSample),
    );
    // K2 comes back from retired with its label; K3 stays retired.
    expect(out[1]).toBe("Kept 2 labels from the earlier file.");
    expect(out[2]).toBe(
      '1 labelled flag is no longer picked; it is kept under "retired" and not scored.',
    );
  });

  it("keeps the other corpora's flags and labels when --corpus limits the run", async () => {
    const file = join(dir, "labels.yaml");
    await runPrecision(
      options(
        ["sample", file],
        stub({ "kubernetes-website": [K1], gitlab: [K2], grafana: [K3] })
          .makeSample,
      ),
    );
    writeFileSync(
      file,
      readFileSync(file, "utf8").replaceAll(
        "    label:\n",
        "    label: wrong\n",
      ),
    );
    const { makeSample, calls } = stub({ gitlab: [K2, "0000000000000009"] });
    out = [];
    await runPrecision(
      options(["sample", file, "--corpus", "gitlab"], makeSample),
    );
    expect(calls.map((c) => c.corpus.name)).toEqual(["gitlab"]);
    expect(out).toEqual([
      `Wrote 4 flags from 6 corpora to ${file}.`,
      "Kept 3 labels from the earlier file.",
    ]);
    const labels = parseLabelFile(readFileSync(file, "utf8"));
    expect(labels.corpora.map((c) => c.name)).toEqual(NAMES);
    expect(labels.flags.map((f) => `${f.corpus}:${f.key}`)).toEqual([
      `kubernetes-website:${K1}`,
      `gitlab:${K2}`,
      "gitlab:0000000000000009",
      `grafana:${K3}`,
    ]);
    expect(labels.flags.map((f) => f.label)).toEqual([
      "wrong",
      "wrong",
      undefined,
      "wrong",
    ]);
  });

  it("returns 2 with one plain line when makeSample fails", async () => {
    const file = join(dir, "labels.yaml");
    const code = await runPrecision(
      options(["sample", file], () =>
        Promise.reject(
          new Error("gitlab: page doc/a.md timed out\nstack line"),
        ),
      ),
    );
    expect(code).toBe(2);
    expect(err).toEqual(["Precision failed: gitlab: page doc/a.md timed out"]);
    expect(out).toEqual([]);
  });

  it("returns 2 when a corpus has no url", async () => {
    const base = options(["sample", join(dir, "l.yaml")], stub({}).makeSample);
    const code = await runPrecision({ ...base, corpusUrls: new Map() });
    expect(code).toBe(2);
    expect(err).toEqual([
      "Precision failed: corpora.json has no entry for kubernetes-website.",
    ]);
  });

  it("refuses a damaged earlier file with one plain line", async () => {
    const file = join(dir, "labels.yaml");
    writeFileSync(file, "version: 9\n");
    const code = await runPrecision(
      options(["sample", file], stub({}).makeSample),
    );
    expect(code).toBe(2);
    expect(err).toHaveLength(1);
    expect(err[0]?.startsWith("Precision failed: ")).toBe(true);
  });
});

describe("runPrecision score", () => {
  it("prints the render for a labelled file, without a trailing blank line", async () => {
    const file = join(dir, "labels.yaml");
    await runPrecision(
      options(["sample", file], stub({ gitlab: [K1, K2, K3] }).makeSample),
    );
    let text = readFileSync(file, "utf8");
    text = text.replace("    label:\n", "    label: right\n");
    text = text.replace("    label:\n", "    label: right\n");
    text = text.replace("    label:\n", "    label: wrong\n");
    writeFileSync(file, text);
    out = [];
    expect(
      await runPrecision(options(["score", file], stub({}).makeSample)),
    ).toBe(0);
    expect(out[0]).toBe(
      "Precision on 3 labelled flags: 67%, likely between 21% and 94%.",
    );
    expect(out[1]).toBe("Right 2, wrong 1, not sure 0, not labelled yet 0.");
    expect(out).toContain("By corpus");
    expect(out).toContain(
      "  Heading case (heading.case.h2plus)   67%  (2 right, 1 wrong, 0 not sure, 0 not labelled)",
    );
    expect(out.at(-1)).not.toBe("");
  });

  it("prints the cut-off table only with --cutoffs", async () => {
    const file = join(dir, "labels.yaml");
    await runPrecision(
      options(["sample", file], stub({ gitlab: [K1, K2] }).makeSample),
    );
    let text = readFileSync(file, "utf8");
    text = text.replaceAll(
      '    expected: "sentence"\n',
      '    expected: "sentence"\n    confidence: 0.6\n    level: hint\n',
    );
    text = text.replace("    label:\n", "    label: right\n");
    writeFileSync(file, text);
    out = [];
    expect(
      await runPrecision(options(["score", file], stub({}).makeSample)),
    ).toBe(0);
    expect(out).not.toContain("If flags under a score were hidden");
    expect(out).toContain("By level");
    const plain = out;
    out = [];
    expect(
      await runPrecision(
        options(["score", file, "--cutoffs"], stub({}).makeSample),
      ),
    ).toBe(0);
    expect(out.slice(0, plain.length)).toEqual(plain);
    expect(out[plain.length]).toBe("");
    expect(out[plain.length + 1]).toBe("If flags under a score were hidden");
    expect(out).toContain(
      "  under 0.60 hidden: 2 shown, 100% right (1 right, 0 wrong); 0 hidden (0 right, 0 wrong)",
    );
    expect(out).toContain(
      "  under 0.65 hidden: 0 shown, no labels (0 right, 0 wrong); 2 hidden (1 right, 0 wrong)",
    );
    expect(out.at(-1)).not.toBe("");
  });

  it("returns 2 with the message when there is no file", async () => {
    const file = join(dir, "none.yaml");
    const code = await runPrecision(
      options(["score", file], stub({}).makeSample),
    );
    expect(code).toBe(2);
    expect(out).toEqual([
      `No label file at ${file}. Make one with pnpm precision:sample first.`,
    ]);
  });

  it("returns 2 with one plain line when the file is damaged", async () => {
    const file = join(dir, "bad.yaml");
    writeFileSync(file, "version: 9\n");
    const code = await runPrecision(
      options(["score", file], stub({}).makeSample),
    );
    expect(code).toBe(2);
    expect(err).toHaveLength(1);
  });
});

const PUBLIC_PATH = "scripts/precision/labels.json";

/** Makes a sample file for gitlab flags and gives each flag the answer listed. */
async function sampleWith(
  file: string,
  keys: readonly string[],
  answers: readonly string[],
): Promise<void> {
  out = [];
  await runPrecision(
    options(["sample", file], stub({ gitlab: keys }).makeSample),
  );
  let text = readFileSync(file, "utf8");
  for (const answer of answers) {
    text = text.replace("    label:\n", `    label: ${answer}\n`);
  }
  writeFileSync(file, text);
  out = [];
}

describe("parseArgs for export and import", () => {
  it("reads both commands with one file", () => {
    expect(parseArgs(["export", "a.yaml"])).toEqual({
      ok: true,
      command: "export",
      file: "a.yaml",
    });
    expect(parseArgs(["import", "a.yaml"])).toEqual({
      ok: true,
      command: "import",
      file: "a.yaml",
    });
  });

  it("gives the usage for extra arguments or no file", () => {
    for (const argv of [
      ["export"],
      ["import"],
      ["export", "a.yaml", "--flags", "3"],
      ["import", "a.yaml", "extra"],
      ["export", "--corpus"],
    ]) {
      expect(parseArgs(argv)).toEqual({ ok: false, message: USAGE });
    }
  });

  it("lists both commands in the usage", () => {
    expect(USAGE).toContain("pnpm precision:export <label file>");
    expect(USAGE).toContain("pnpm precision:import <label file>");
  });
});

describe("runPrecision export", () => {
  it("writes the answers file and prints the exact lines", async () => {
    const file = join(dir, "labels.yaml");
    await sampleWith(file, [K1, K2, K3], ["right", "right", "wrong"]);
    expect(
      await runPrecision(options(["export", file], stub({}).makeSample)),
    ).toBe(0);
    expect(out).toEqual([
      "Wrote 3 answers to scripts/precision/labels.json (2 right, 1 wrong, 0 not sure).",
      "The file holds flag keys and answers only, no text from the docs.",
    ]);
    const published = readFileSync(join(dir, "repo", PUBLIC_PATH), "utf8");
    expect(published).toContain(K1);
    expect(published).not.toContain("Getting Started");
  });

  it("uses the singular for one answer", async () => {
    const file = join(dir, "labels.yaml");
    await sampleWith(file, [K1, K2], ["unsure"]);
    await runPrecision(options(["export", file], stub({}).makeSample));
    expect(out[0]).toBe(
      "Wrote 1 answer to scripts/precision/labels.json (0 right, 0 wrong, 1 not sure).",
    );
  });

  it("does not create the folder when it is missing", async () => {
    const file = join(dir, "labels.yaml");
    await sampleWith(file, [K1], ["right"]);
    rmSync(join(dir, "repo", "scripts"), { recursive: true });
    expect(
      await runPrecision(options(["export", file], stub({}).makeSample)),
    ).toBe(2);
    expect(err).toEqual([
      "Precision failed: The published answers can't be written.",
    ]);
    expect(existsSync(join(dir, "repo", "scripts"))).toBe(false);
  });

  it("returns 2 with the message when there is no label file", async () => {
    const file = join(dir, "none.yaml");
    expect(
      await runPrecision(options(["export", file], stub({}).makeSample)),
    ).toBe(2);
    expect(out).toEqual([
      `No label file at ${file}. Make one with pnpm precision:sample first.`,
    ]);
  });
});

describe("runPrecision import", () => {
  async function published(keys: readonly string[], answers: string[]) {
    const source = join(dir, "source.yaml");
    await sampleWith(source, keys, answers);
    await runPrecision(options(["export", source], stub({}).makeSample));
    out = [];
  }

  it("fills the answers and prints the exact lines", async () => {
    await published([K1, K2, K3], ["right", "wrong", "unsure"]);
    const file = join(dir, "mine.yaml");
    await sampleWith(file, [K1, K2, K3], []);
    expect(
      await runPrecision(options(["import", file], stub({}).makeSample)),
    ).toBe(0);
    expect(out).toEqual([
      "Filled in 3 answers from scripts/precision/labels.json.",
      "Every flag in the sample has a published answer.",
      `Next: pnpm precision:score ${file}`,
    ]);
    const after = parseLabelFile(readFileSync(file, "utf8"));
    expect(after.flags.map((flag) => flag.label)).toEqual([
      "right",
      "wrong",
      "unsure",
    ]);
  });

  it("prints the plural lines for same, kept, unanswered and unused", async () => {
    await published(
      [K1, K2, K3, "0000000000000004", "0000000000000005"],
      ["right", "right", "right", "right", "right"],
    );
    const file = join(dir, "mine.yaml");
    // K1 and K2 same, K3 and 04 different, K5 left out of the sample.
    await sampleWith(
      file,
      [K1, K2, K3, "0000000000000004", "0000000000000006", "0000000000000007"],
      ["right", "right", "wrong", "wrong"],
    );
    await runPrecision(options(["import", file], stub({}).makeSample));
    expect(out).toEqual([
      "Filled in 0 answers from scripts/precision/labels.json.",
      "2 flags already had the same answer.",
      "2 flags already had a different answer; yours are kept.",
      "2 flags in the sample have no published answer.",
      "1 published answer matches no flag in the sample.",
      `Next: pnpm precision:score ${file}`,
    ]);
  });

  it("prints the singular lines", async () => {
    await published([K1, K2, K3], ["right", "right", "right"]);
    const file = join(dir, "mine.yaml");
    await sampleWith(file, [K1, K2], ["right", "wrong"]);
    await runPrecision(options(["import", file], stub({}).makeSample));
    expect(out).toEqual([
      "Filled in 0 answers from scripts/precision/labels.json.",
      "1 flag already had the same answer.",
      "1 flag already had a different answer; yours is kept.",
      "Every flag in the sample has a published answer.",
      "1 published answer matches no flag in the sample.",
      `Next: pnpm precision:score ${file}`,
    ]);
    out = [];
    await sampleWith(join(dir, "other.yaml"), [K1, "0000000000000009"], []);
    await runPrecision(
      options(["import", join(dir, "other.yaml")], stub({}).makeSample),
    );
    expect(out[0]).toBe(
      "Filled in 1 answer from scripts/precision/labels.json.",
    );
    expect(out).toContain("1 flag in the sample has no published answer.");
  });

  it("returns 2 when there is no label file", async () => {
    const file = join(dir, "none.yaml");
    expect(
      await runPrecision(options(["import", file], stub({}).makeSample)),
    ).toBe(2);
    expect(out).toEqual([
      `No label file at ${file}. Make one with pnpm precision:sample first.`,
    ]);
  });

  it("returns 2 when there are no published answers", async () => {
    const file = join(dir, "mine.yaml");
    await sampleWith(file, [K1], []);
    expect(
      await runPrecision(options(["import", file], stub({}).makeSample)),
    ).toBe(2);
    expect(out).toEqual([
      "No published answers at scripts/precision/labels.json.",
    ]);
  });

  it("returns 2 with one plain line when a commit differs", async () => {
    await published([K1], ["right"]);
    const file = join(dir, "mine.yaml");
    await sampleWith(file, [K1], []);
    writeFileSync(
      file,
      readFileSync(file, "utf8").replaceAll("a".repeat(40), "d".repeat(40)),
    );
    expect(
      await runPrecision(options(["import", file], stub({}).makeSample)),
    ).toBe(2);
    expect(err).toHaveLength(1);
    expect(err[0]).toContain("Run pnpm corpora and make the sample again.");
  });

  it("refuses a label file inside the repo and leaves it alone", async () => {
    await published([K1], ["right"]);
    const inside = join(dir, "repo", "mine.yaml");
    await sampleWith(join(dir, "mine.yaml"), [K1], []);
    const text = readFileSync(join(dir, "mine.yaml"), "utf8");
    writeFileSync(inside, text);
    expect(
      await runPrecision(options(["import", inside], stub({}).makeSample)),
    ).toBe(2);
    expect(err[0]).toContain("must be outside the Tulis repo");
    expect(readFileSync(inside, "utf8")).toBe(text);
  });
});
