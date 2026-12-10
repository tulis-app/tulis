import { existsSync } from "node:fs";
import { join } from "node:path";
import { runCli } from "@tulis/cli";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { CORPUS_SETTINGS } from "./corpus-copy.ts";
import { runMeasurement } from "./harness.ts";
import {
  MEASUREMENTS,
  createIndexFirstMeasurement,
  findMeasurement,
} from "./measurements.ts";

const NAMES = [
  "index-first-kubernetes",
  "index-first-gitlab",
  "index-again-kubernetes",
  "index-again-gitlab",
];

const repos: TestRepo[] = [];

afterEach(() => {
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
});

async function tinyCorpus(): Promise<TestRepo> {
  const repo = await createTestRepo();
  repos.push(repo);
  await repo.commit({
    message: "docs",
    files: {
      "content/en/docs/a.md": "---\ncontent_type: concept\n---\n# A\n\nText.\n",
      "doc/api/b.md": "# B\n\nText.\n",
    },
  });
  return repo;
}

describe("MEASUREMENTS", () => {
  it("holds exactly the four index measurements", () => {
    expect(MEASUREMENTS.map((m) => m.name)).toEqual(NAMES);
  });

  it("gives each a description and the planned run counts", () => {
    for (const measurement of MEASUREMENTS) {
      expect(measurement.description.endsWith(".")).toBe(true);
      const first = measurement.name.startsWith("index-first");
      expect(measurement.warmups).toBe(first ? 0 : 1);
      expect(measurement.iterations).toBe(first ? 3 : 5);
    }
  });

  it("has hooks on every measurement", () => {
    for (const measurement of MEASUREMENTS) {
      expect(measurement.setup !== undefined).toBe(true);
      expect(measurement.teardown !== undefined).toBe(true);
    }
  });

  it("has measurements that runMeasurement accepts by name", async () => {
    for (const measurement of MEASUREMENTS) {
      // Only the name check: a bad iteration count stops before any hook runs.
      await expect(
        runMeasurement({ ...measurement, iterations: 0 }),
      ).rejects.toThrow(/iterations/);
    }
  });
});

describe("findMeasurement", () => {
  it.each(NAMES)("finds %s", (name) => {
    expect(findMeasurement(name)?.name).toBe(name);
  });

  it("returns undefined for an unknown name", () => {
    expect(findMeasurement("nope")).toBeUndefined();
  });
});

describe("index-first measurement", () => {
  it("builds a copy, resets the cache before each run, and cleans up", async () => {
    const repo = await tinyCorpus();
    const measurement = createIndexFirstMeasurement({
      name: "index-first-tiny",
      description: "tulis index on a tiny repo.",
      corpusDir: repo.dir,
      configYaml: CORPUS_SETTINGS.kubernetes.configYaml,
    });
    await measurement.setup?.();
    await measurement.beforeEach?.();
    await measurement.run();
    await measurement.beforeEach?.();
    await measurement.run();
    await measurement.teardown?.();
    expect(await repo.git(["status", "--porcelain"])).toBe("");
  });

  it("runs through the harness", async () => {
    const repo = await tinyCorpus();
    const result = await runMeasurement({
      ...createIndexFirstMeasurement({
        name: "index-first-tiny",
        description: "tulis index on a tiny repo.",
        corpusDir: repo.dir,
        configYaml: CORPUS_SETTINGS.gitlab.configYaml,
      }),
      iterations: 2,
    });
    expect(result.timing.runs).toBe(2);
  });

  it("throws with the stderr text when tulis index fails", async () => {
    const repo = await tinyCorpus();
    const measurement = createIndexFirstMeasurement({
      name: "index-first-broken",
      description: "tulis index with a broken config.",
      corpusDir: repo.dir,
      configYaml: "version: [\n",
    });
    await expect(runMeasurement(measurement)).rejects.toThrow(
      /exited with code 2.*config\.yaml/s,
    );
  });

  it("fails in setup when the corpus is missing", async () => {
    const measurement = createIndexFirstMeasurement({
      name: "index-first-missing",
      description: "tulis index on nothing.",
      corpusDir: join(process.cwd(), "no-such-corpus"),
      configYaml: "version: 1\n",
    });
    await expect(runMeasurement(measurement)).rejects.toThrow(
      /Corpus not found/,
    );
  });
});

describe("corpus settings", () => {
  it.each([
    ["kubernetes", CORPUS_SETTINGS.kubernetes.configYaml],
    ["gitlab", CORPUS_SETTINGS.gitlab.configYaml],
  ])("the %s config loads with no warnings", async (_name, configYaml) => {
    const repo = await tinyCorpus();
    repo.writeFile(".tulis/config.yaml", configYaml);
    const err: string[] = [];
    const code = await runCli(["index"], {
      cwd: repo.dir,
      env: process.env,
      stdout: { write: () => undefined },
      stderr: {
        write: (text) => {
          err.push(text);
        },
      },
    });
    expect(code).toBe(0);
    expect(err.join("")).not.toContain("config.yaml");
    expect(existsSync(join(repo.dir, ".git", "tulis"))).toBe(true);
  });
});
