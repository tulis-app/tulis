import { execFile } from "node:child_process";
import { rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCli } from "@tulis/cli";
import type { Measurement } from "./harness.ts";
import {
  CORPUS_SETTINGS,
  createCorpusCopy,
  type CorpusCopy,
} from "./corpus-copy.ts";

const CLI_MAIN = fileURLToPath(
  new URL("../../packages/cli/dist/main.js", import.meta.url),
);
const CORPORA_DIR = fileURLToPath(
  new URL("../../.cache/corpora/", import.meta.url),
);
const HISTORY_CORPORA_DIR = fileURLToPath(
  new URL("../../.cache/corpora-history/", import.meta.url),
);
/** Where `tulis index` saves the history pass, below the git folder. */
const HISTORY_STATE_PARTS = [".git", "tulis", "cache", "history.json"] as const;
const CHILD_TIMEOUT_MS = 10 * 60 * 1000;
const CHILD_MAX_BUFFER = 16 * 1024 * 1024;

export interface IndexMeasurementOptions {
  readonly name: string;
  readonly description: string;
  /** The corpus clone to copy. */
  readonly corpusDir: string;
  readonly configYaml: string;
}

/** Runs `tulis index` in-process in `cwd`. Throws, with the stderr text, on a non-zero exit code. */
async function runIndex(cwd: string): Promise<void> {
  const stderr: string[] = [];
  const exitCode = await runCli(["index"], {
    cwd,
    env: process.env,
    stdout: {
      write: () => undefined,
    },
    stderr: {
      write: (text) => {
        stderr.push(text);
      },
    },
  });
  if (exitCode !== 0) {
    throw new Error(
      `tulis index exited with code ${String(exitCode)}: ${stderr.join("").trim()}`,
    );
  }
}

/** Builds the cache with the built CLI in a child process, so its memory does not count here. */
function buildCacheInChild(cwd: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    execFile(
      process.execPath,
      [CLI_MAIN, "index"],
      {
        cwd,
        env: process.env,
        timeout: CHILD_TIMEOUT_MS,
        maxBuffer: CHILD_MAX_BUFFER,
        windowsHide: true,
      },
      (error, _stdout, stderr) => {
        if (error === null) {
          resolve();
          return;
        }
        reject(
          new Error(`Building the cache failed: ${stderr.trim()}`, {
            cause: error,
          }),
        );
      },
    );
  });
}

function requireCopy(copy: CorpusCopy | undefined): CorpusCopy {
  if (copy === undefined) {
    throw new Error("The corpus copy was not set up");
  }
  return copy;
}

/** `tulis index` from an empty cache: the cache is deleted before every run. */
export function createIndexFirstMeasurement(
  options: IndexMeasurementOptions,
): Measurement {
  let copy: CorpusCopy | undefined;
  return {
    name: options.name,
    description: options.description,
    warmups: 0,
    iterations: 3,
    async setup(): Promise<void> {
      copy = await createCorpusCopy(options);
    },
    async beforeEach(): Promise<void> {
      await requireCopy(copy).resetCache();
    },
    async run(): Promise<void> {
      await runIndex(requireCopy(copy).dir);
    },
    async teardown(): Promise<void> {
      await copy?.remove();
    },
  };
}

