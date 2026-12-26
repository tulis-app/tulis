// Indexes one folder for the editor. Runs in the worker.
import {
  buildHouseStyleReport,
  buildIndex,
  readCommitDate,
  type PageCheckRepo,
} from "@tulis/pena";
import type { IndexOutcome, WorkerSetup } from "./messages.js";
import { failed, failureIn, openFolder } from "./open-folder.js";
import type { Progress } from "./progress-throttle.js";

export interface FolderIndexer {
  index(
    folder: string,
    onProgress?: (progress: Progress) => void,
  ): Promise<IndexOutcome>;
  /** Settles when the work asked for so far for this folder is done; at once when there is none. */
  settled(folder: string): Promise<void>;
}

type Indexed = Extract<IndexOutcome, { kind: "indexed" }>;

/**
 * What the report would say was learned. When it can't be worked out, there
 * are no conventions to count, because the folder is learned either way.
 */
async function summarise(
  { runner, config, groups }: PageCheckRepo,
  built: Awaited<ReturnType<typeof buildIndex>>,
): Promise<Pick<Indexed, "conventions" | "tooFewDocs">> {
  try {
    const committedAt = await readCommitDate(runner, built.prod.commit);
    const report = buildHouseStyleReport(built, config, committedAt, groups);
    const { conventionCount: conventions, tooFewDocs } = report;
    return { conventions, tooFewDocs };
  } catch {
    return { conventions: 0, tooFewDocs: undefined };
  }
}

async function indexFolder(
  setup: WorkerSetup,
  folder: string,
  onProgress: ((progress: Progress) => void) | undefined,
): Promise<IndexOutcome> {
  const started = performance.now();
  try {
    const opened = await openFolder(setup, folder);
    if (opened === undefined) {
      return failed("not-a-repo");
    }
    const { runner, config, groups } = opened.repo;
    const built = await buildIndex({
      runner,
      config,
      groups,
      ...(onProgress === undefined ? {} : { onProgress }),
    });
    const docs = built.docs.filter((doc) => doc.outcome === "analysed").length;
    const found = await summarise(opened.repo, built);
    const shallow =
      built.recency.kind === "equal" &&
      built.recency.reason === "shallow-clone";
    const ms = performance.now() - started;
    return { kind: "indexed", docs, ...found, shallow, ms };
  } catch (error) {
    return failureIn(setup, folder, error);
  }
}

export function createFolderIndexer(setup: WorkerSetup): FolderIndexer {
  // One build at a time, because each uses a good deal of memory.
  let previous: Promise<unknown> = Promise.resolve();
  // The last work asked for in each folder, which ends after all before it.
  const latest = new Map<string, Promise<unknown>>();
  return {
    index(folder, onProgress) {
      // indexFolder never rejects, so one failure can't stop the next.
      const result = previous.then(() =>
        indexFolder(setup, folder, onProgress),
      );
      previous = result;
      latest.set(folder, result);
      return result;
    },
    async settled(folder) {
      await latest.get(folder);
    },
  };
}
