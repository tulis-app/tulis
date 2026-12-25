// Indexes one folder for the editor. Runs in the worker.
import {
  GitSetupError,
  NoProdRefError,
  TeamFileUseError,
  buildIndex,
  createGitRunner,
  findGit,
  findRepoRoot,
  loadTeamSetup,
} from "@tulis/pena";
import {
  isErrorName,
  type FolderProblem,
  type IndexOutcome,
  type WorkerSetup,
} from "./messages.js";

export interface FolderIndexer {
  index(folder: string): Promise<IndexOutcome>;
}

function failed(problem: FolderProblem, errorName?: string): IndexOutcome {
  return { kind: "failed", problem, errorName };
}

function classNameOf(error: unknown): string | undefined {
  try {
    const name: unknown =
      error instanceof Error ? error.constructor.name : undefined;
    return isErrorName(name) ? name : undefined;
  } catch {
    // An odd error without a class must still get an answer.
    return undefined;
  }
}

/** Never carries the error's message, which can hold text from the repo. */
function failureFor(error: unknown): IndexOutcome {
  if (error instanceof GitSetupError) {
    return failed("no-git");
  }
  if (error instanceof NoProdRefError) {
    return failed("no-prod-branch");
  }
  if (error instanceof TeamFileUseError) {
    return failed("team-file");
  }
  return failed("other", classNameOf(error));
}

async function indexFolder(
  setup: WorkerSetup,
  folder: string,
): Promise<IndexOutcome> {
  const started = performance.now();
  try {
    const git = await findGit(
      setup.gitPath === undefined ? {} : { gitPath: setup.gitPath },
    );
    const found = await findRepoRoot(createGitRunner(git, folder));
    if (found.kind === "not-a-repo") {
      return failed("not-a-repo");
    }
    const { config, groups } = await loadTeamSetup(found.root);
    const runner = createGitRunner(git, found.root);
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
  return {
    index(folder) {
      // indexFolder never rejects, so one failure can't stop the next.
      const result = previous.then(() => indexFolder(setup, folder));
      previous = result;
      return result;
    },
  };
}
