import {
  applyFixEdits,
  fixDiffHunks,
  planPageFixes,
  writePageFile,
} from "@tulis/pena";
import {
  fixChangedMessage,
  fixDiffLines,
  fixDoneLine,
  fixNextLines,
  fixNothingLine,
  fixNotSavedMessage,
  fixNotUtf8Message,
  fixPageLine,
} from "../fix-messages.js";
import { notCheckedMessage } from "../messages.js";
import { recordUsage } from "../record-usage.js";
import { styleFor } from "../style.js";
import { checkWarningLines } from "./check-output.js";
import {
  CheckFileError,
  type CheckRun,
  type CheckScopeOption,
} from "./check-result.js";
import { printLines, writeLines, type CommandInput } from "./command-input.js";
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
    printLines(io, [
      fixPageLine(run.base.file, styleFor(io.stdout, io.env)),
      notCheckedMessage(run.reason),
    ]);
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

  const style = styleFor(io.stdout, io.env);
  const plan = planPageFixes(page, read.text);
  const count = plan.fixed;
  const result = {
    left: plan.left,
    argument: options.file,
    scopeIsFile: options.scope === "file",
  };
  const title = fixPageLine(read.path, style);

  if (count === 0) {
    printLines(io, [title, fixNothingLine(result, style)]);
    return 0;
  }

  const fixed = applyFixEdits(read.text, plan.edits);
  if (!options.write) {
    printLines(io, [
      title,
      fixNotSavedMessage(count),
      "",
      ...fixDiffLines(fixDiffHunks(read.text, fixed), style),
      "",
      ...fixNextLines(result, style),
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
      printLines(io, [title, fixDoneLine(count, result, style)]);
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
