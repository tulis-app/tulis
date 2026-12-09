import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MakeSnapshotOptions } from "./make-snapshot.ts";
import { parseArgs, runSnapshots } from "./run-snapshots.ts";
import { readApproved } from "./snapshot-store.ts";
import { SNAPSHOT_CORPORA } from "./snapshot-types.ts";
import type { CorpusSnapshot, SnapshotCorpus } from "./snapshot-types.ts";

const NAMES = SNAPSHOT_CORPORA.map((corpus) => corpus.name);

function fakeSnapshot(corpus: string, conventionCount = 1): CorpusSnapshot {
  return {
    formatVersion: 1,
    corpus,
    commit: "a".repeat(40),
    report: { conventionCount },
    checks: [],
  };
}

let dir = "";
let printed: string[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tulis-run-snapshots-"));
  printed = [];
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

interface Setup {
  readonly approve?: boolean;
  readonly corpora?: readonly SnapshotCorpus[];
  readonly count?: (name: string) => number;
  readonly fail?: readonly string[];
}

function run(setup: Setup = {}): Promise<number> {
  return runSnapshots({
    corpora: setup.corpora ?? SNAPSHOT_CORPORA,
    approve: setup.approve ?? false,
    approvedDir: dir,
    corporaDir: "unused",
    makeSnapshot: (options: MakeSnapshotOptions) => {
      const name = options.corpus.name;
      if (setup.fail?.includes(name) === true) {
        return Promise.reject(new Error(`${name} exploded\nsecond line`));
      }
      return Promise.resolve(fakeSnapshot(name, setup.count?.(name) ?? 1));
    },
    print: (line) => printed.push(line),
  });
}

describe("runSnapshots", () => {
  it("calls print with the line only (console.log prints extra arguments)", async () => {
    await run({ approve: true });
    const calls: unknown[][] = [];
    await runSnapshots({
      corpora: SNAPSHOT_CORPORA,
      approve: false,
      approvedDir: dir,
      corporaDir: "unused",
      makeSnapshot: (options: MakeSnapshotOptions) =>
        Promise.resolve(fakeSnapshot(options.corpus.name, 2)),
      print: (...args: unknown[]) => {
        calls.push(args);
      },
    });
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((args) => args.length === 1)).toBe(true);
  });

  it("approves everything on the first run, then reports all same", async () => {
    expect(await run({ approve: true })).toBe(0);
    expect(printed[0]).toBe(`${String(NAMES[0])}: approved (1 difference).`);
    printed = [];
    expect(await run()).toBe(0);
    expect(printed).toEqual([
      ...NAMES.map((name) => `${name}: same as approved.`),
      "Corpus snapshots: all 6 same as approved.",
    ]);
  });

  it("exits 1 and summarises when one corpus changed", async () => {
    await run({ approve: true });
    printed = [];
    const code = await run({ count: (name) => (name === "gitlab" ? 2 : 1) });
    expect(code).toBe(1);
    const at = printed.indexOf("gitlab: changed (1 difference):");
    expect(at).toBeGreaterThan(-1);
    expect(printed[at + 1]).toBe("  report: convention count 1 to 2");
    expect(printed[at + 2]).toMatch(/: same as approved\.$/);
    expect(printed.at(-1)).toBe(
      "Corpus snapshots: 1 of 6 changed. If the changes are intended, run: pnpm snapshots --approve",
    );
  });

  it("says how many differences when there are several", async () => {
    await run({ approve: true });
    printed = [];
    await runSnapshots({
      corpora: SNAPSHOT_CORPORA.slice(0, 1),
      approve: false,
      approvedDir: dir,
      corporaDir: "unused",
      makeSnapshot: (options: MakeSnapshotOptions) =>
        Promise.resolve({
          ...fakeSnapshot(options.corpus.name, 2),
          commit: "b".repeat(40),
        }),
      print: (line) => printed.push(line),
    });
    expect(printed[0]).toBe(`${NAMES[0] ?? ""}: changed (2 differences):`);
    expect(printed[1]?.startsWith("  ")).toBe(true);
    expect(printed[2]?.startsWith("  ")).toBe(true);
  });

  it("prints only the one line when there is no approved file yet", async () => {
    await run();
    expect(printed[0]).toBe(`${NAMES[0] ?? ""}: no approved snapshot yet.`);
  });

  it("goes in SNAPSHOT_CORPORA order, one at a time", async () => {
    const order: string[] = [];
    await runSnapshots({
      corpora: SNAPSHOT_CORPORA,
      approve: false,
      approvedDir: dir,
      corporaDir: "unused",
      makeSnapshot: (options) => {
        order.push(options.corpus.name);
        return Promise.resolve(fakeSnapshot(options.corpus.name));
      },
      print: () => undefined,
    });
    expect(order).toEqual(NAMES);
  });

  it("names the corpora to rerun when only some were run", async () => {
    const some = SNAPSHOT_CORPORA.slice(0, 2);
    expect(await run({ corpora: some })).toBe(1);
    expect(printed.at(-1)).toBe(
      `Corpus snapshots: 2 of 2 changed. If the changes are intended, run: pnpm snapshots --approve --corpus ${String(NAMES[0])} --corpus ${String(NAMES[1])}`,
    );
  });

  it("approve writes only changed corpora", async () => {
    await run({ approve: true });
    printed = [];
    const code = await run({
      approve: true,
      count: (name) => (name === "gitlab" ? 2 : 1),
    });
    expect(code).toBe(0);
    expect(printed).toContain("gitlab: approved (1 difference).");
    expect(printed).toContain("medplum: same as approved, nothing to write.");
    expect((await readApproved(dir, "gitlab"))?.report).toEqual({
      conventionCount: 2,
    });
    printed = [];
    expect(await run({ count: (name) => (name === "gitlab" ? 2 : 1) })).toBe(0);
  });

  it("continues after an error and exits 2", async () => {
    const code = await run({ approve: true, fail: ["gitlab"] });
    expect(code).toBe(2);
    expect(printed).toContain("gitlab: gitlab exploded");
    expect(printed.join("\n")).not.toContain("second line");
    expect(printed).toContain(
      `${String(NAMES.at(-1))}: approved (1 difference).`,
    );
    expect(readdirSync(dir).sort()).toEqual(
      NAMES.filter((name) => name !== "gitlab")
        .map((name) => `${name}.json`)
        .sort(),
    );
    expect(printed.at(-1)).toBe("Corpus snapshots: 1 of 6 could not be made.");
  });

  it("exits 2 without approve too, and says so", async () => {
    expect(await run({ fail: ["dbt-docs"] })).toBe(2);
    expect(printed).toContain("Corpus snapshots: 1 of 6 could not be made.");
    expect(printed.join("\n")).not.toContain("all 6 same");
  });

  it("treats an unreadable approved file as an error and keeps it", async () => {
    writeFileSync(join(dir, "gitlab.json"), "{ nope");
    const gitlab = SNAPSHOT_CORPORA.filter((c) => c.name === "gitlab");
    expect(await run({ approve: true, corpora: gitlab })).toBe(2);
    expect(printed.at(-2)).toBe(
      "gitlab: Approved snapshot gitlab.json is not valid JSON.",
    );
    expect(readFileSync(join(dir, "gitlab.json"), "utf8")).toBe("{ nope");
  });
});

