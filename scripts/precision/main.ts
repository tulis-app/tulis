import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadCorpusList } from "../corpora/corpus-list.ts";
import { makeCorpusSample } from "./make-sample.ts";
import { parseArgs, runPrecision, USAGE } from "./run-precision.ts";

// resolve() drops the trailing slash, which would show in the refusal message.
const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));

const args = parseArgs(process.argv.slice(2));
if (!args.ok) {
  console.error(args.message === USAGE ? USAGE : `${args.message}\n${USAGE}`);
  process.exitCode = 2;
} else {
  try {
    const corpora = loadCorpusList(
      join(root, "scripts", "corpora", "corpora.json"),
    );
    process.exitCode = await runPrecision({
      args,
      repoRoot: root,
      corporaDir: join(root, ".cache", "corpora"),
      corpusUrls: new Map(corpora.map((corpus) => [corpus.name, corpus.url])),
      makeSample: makeCorpusSample,
      today: () => new Date(),
      print: console.log,
      printError: console.error,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    console.error(`Precision failed: ${message.split(/\r?\n/, 1)[0] ?? ""}`);
    process.exitCode = 2;
  }
}
