import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CorpusSample } from "./precision-types.ts";
import { assertOutsideRepo, parseArgs, runPrecision } from "./run-precision.ts";
import type { RunPrecisionOptions } from "./run-precision.ts";
import { SNAPSHOT_CORPORA } from "../snapshots/snapshot-types.ts";

const caseInsensitive =
  process.platform === "darwin" || process.platform === "win32";

let base = "";
let repo = "";
let outside = "";
let out: string[] = [];
let err: string[] = [];

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), "tulis-outside-")));
  repo = join(base, "Repo");
  outside = join(base, "elsewhere");
  mkdirSync(join(repo, "scripts"), { recursive: true });
  mkdirSync(outside);
  out = [];
  err = [];
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

function sampleOptions(file: string): RunPrecisionOptions {
  const args = parseArgs(["sample", file, "--corpus", "gitlab"]);
  if (!args.ok || args.command !== "sample") {
    throw new Error("bad test arguments");
  }
  return {
    args,
    repoRoot: repo,
    corporaDir: join(repo, ".cache", "corpora"),
    corpusUrls: new Map(SNAPSHOT_CORPORA.map((c) => [c.name, "https://x"])),
    makeSample: (): Promise<CorpusSample> =>
      Promise.resolve({
        info: {
          name: "gitlab",
          commit: "a".repeat(40),
          docs: 1,
          flagsFound: 0,
        },
        flags: [],
      }),
    today: () => new Date("2026-12-10T00:00:00Z"),
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
  };
}

async function refused(file: string): Promise<void> {
  err = [];
  const code = await runPrecision(sampleOptions(file));
  expect(code).toBe(2);
  expect(err).toEqual([
    `Precision failed: The label file holds text from the docs, so it must be outside the Tulis repo. Choose a path outside ${repo}.`,
  ]);
  expect(out).toEqual([]);
}

describe("sample refuses a path inside the repo", () => {
  it("refuses a relative path, taken from the repo root", async () => {
    await refused("scripts/x.yaml");
    expect(existsSync(join(repo, "scripts", "x.yaml"))).toBe(false);
  });

  it("refuses the repo root itself", async () => {
    await refused(repo);
  });

  it("refuses a path that goes through .. and ends inside", async () => {
    await refused(join(outside, "..", "Repo", "scripts", "x.yaml"));
    expect(existsSync(join(repo, "scripts", "x.yaml"))).toBe(false);
  });

  it("refuses a new folder inside the repo and does not create it", async () => {
    await refused(join(repo, "new-folder", "x.yaml"));
    expect(existsSync(join(repo, "new-folder"))).toBe(false);
  });

  it.skipIf(!caseInsensitive)(
    "refuses a path with changed letter case",
    async () => {
      await refused(join(base, "REPO", "Scripts", "x.yaml"));
      expect(existsSync(join(repo, "scripts", "x.yaml"))).toBe(false);
    },
  );

  it("refuses a path through a linked folder that points into the repo", async () => {
    // A junction works on Windows without admin rights.
    symlinkSync(join(repo, "scripts"), join(outside, "link"), "junction");
    await refused(join(outside, "link", "x.yaml"));
    await refused(join(outside, "link", "deeper", "x.yaml"));
    expect(existsSync(join(repo, "scripts", "x.yaml"))).toBe(false);
  });

  it("refuses when the repo root is reached through a link", async () => {
    symlinkSync(repo, join(outside, "repo-link"), "junction");
    await refused(join(outside, "repo-link", "x.yaml"));
  });
});

describe("sample accepts a path outside the repo", () => {
  it("writes the file", async () => {
    const file = join(outside, "nested", "labels.yaml");
    expect(await runPrecision(sampleOptions(file))).toBe(0);
    expect(err).toEqual([]);
    expect(existsSync(file)).toBe(true);
  });

  it("accepts a sibling whose name starts like the repo folder", async () => {
    const file = join(base, "Repo-notes", "labels.yaml");
    expect(await runPrecision(sampleOptions(file))).toBe(0);
    expect(existsSync(file)).toBe(true);
  });
});

describe("assertOutsideRepo", () => {
  it("passes outside and throws inside", async () => {
    await expect(
      assertOutsideRepo(join(outside, "x.yaml"), repo),
    ).resolves.toBeUndefined();
    await expect(assertOutsideRepo(join(repo, "x.yaml"), repo)).rejects.toThrow(
      "must be outside the Tulis repo",
    );
  });
});