/** `tulis index` with a full cache, built once in a child process. */
export function createIndexAgainMeasurement(
  options: IndexMeasurementOptions,
): Measurement {
  let copy: CorpusCopy | undefined;
  return {
    name: options.name,
    description: options.description,
    warmups: 1,
    iterations: 5,
    async setup(): Promise<void> {
      const created = await createCorpusCopy(options);
      try {
        await buildCacheInChild(created.dir);
      } catch (error) {
        await created.remove();
        throw error;
      }
      copy = created;
    },
    async run(): Promise<void> {
      await runIndex(requireCopy(copy).dir);
    },
    async teardown(): Promise<void> {
      await copy?.remove();
    },
  };
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export interface HistoryMeasurementOptions extends IndexMeasurementOptions {
  /** Runs `tulis index` in a folder. Default: in-process. Tests replace it. */
  readonly indexStep?: (cwd: string) => Promise<void>;
}

/**
 * `tulis index` with a full cache, reading the history from scratch: only the
 * saved history state is deleted before each run. The copy is not shallow, so
 * Tulis reads the history of the corpus clone.
 */
export function createIndexHistoryMeasurement(
  options: HistoryMeasurementOptions,
): Measurement {
  const indexStep = options.indexStep ?? runIndex;
  let copy: CorpusCopy | undefined;
  return {
    name: options.name,
    description: options.description,
    warmups: 0,
    iterations: 3,
    async setup(): Promise<void> {
      if (!(await pathExists(join(options.corpusDir, ".git")))) {
        throw new Error(
          `History corpus not found at ${options.corpusDir}. Run pnpm corpora:history first.`,
        );
      }
      const created = await createCorpusCopy({
        corpusDir: options.corpusDir,
        configYaml: options.configYaml,
        withHistory: true,
      });
      try {
        await buildCacheInChild(created.dir);
      } catch (error) {
        await created.remove();
        throw error;
      }
      copy = created;
    },
    async beforeEach(): Promise<void> {
      await rm(join(requireCopy(copy).dir, ...HISTORY_STATE_PARTS), {
        force: true,
      });
    },
    async run(): Promise<void> {
      const { dir } = requireCopy(copy);
      await indexStep(dir);
      if (!(await pathExists(join(dir, ...HISTORY_STATE_PARTS)))) {
        throw new Error(
          "tulis index did not finish the history pass: history.json was not written",
        );
      }
    },
    async teardown(): Promise<void> {
      await copy?.remove();
    },
  };
}

const kubernetes = {
  corpusDir: join(CORPORA_DIR, CORPUS_SETTINGS.kubernetes.folder),
  configYaml: CORPUS_SETTINGS.kubernetes.configYaml,
};
const gitlab = {
  corpusDir: join(CORPORA_DIR, CORPUS_SETTINGS.gitlab.folder),
  configYaml: CORPUS_SETTINGS.gitlab.configYaml,
};

const historyKubernetes = {
  corpusDir: join(HISTORY_CORPORA_DIR, CORPUS_SETTINGS.kubernetes.folder),
  configYaml: CORPUS_SETTINGS.kubernetes.configYaml,
};
const historyGovuk = {
  corpusDir: join(HISTORY_CORPORA_DIR, CORPUS_SETTINGS.govuk.folder),
  configYaml: CORPUS_SETTINGS.govuk.configYaml,
};

export const MEASUREMENTS: readonly Measurement[] = [
  createIndexFirstMeasurement({
    ...kubernetes,
    name: "index-first-kubernetes",
    description:
      "tulis index on the Kubernetes docs with an empty cache, one worker.",
  }),
  createIndexFirstMeasurement({
    ...gitlab,
    name: "index-first-gitlab",
    description:
      "tulis index on the GitLab docs with an empty cache, one worker.",
  }),
  createIndexAgainMeasurement({
    ...kubernetes,
    name: "index-again-kubernetes",
    description:
      "tulis index on the Kubernetes docs with a full cache, one worker.",
  }),
  createIndexAgainMeasurement({
    ...gitlab,
    name: "index-again-gitlab",
    description:
      "tulis index on the GitLab docs with a full cache, one worker.",
  }),
  createIndexHistoryMeasurement({
    ...historyKubernetes,
    name: "history-kubernetes",
    description:
      "tulis index with a full cache, reading up to 5,000 commits of Kubernetes docs history from scratch, one worker.",
  }),
  createIndexHistoryMeasurement({
    ...historyGovuk,
    name: "history-govuk",
    description:
      "tulis index with a full cache, reading up to 5,000 commits of GOV.UK developer docs history from scratch, one worker.",
  }),
];

/** The measurement with this name, or undefined. */
export function findMeasurement(name: string): Measurement | undefined {
  return MEASUREMENTS.find((measurement) => measurement.name === name);
}

/**
 * The measurements to run: all of them when `names` is empty, otherwise the
 * named ones in the order given (a repeated name runs once). Throws on an
 * unknown name.
 */
export function selectMeasurements(names: readonly string[]): Measurement[] {
  if (names.length === 0) {
    return [...MEASUREMENTS];
  }
  const selected: Measurement[] = [];
  for (const name of names) {
    const measurement = findMeasurement(name);
    if (measurement === undefined) {
      throw new Error(
        `Unknown measurement "${name.slice(0, 64)}". Known names: ${MEASUREMENTS.map((m) => m.name).join(", ")}`,
      );
    }
    if (!selected.includes(measurement)) {
      selected.push(measurement);
    }
  }
  return selected;
}