describe("parseArgs", () => {
  it("defaults to every corpus without approving", () => {
    expect(parseArgs([])).toEqual({
      ok: true,
      approve: false,
      corpora: SNAPSHOT_CORPORA,
    });
  });

  it("reads --approve", () => {
    expect(parseArgs(["--approve"])).toMatchObject({ ok: true, approve: true });
  });

  it("reads repeated --corpus in SNAPSHOT_CORPORA order", () => {
    const result = parseArgs(["--corpus", "medplum", "--corpus", "gitlab"]);
    expect(result.ok && result.corpora.map((c) => c.name)).toEqual([
      "gitlab",
      "medplum",
    ]);
  });

  it("refuses unknown names and lists the valid ones", () => {
    for (const bad of ["nope", "../x", "-x", "", "medplum/../gitlab"]) {
      const result = parseArgs(["--corpus", bad]);
      expect(result.ok).toBe(false);
      expect(!result.ok && result.message).toContain(NAMES.join(", "));
    }
  });

  it("refuses --corpus with no name", () => {
    expect(parseArgs(["--corpus"]).ok).toBe(false);
  });

  it("refuses unknown options with a usage line", () => {
    const result = parseArgs(["--force"]);
    expect(result).toEqual({
      ok: false,
      message: "Usage: pnpm snapshots [--approve] [--corpus <name>]...",
    });
    expect(parseArgs(["medplum"]).ok).toBe(false);
  });
});
