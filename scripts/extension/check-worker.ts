// Runs on a worker thread inside VS Code: uses each of the packed engine's own
// workers and sends back how many pages the index read.
import { parentPort, workerData } from "node:worker_threads";
import {
  buildIndex,
  collectRepoSpellings,
  createDocPreparer,
  createGitRunner,
  DEFAULT_CONFIG,
  findGit,
  loadSeedGroups,
} from "tulis:engine";

const folder: unknown = workerData;
if (typeof folder !== "string") throw new Error("No folder to index.");

const groups = await loadSeedGroups();
const runner = createGitRunner(await findGit(), folder);
const config = DEFAULT_CONFIG;
// In full, or an index saved earlier would answer and no page would be read.
const index = await buildIndex({ runner, config, groups, refresh: "full" });

const preparer = createDocPreparer();
const prepared = await preparer.prepare("# Title\n\nOpen it.\n", "markdown");
await preparer.close();
if (prepared.kind !== "prepared") throw new Error("A page can't be prepared.");

const spellings = await collectRepoSpellings({
  runner,
  config,
  repo: "sample",
});
if (spellings.docsCounted !== index.docs.length) {
  throw new Error("The spelling count missed some pages.");
}

parentPort?.postMessage(
  index.docs.filter((doc) => doc.outcome === "analysed").length,
);
