import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCli } from "@tulis/cli";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { CORPUS_SETTINGS } from "./corpus-copy.ts";
import { runMeasurement, type Measurement } from "./harness.ts";
import {
  MEASUREMENTS,
  createIndexFirstMeasurement,
  createIndexHistoryMeasurement,
  findMeasurement,
  selectMeasurements,
} from "./measurements.ts";

const NAMES = [
  "index-first-kubernetes",
  "index-first-gitlab",
  "index-again-kubernetes",
  "index-again-gitlab",
];
const HISTORY_NAMES = ["history-kubernetes", "history-govuk"];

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
  it("holds the four index measurements and the two history ones", () => {
    expect(MEASUREMENTS.map((m) => m.name)).toEqual([
      ...NAMES,
      ...HISTORY_NAMES,
    ]);
  });

  it("gives each a description and the planned run counts", () => {
    for (const measurement of MEASUREMENTS) {
      expect(measurement.description.endsWith(".")).toBe(true);
      const again = measurement.name.startsWith("index-again");
      expect(measurement.warmups).toBe(again ? 1 : 0);
      expect(measurement.iterations).toBe(again ? 5 : 3);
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
  it.each([...NAMES, ...HISTORY_NAMES])("finds %s", (name) => {
    expect(findMeasurement(name)?.name).toBe(name);
  });

  it("returns undefined for an unknown name", () => {
    expect(findMeasurement("nope")).toBeUndefined();
  });
});

describe("selectMeasurements", () => {
  it("returns every measurement when no name is given", () => {
    expect(selectMeasurements([]).map((m) => m.name)).toEqual(
      MEASUREMENTS.map((m) => m.name),
    );
  });

  it("returns only the named ones, in the order given, once each", () => {
    expect(
      selectMeasurements([
        "history-govuk",
        "index-first-gitlab",
        "history-govuk",
      ]).map((m) => m.name),
    ).toEqual(["history-govuk", "index-first-gitlab"]);
  });

  it("fails on an unknown name, even next to good ones", () => {
    expect(() => selectMeasurements(["history-govuk", "nope"])).toThrow(
      /Unknown measurement "nope"/,
    );
  });
});

describe("history measurement", () => {
  it("fails in setup with a pointer to pnpm corpora:history", async () => {
    const measurement = createIndexHistoryMeasurement({
      name: "history-missing",
      description: "tulis index on nothing.",
      corpusDir: join(process.cwd(), "no-such-history-corpus"),
      configYaml: "version: 1\n",
    });
    await expect(runMeasurement(measurement)).rejects.toThrow(
      "Run pnpm corpora:history first.",
    );
  });

  async function withHistoryMeasurement(
    indexStep: (cwd: string) => Promise<void>,
    body: (measurement: Measurement, copyDir: () => string) => Promise<void>,
    prepare: (corpusDir: string) => void = () => undefined,
  ): Promise<void> {
    const repo = await tinyCorpus();
    prepare(repo.dir);
    let dir = "";
    const measurement = createIndexHistoryMeasurement({
      name: "history-tiny",
      description: "tulis index on a tiny repo.",
      corpusDir: repo.dir,
      configYaml: CORPUS_SETTINGS.kubernetes.configYaml,
      indexStep: (cwd) => {
        dir = cwd;
        return indexStep(cwd);
      },
    });
    await measurement.setup?.();
    try {
      // As the harness does before every run: setup's cache build may have written history.json.
      await measurement.beforeEach?.();
      await body(measurement, () => dir);
    } finally {
      await measurement.teardown?.();
    }
  }

  it("deletes only history.json before each run", async () => {
    await withHistoryMeasurement(
      () => Promise.resolve(),
      async (measurement, copyDir) => {
        // Running once lets the step record the copy folder (it fails: no history.json).
        await expect(measurement.run()).rejects.toThrow("history.json");
        const cacheDir = join(copyDir(), ".git", "tulis", "cache");
        mkdirSync(cacheDir, { recursive: true });
        writeFileSync(join(cacheDir, "history.json"), "{}");
        writeFileSync(join(cacheDir, "other.json"), "{}");
        await measurement.beforeEach?.();
        expect(existsSync(join(cacheDir, "history.json"))).toBe(false);
        expect(existsSync(join(cacheDir, "other.json"))).toBe(true);
      },
    );
  });

  it("runs on a copy that does not carry the corpus's shallow marker", async () => {
    let shallowInCopy: boolean | undefined;
    await withHistoryMeasurement(
      (cwd) => {
        shallowInCopy = existsSync(join(cwd, ".git", "shallow"));
        return Promise.resolve();
      },
      async (measurement) => {
        await expect(measurement.run()).rejects.toThrow("history.json");
      },
      (corpusDir) => {
        writeFileSync(join(corpusDir, ".git", "shallow"), "");
      },
    );
    expect(shallowInCopy).toBe(false);
  });

  it("fails a run that leaves no history.json", async () => {
    await withHistoryMeasurement(
      () => Promise.resolve(),
      async (measurement) => {
        await expect(measurement.run()).rejects.toThrow(
          "history.json was not written",
        );
      },
    );
  });

  it("passes a run that writes history.json", async () => {
    await withHistoryMeasurement(
      (cwd) => {
        const cacheDir = join(cwd, ".git", "tulis", "cache");
        mkdirSync(cacheDir, { recursive: true });
        writeFileSync(join(cacheDir, "history.json"), "{}");
        return Promise.resolve();
      },
      async (measurement) => {
        await expect(measurement.run()).resolves.toBeUndefined();
      },
    );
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
    ["govuk", CORPUS_SETTINGS.govuk.configYaml],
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
