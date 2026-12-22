import {
  applyFixEdits,
  fixDiffHunks,
  planPageFixes,
  writePageFile,
} from "@tulis/pena";
import {
  fixCanFixMessage,
  fixChangedMessage,
  fixDiffLines,
  fixDoneMessage,
  fixHowToSaveLines,
  fixLeftMessage,
  fixNotUtf8Message,
  fixNothingMessage,
  fixTookMessage,
} from "../fix-messages.js";
import { notCheckedMessages } from "../messages.js";
import { recordUsage } from "../record-usage.js";
import { checkWarningLines } from "./check-output.js";
import {
  CheckFileError,
  type CheckRun,
  type CheckScopeOption,
} from "./check-result.js";
import { writeLines, type CommandInput } from "./command-input.js";
import { runPageCheck } from "./page-check-run.js";

export interface FixCommandOptions {
  /** The page as the writer typed it. */
  readonly file: string;
  readonly scope: CheckScopeOption;
  /** Save the fixes instead of only showing them. */
  readonly write: boolean;
}

/** `tulis fix <file>`: shows, or with --write saves, the fixes Tulis can make on one page. */
export async function runFixCommand(
  input: CommandInput,
  options: FixCommandOptions,
): Promise<number> {
  const { io } = input;
  const run = await runPageCheck(input, {
    file: options.file,
    scope: options.scope,
  });
  if (run.kind === "not-checked") {
    io.stdout.write(
      `${notCheckedMessages(run.base.file, run.reason).join("\n")}\n`,
    );
    writeLines(io, run.base.notes);
    return 0;
  }

  const { base, read, page } = run;
  const warningRun: CheckRun = {
    ...base,
    warnings: [...run.warnings, ...run.ignoreWarnings],
    result: {
      kind: "checked",
      linesChecked: run.linesChecked,
      docType: undefined,
      flags: [],
      noClearConvention: [],
    },
  };
  writeLines(io, checkWarningLines(warningRun));

  const scopeIsFile = options.scope === "file";
  const plan = planPageFixes(page, read.text);
  const count = plan.fixed;
  const tail = (): string[] => {
    const left = fixLeftMessage(plan.left, options.file, scopeIsFile);
    return [
      ...(left === undefined ? [] : [left]),
      fixTookMessage(run.index.prod, performance.now() - input.startedAt),
    ];
  };
  const print = (lines: readonly string[]): void => {
    io.stdout.write(`${lines.join("\n")}\n`);
  };

  if (count === 0) {
    print([fixNothingMessage(read.path), ...tail()]);
    return 0;
  }

  const fixed = applyFixEdits(read.text, plan.edits);
  if (!options.write) {
    print([
      fixCanFixMessage(count, read.path),
      "",
      ...fixDiffLines(read.path, fixDiffHunks(read.text, fixed)),
      "",
      ...fixHowToSaveLines(options.file, scopeIsFile),
      ...tail(),
    ]);
    await recordUsage(input, run.repo, { kind: "fix-preview" });
    return 0;
  }

  const saved = await writePageFile({
    repoRoot: run.repo.root,
    path: read.path,
    expectedText: read.text,
    text: fixed,
  });
  switch (saved.kind) {
    case "written":
      print([fixDoneMessage(count, read.path), ...tail()]);
      await recordUsage(input, run.repo, {
        kind: "fix-saved",
        fixedByCheck: plan.fixedByCheck,
      });
      return 0;
    case "changed":
      writeLines(io, [fixChangedMessage(read.path)]);
      return 2;
    case "not-utf8":
      writeLines(io, [fixNotUtf8Message(read.path)]);
      return 2;
    case "missing":
    case "not-a-file":
    case "link":
    case "outside-repo":
    case "bad-name":
      throw new CheckFileError(saved.kind, options.file);
  }
}
