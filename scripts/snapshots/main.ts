import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeCorpusSnapshot } from "./make-snapshot.ts";
import { parseArgs, runSnapshots } from "./run-snapshots.ts";
import { APPROVED_DIR } from "./snapshot-types.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));

const args = parseArgs(process.argv.slice(2));
if (!args.ok) {
  console.error(args.message);
  process.exitCode = 2;
} else {
  process.exitCode = await runSnapshots({
    corpora: args.corpora,
    approve: args.approve,
    approvedDir: join(root, APPROVED_DIR),
    corporaDir: join(root, ".cache", "corpora"),
    makeSnapshot: makeCorpusSnapshot,
    print: console.log,
  });
}
