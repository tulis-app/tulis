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
import type { ErrorCode } from "../error-code.js";
import { FAILED_EXIT_CODE, failWithJson, printJson } from "../json-output.js";
import { notCheckedMessage } from "../messages.js";
import { recordUsage } from "../record-usage.js";
import { styleFor } from "../style.js";
import { checkWarningLines } from "./check-output.js";
import {
  CheckFileError,
  type CheckRun,
  type CheckScopeOption,
} from "./check-result.js";
import { fixNotCheckedFields, fixPageFields } from "./fix-json.js";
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
    if (input.json) {
      printJson(input, run.base.notes, fixNotCheckedFields(run, options));
      return 0;
    }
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
  const warnings = checkWarningLines(warningRun);
  // JSON carries them in `warnings`, also when the run stops further on.
  if (input.json) {
    input.collected.push(...warnings);
  } else {
    writeLines(io, warnings);
  }

  const style = styleFor(io.stdout, io.env);
  const plan = planPageFixes(page, read.text);
  const count = plan.fixed;
  const result = {
    left: plan.left,
    argument: options.file,
    scopeIsFile: options.scope === "file",
  };
  const title = fixPageLine(read.path, style);
  const printResult = (saved: boolean): void => {
    const state = { ...options, saved };
    printJson(input, warnings, fixPageFields(run, plan, state));
  };

  if (count === 0) {
    if (input.json) {
      printResult(false);
    } else {
      printLines(io, [title, fixNothingLine(result, style)]);
    }
    return 0;
  }

  const fixed = applyFixEdits(read.text, plan.edits);
  if (!options.write) {
    if (input.json) {
      printResult(false);
    } else {
      printLines(io, [
        title,
        fixNotSavedMessage(count),
        "",
        ...fixDiffLines(fixDiffHunks(read.text, fixed), style),
        "",
        ...fixNextLines(result, style),
      ]);
    }
    await recordUsage(input, run.repo, { kind: "fix-preview" });
    return 0;
  }

  const fail = (code: ErrorCode, message: string): number => {
    if (input.json) {
      return failWithJson(input, { code, message }, input.collected);
    }
    writeLines(io, [message]);
    return FAILED_EXIT_CODE;
  };
  const saved = await writePageFile({
    repoRoot: run.repo.root,
    path: read.path,
    expectedText: read.text,
    text: fixed,
  });
  switch (saved.kind) {
    case "written":
      if (input.json) {
        printResult(true);
      } else {
        printLines(io, [title, fixDoneLine(count, result, style)]);
      }
      await recordUsage(input, run.repo, {
        kind: "fix-saved",
        fixedByCheck: plan.fixedByCheck,
      });
      return 0;
    case "changed":
      return fail("page-changed", fixChangedMessage(read.path));
    case "not-utf8":
      return fail("page-not-utf8", fixNotUtf8Message(read.path));
    case "missing":
    case "not-a-file":
    case "link":
    case "outside-repo":
    case "bad-name":
      throw new CheckFileError(saved.kind, options.file);
  }
}
