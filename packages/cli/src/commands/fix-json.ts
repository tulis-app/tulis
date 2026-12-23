/**
 * The fields of `tulis fix --format json`. Built field by field, with values
 * raw: JSON escapes them.
 */
import {
  TEMPLATE_REWRITE_CHECK,
  createPageLocator,
  type FixItem,
  type PageFixPlan,
} from "@tulis/pena";
import { shortRef } from "../format.js";
import { plainCheckName } from "../messages.js";
import { jsonLinesChecked, jsonNotChecked, jsonRange } from "./check-output.js";
import type { CheckScopeOption } from "./check-result.js";
import type { PageCheckRun, RunBase } from "./page-check-run.js";

const BOM = String.fromCodePoint(0xfeff);

type PageLocator = ReturnType<typeof createPageLocator>;

/** What was asked for, and whether the page was saved. */
export interface FixJsonState {
  readonly scope: CheckScopeOption;
  readonly write: boolean;
  readonly saved: boolean;
}

function baseFields(base: RunBase) {
  return {
    prodBranch: base.prodBranch,
    prodRef: shortRef(base.prodRef),
    prodCommit: base.prodCommit,
    file: base.file,
  };
}

/** The fields for a page that was not checked. */
export function fixNotCheckedFields(
  run: Extract<PageCheckRun, { kind: "not-checked" }>,
  options: Omit<FixJsonState, "saved">,
) {
  return {
    ...baseFields(run.base),
    checked: false,
    notChecked: jsonNotChecked(run.reason),
    linesChecked: null,
    wholePageReason: null,
    docType: null,
    scope: options.scope,
    write: options.write,
    saved: false,
    fixed: 0,
    left: 0,
    fixes: [],
    insideRewrite: [],
    notFixed: [],
  };
}

/** The check and place of one item; `source` is what its ranges point into. */
function itemFields({ subject }: FixItem, locate: PageLocator) {
  const { checkId, range } =
    "observation" in subject
      ? {
          checkId: subject.observation.dimension,
          range: subject.observation.range,
        }
      : { checkId: TEMPLATE_REWRITE_CHECK, range: subject.range };
  return {
    checkId,
    name: plainCheckName(checkId),
    range: jsonRange(locate(range)),
  };
}

/** The fields for a checked page. Every range is in the page before fixing. */
export function fixPageFields(
  run: Extract<PageCheckRun, { kind: "checked" }>,
  plan: PageFixPlan,
  state: FixJsonState,
) {
  const { text } = run.read;
  const source = text.startsWith(BOM) ? text.slice(BOM.length) : text;
  const locate = createPageLocator(text);
  const lines = jsonLinesChecked(run.linesChecked);
  const { docType } = run.page;
  const withStatus = (status: FixItem["status"]) =>
    plan.items.filter((item) => item.status === status);
  return {
    ...baseFields(run.base),
    checked: true,
    notChecked: null,
    linesChecked: lines.linesChecked,
    wholePageReason: lines.wholePageReason ?? null,
    docType: docType.from === "none" ? null : docType.type,
    scope: state.scope,
    write: state.write,
    saved: state.saved,
    fixed: plan.fixed,
    left: plan.left,
    fixes: withStatus("fixed").map((item) => ({
      ...itemFields(item, locate),
      edits: item.edits.map((edit) => ({
        range: jsonRange(locate(edit.range)),
        oldText: source.slice(edit.range.start, edit.range.end),
        newText: edit.text,
      })),
    })),
    insideRewrite: withStatus("inside-rewrite").map((item) =>
      itemFields(item, locate),
    ),
    notFixed: withStatus("left").map((item) => ({
      ...itemFields(item, locate),
      reason: item.reason ?? null,
    })),
  };
}
