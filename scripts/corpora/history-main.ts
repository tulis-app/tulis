import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createHistoryGitRunner,
  fetchAllHistoryCorpora,
} from "./fetch-history-corpus.ts";
import { loadHistoryCorpusList } from "./history-corpus-list.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));

try {
  const entries = loadHistoryCorpusList(
    join(root, "scripts", "corpora", "history-corpora.json"),
    join(root, "scripts", "corpora", "corpora.json"),
  );
  await fetchAllHistoryCorpora(
    entries,
    join(root, ".cache", "corpora-history"),
    { git: createHistoryGitRunner(), log: console.log },
  );
} catch (error) {
  const message = error instanceof Error ? error.message : "unknown error";
  console.error(`History corpus fetch failed: ${message}`);
  process.exitCode = 1;
}
