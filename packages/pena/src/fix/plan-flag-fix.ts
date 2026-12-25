import type { CheckFlag, TemplateRewrite } from "../checker/check-model.js";
import type { FixEdit } from "./fix-model.js";
import { planPageFixes } from "./plan-page-fixes.js";

/** The edits that fix this flag or rewrite alone, or undefined when Tulis has no safe fix. */
export function planFlagFix(
  subject: CheckFlag | TemplateRewrite,
  text: string,
): readonly FixEdit[] | undefined {
  const isFlag = "observation" in subject;
  const { edits } = planPageFixes(
    {
      outcome: {
        flags: isFlag ? [subject] : [],
        noClearConvention: [],
        tooFewDocs: [],
      },
      rewrites: isFlag ? [] : [subject],
    },
    text,
  );
  return edits.length === 0 ? undefined : edits;
}
