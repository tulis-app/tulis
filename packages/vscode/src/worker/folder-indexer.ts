// Indexes one folder for the editor. Runs in the worker.
import { buildIndex } from "@tulis/pena";
import type { IndexOutcome, WorkerSetup } from "./messages.js";
import { failed, failureFor, openFolder } from "./open-folder.js";

export interface FolderIndexer {
  index(folder: string): Promise<IndexOutcome>;
  /** Settles when the work asked for so far for this folder is done; at once when there is none. */
  settled(folder: string): Promise<void>;
}

async function indexFolder(
  setup: WorkerSetup,
  folder: string,
): Promise<IndexOutcome> {
  const started = performance.now();
  try {
    const opened = await openFolder(setup, folder);
    if (opened === undefined) {
      return failed("not-a-repo");
    }
    const { runner, config, groups } = opened.repo;
    const built = await buildIndex({ runner, config, groups });
    const docs = built.docs.filter((doc) => doc.outcome === "analysed").length;
    return { kind: "indexed", docs, ms: performance.now() - started };
  } catch (error) {
    return failureFor(error);
  }
}

export function createFolderIndexer(setup: WorkerSetup): FolderIndexer {
  // One build at a time, because each uses a good deal of memory.
  let previous: Promise<unknown> = Promise.resolve();
  // The last work asked for in each folder, which ends after all before it.
  const latest = new Map<string, Promise<unknown>>();
  return {
    index(folder) {
      // indexFolder never rejects, so one failure can't stop the next.
      const result = previous.then(() => indexFolder(setup, folder));
      previous = result;
      latest.set(folder, result);
      return result;
    },
    async settled(folder) {
      await latest.get(folder);
    },
  };
}
