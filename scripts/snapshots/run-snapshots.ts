import { compareSnapshots } from "./compare-snapshots.ts";
import type { MakeSnapshotOptions } from "./make-snapshot.ts";
import { readApproved, writeApproved } from "./snapshot-store.ts";
import { SNAPSHOT_CORPORA } from "./snapshot-types.ts";
import type { CorpusSnapshot, SnapshotCorpus } from "./snapshot-types.ts";

export interface RunSnapshotsOptions {
  readonly corpora: readonly SnapshotCorpus[];
  readonly approve: boolean;
  readonly approvedDir: string;
  readonly corporaDir: string;
  readonly makeSnapshot: (
    options: MakeSnapshotOptions,
  ) => Promise<CorpusSnapshot>;
  readonly print: (line: string) => void;
}

export type ParsedArgs =
  | {
      readonly ok: true;
      readonly approve: boolean;
      readonly corpora: readonly SnapshotCorpus[];
    }
  | { readonly ok: false; readonly message: string };

const USAGE = "Usage: pnpm snapshots [--approve] [--corpus <name>]...";

/** Reads the command line. A corpus name is checked before anything uses it. */
export function parseArgs(argv: readonly string[]): ParsedArgs {
  let approve = false;
  const names = new Set<string>();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--approve") {
      approve = true;
    } else if (arg === "--corpus") {
      index += 1;
      const name = argv[index] ?? "";
      if (!SNAPSHOT_CORPORA.some((corpus) => corpus.name === name)) {
        const valid = SNAPSHOT_CORPORA.map((corpus) => corpus.name).join(", ");
        return { ok: false, message: `Unknown corpus. Valid names: ${valid}` };
      }
      names.add(name);
    } else {
      return { ok: false, message: USAGE };
    }
  }
  const corpora =
    names.size === 0
      ? SNAPSHOT_CORPORA
      : SNAPSHOT_CORPORA.filter((corpus) => names.has(corpus.name));
  return { ok: true, approve, corpora };
}

function firstLine(error: unknown): string {
  const message = error instanceof Error ? error.message : "unknown error";
  return message.split(/\r?\n/, 1)[0] ?? "unknown error";
}

type Outcome = "same" | "changed" | "approved" | "error";

async function runOne(
  corpus: SnapshotCorpus,
  options: RunSnapshotsOptions,
): Promise<Outcome> {
  try {
    const current = await options.makeSnapshot({
      corpus,
      corporaDir: options.corporaDir,
      log: options.print,
    });
    const approved = await readApproved(options.approvedDir, corpus.name);
    const difference = compareSnapshots(approved, current);
    if (difference.same) {
      options.print(
        options.approve
          ? `${corpus.name}: same as approved, nothing to write.`
          : `${corpus.name}: same as approved.`,
      );
      return "same";
    }
    if (!options.approve) {
      // Not forEach(options.print): it would pass the index and array too,
      // and console.log prints every argument.
      if (approved === undefined) {
        // The one line already names the corpus.
        options.print(difference.lines[0] ?? `${corpus.name}: changed.`);
      } else {
        const noun = difference.count === 1 ? "difference" : "differences";
        options.print(
          `${corpus.name}: changed (${String(difference.count)} ${noun}):`,
        );
        for (const line of difference.lines) {
          options.print(`  ${line}`);
        }
      }
      return "changed";
    }
    await writeApproved(options.approvedDir, current);
    const noun = difference.count === 1 ? "difference" : "differences";
    options.print(
      `${corpus.name}: approved (${String(difference.count)} ${noun}).`,
    );
    return "approved";
  } catch (error) {
    options.print(`${corpus.name}: ${firstLine(error)}`);
    return "error";
  }
}

function printSummary(
  options: RunSnapshotsOptions,
  changed: readonly string[],
  errors: number,
): void {
  const total = options.corpora.length;
  if (errors > 0) {
    options.print(
      `Corpus snapshots: ${String(errors)} of ${String(total)} could not be made.`,
    );
  }
  if (changed.length > 0) {
    const only =
      total < SNAPSHOT_CORPORA.length
        ? changed.map((name) => ` --corpus ${name}`).join("")
        : "";
    options.print(
      `Corpus snapshots: ${String(changed.length)} of ${String(total)} changed. If the changes are intended, run: pnpm snapshots --approve${only}`,
    );
  }
  if (errors === 0 && changed.length === 0) {
    options.print(`Corpus snapshots: all ${String(total)} same as approved.`);
  }
}

/** Returns the exit code: 0 all same (or approved), 1 changed, 2 an error. */
export async function runSnapshots(
  options: RunSnapshotsOptions,
): Promise<number> {
  const changed: string[] = [];
  let errors = 0;
  for (const corpus of options.corpora) {
    const outcome = await runOne(corpus, options);
    if (outcome === "changed") {
      changed.push(corpus.name);
    } else if (outcome === "error") {
      errors += 1;
    }
  }
  if (!options.approve) {
    printSummary(options, changed, errors);
  } else if (errors > 0) {
    options.print(
      `Corpus snapshots: ${String(errors)} of ${String(options.corpora.length)} could not be made.`,
    );
  }
  if (errors > 0) {
    return 2;
  }
  return changed.length > 0 ? 1 : 0;
}
