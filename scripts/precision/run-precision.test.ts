import {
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
  mkdirSync(join(dir, "repo"));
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
      "Usage: pnpm precision:sample <label file> [--corpus <name>]... [--flags <n>] [--pages <n>]\n       pnpm precision:score <label file>",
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
