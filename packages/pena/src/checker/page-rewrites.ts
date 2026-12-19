import type { TulisConfig } from "../config/config-types.js";
import { evidenceFor } from "../extract/run-extractors.js";
import type { BuiltIndex } from "../indexer/build-index.js";
import type { PreparedDoc } from "../prepare/prepare-doc.js";
import { rewriteTerm } from "../terms/term-rewrite.js";
import { fillBackTemplate } from "../templates/fill-back.js";
import { countOwnTemplates, findNearMatch } from "../templates/near-match.js";
import { buildPageTemplates } from "../templates/page-templates.js";
import { buildTemplateWordIndex } from "../templates/template-index.js";
import type { TemplateTerms } from "../templates/build-templates.js";
import type {
  PageSentenceTemplate,
  TemplateSlot,
} from "../templates/template-types.js";
import type { CheckFlag, TemplateRewrite } from "./check-model.js";
import { scoreRewrite, type ConfidenceContext } from "./confidence.js";

const TERM_PREFIX = "term.";
const WHITESPACE = /\s+/g;

/**
 * Gives every word-choice flag its suggestion: the winner in the word form
 * the writer used. `source` is the parsed source the flag ranges point into.
 */
export function addTermSuggestions(
  flags: readonly CheckFlag[],
  source: string,
): CheckFlag[] {
  return flags.map((flag) => {
    const { observation } = flag;
    if (!observation.dimension.startsWith(TERM_PREFIX)) return flag;
    const written = source.slice(
      observation.range.start,
      observation.range.end,
    );
    return {
      ...flag,
      suggestion: rewriteTerm(written, observation.value, flag.winner),
    };
  });
}

function rangeKey(start: number, end: number): string {
  return `${String(start)}:${String(end)}`;
}

/** Word-choice flags by the range they flag, for looking up a slot's flag. */
function termFlagsByRange(
  flags: readonly CheckFlag[],
): ReadonlyMap<string, readonly CheckFlag[]> {
  const byRange = new Map<string, CheckFlag[]>();
  for (const flag of flags) {
    if (!flag.observation.dimension.startsWith(TERM_PREFIX)) continue;
    const { start, end } = flag.observation.range;
    const key = rangeKey(start, end);
    const list = byRange.get(key);
    if (list === undefined) byRange.set(key, [flag]);
    else list.push(flag);
  }
  return byRange;
}

function isGroupDimension(dimension: string, groupId: string): boolean {
  const own = TERM_PREFIX + groupId;
  return dimension === own || dimension.startsWith(own + ".");
}

function firstCodePoint(text: string): string {
  const code = text.codePointAt(0);
  return code === undefined ? "" : String.fromCodePoint(code);
}

function withFirstLetter(text: string, change: (letter: string) => string) {
  const first = firstCodePoint(text);
  return change(first) + text.slice(first.length);
}

function isUpper(char: string): boolean {
  return (
    char !== "" && char.toUpperCase() === char && char.toLowerCase() !== char
  );
}

/**
 * The first letter of a variant group's words, fixed for where they now sit.
 * At the start of the new sentence it takes a capital. Where the writer's
 * words started their sentence it loses the capital ("Login to ..." must not
 * become "To begin, Login to ..."), unless the second letter is a capital too
 * (an acronym like "SSH").
 */
function fixFirstLetter(
  value: string,
  atSentenceStart: boolean,
  startedWriterSentence: boolean,
): string {
  if (atSentenceStart) {
    return withFirstLetter(value, (letter) => letter.toUpperCase());
  }
  if (!startedWriterSentence) return value;
  const second = firstCodePoint(value.slice(firstCodePoint(value).length));
  if (isUpper(second)) return value;
  return withFirstLetter(value, (letter) => letter.toLowerCase());
}

/** What goes into each placeholder of the common template. */
function slotValues(
  source: string,
  sentence: PageSentenceTemplate,
  termFlags: ReadonlyMap<string, readonly CheckFlag[]>,
): (slot: TemplateSlot, atSentenceStart: boolean) => string {
  return (slot, atSentenceStart) => {
    const written = source.slice(slot.range.start, slot.range.end);
    if (slot.groupId === undefined) return written;
    const { groupId } = slot;
    const flag = termFlags
      .get(rangeKey(slot.range.start, slot.range.end))
      ?.find((candidate) =>
        isGroupDimension(candidate.observation.dimension, groupId),
      );
    return fixFirstLetter(
      flag?.suggestion ?? written,
      atSentenceStart,
      slot.range.start === sentence.range.start,
    );
  };
}

export interface FindRewritesOptions {
  readonly doc: PreparedDoc;
  readonly terms: TemplateTerms;
  /** Only the saved templates and the product names are read. */
  readonly index: Pick<BuiltIndex, "templates" | "properNounForms">;
  readonly config: TulisConfig;
  /** The page's own prod copy's settled templates; empty for a new page. */
  readonly ownTemplates: readonly string[];
  /** The page's word-choice flags, with suggestions (addTermSuggestions). */
  readonly flags: readonly CheckFlag[];
  /** What each suggestion's confidence is scored with. */
  readonly confidence: ConfidenceContext;
}

function collapse(text: string): string {
  return text.replace(WHITESPACE, " ").trim();
}

/**
 * The page's sentences that nearly follow a common sentence pattern, each
 * with the pattern filled in with the writer's own words. Page order.
 */
export function findPageRewrites(
  options: FindRewritesOptions,
): TemplateRewrite[] {
  const { doc, index } = options;
  const sentences = buildPageTemplates(
    doc,
    options.terms,
    index.properNounForms,
  );
  if (sentences.length === 0 || index.templates.repo.size === 0) return [];

  const source = doc.parsed.source;
  const wordIndex = buildTemplateWordIndex(index.templates.repo);
  const own = countOwnTemplates(options.ownTemplates);
  const termFlags = termFlagsByRange(options.flags);
  const rewrites: TemplateRewrite[] = [];
  for (const sentence of sentences) {
    // A rewrite rebuilds the words outside slots from the template, which
    // would lose links, emphasis and entities the writer used there.
    if (!sentence.plain) continue;
    const result = findNearMatch(
      wordIndex,
      index.templates.repo,
      sentence.text,
      own,
      {
        maxAddedWords: options.config.tuning.templateMaxEditDistance,
        minDocs: options.config.minDocs,
      },
    );
    if (result.kind !== "near") continue;
    const { match } = result;
    const rewrite = fillBackTemplate(
      match.text,
      sentence,
      match.reordered,
      slotValues(source, sentence, termFlags),
    );
    if (rewrite === undefined) continue;
    const text = evidenceFor(source, sentence.range, sentence.range.start);
    if (text === collapse(rewrite)) continue;
    rewrites.push({
      range: sentence.range,
      line: sentence.line,
      text,
      rewrite,
      match,
      confidence: scoreRewrite(match, options.confidence),
    });
  }
  return rewrites;
}
