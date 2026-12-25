/**
 * The words a flag or a sentence rewrite is shown with, so that every place
 * that shows one says the same thing.
 */
import { toSafeText } from "../git/safe-text.js";
import {
  plainDimensionName,
  plainValueLabel,
} from "../report/display-names.js";
import { formatCount, formatPlural } from "../report/format-count.js";
import { TEMPLATE_REWRITE_CHECK } from "./check-model.js";
import type {
  CheckFlag,
  CheckVerdict,
  TemplateRewrite,
} from "./check-model.js";

const SENTENCE_OPTIONS = { maxLength: 300 };

/** The writer-facing name of the sentence rewrite check. */
const REWRITE_CHECK_NAME = "Common sentence pattern";

/** The check's plain name, raw: "Wording: Sign in" for a term, else its label. */
export function plainCheckName(dimension: string): string {
  if (dimension === TEMPLATE_REWRITE_CHECK) {
    return REWRITE_CHECK_NAME;
  }
  return plainDimensionName(dimension);
}

/** A value as the writer reads it: a style name as is, the docs' own words in quotes. */
export function safeValueText(dimension: string, value: string): string {
  const label = plainValueLabel(dimension, value);
  const text = toSafeText(label.text);
  return label.quoted ? `"${text}"` : text;
}

/** A sentence of the writer's, or the one suggested for it. */
export function checkSentenceText(text: string): string {
  return toSafeText(text, SENTENCE_OPTIONS);
}

export const TEAM_CHOICE_NOTE = "chosen by your team";

/** Said after the counts when the page has a doc type but they came from all docs. */
export const ALL_DOC_TYPES_NOTE = "(all doc types)";

export function usesAllDocTypes(
  verdict: CheckVerdict,
  pageDocType: string | undefined,
): boolean {
  const { scope } = verdict;
  return (
    pageDocType !== undefined &&
    scope.kind === "repo" &&
    scope.reason !== "no-doc-type"
  );
}

/** '130 of 143 "ci" docs', or "55 of 56 docs" for the whole repo. */
export function checkUsedInMessage(
  verdict: CheckVerdict,
  winner: string,
): string {
  const { decision, scope } = verdict;
  const winnerDocs =
    decision.values.find((entry) => entry.value === winner)?.docs ?? 0;
  const type =
    scope.kind === "doc-type" ? ` "${toSafeText(scope.docType)}"` : "";
  const docWord = decision.docs === 1 ? "doc" : "docs";
  return `${formatCount(winnerDocs)} of ${formatCount(decision.docs)}${type} ${docWord}`;
}

/** How many docs write a suggested sentence. */
export function checkDocsMessage(docs: number): string {
  return formatPlural(docs, "doc");
}

/** What a flag or a rewrite says, as safe text and without any layout. */
export interface FlagText {
  /** The check's plain name. */
  readonly name: string;
  readonly youWrote: string;
  readonly target: {
    readonly kind: "house-style" | "suggestion";
    readonly text: string;
  };
  /** The team chose the house style; then `usedIn` is undefined. */
  readonly teamChoice: boolean;
  readonly usedIn:
    { readonly docs: string; readonly allDocTypes: boolean } | undefined;
}

export function describeFlag(
  subject: CheckFlag | TemplateRewrite,
  docType: string | undefined,
): FlagText {
  if (!("observation" in subject)) {
    return {
      name: toSafeText(plainCheckName(TEMPLATE_REWRITE_CHECK)),
      youWrote: checkSentenceText(subject.text),
      target: {
        kind: "suggestion",
        text: checkSentenceText(subject.rewrite),
      },
      teamChoice: false,
      // Sentence patterns are always counted across the whole repo.
      usedIn: {
        docs: checkDocsMessage(subject.match.docs),
        allDocTypes: false,
      },
    };
  }
  const { observation, winner, verdict } = subject;
  const { dimension } = observation;
  const teamChoice = verdict.teamChoice !== undefined;
  return {
    name: toSafeText(plainCheckName(dimension)),
    youWrote: safeValueText(dimension, observation.value),
    target: { kind: "house-style", text: safeValueText(dimension, winner) },
    teamChoice,
    usedIn: teamChoice
      ? undefined
      : {
          docs: checkUsedInMessage(verdict, winner),
          allDocTypes: usesAllDocTypes(verdict, docType),
        },
  };
}
