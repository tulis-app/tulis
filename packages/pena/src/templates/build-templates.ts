import { ID_PATTERN } from "../config/check-variants.js";
import type { VariantGroup } from "../config/variants-types.js";
import { dropIgnoredObservations } from "../extract/check-ignores.js";
import type { Observation } from "../extract/observation.js";
import type { IgnoredRange, SourceRange } from "../markdown/ignored-ranges.js";
import type { Token } from "../language/tokens.js";
import type { PreparedDoc, PreparedSentence } from "../prepare/prepare-doc.js";
import {
  createTermMatcher,
  type TermEntry,
  type TermMatcher,
} from "../terms/term-matcher.js";
import {
  MAX_TEMPLATE_LENGTH,
  MAX_TEMPLATES_PER_DOC,
  MIN_TEMPLATE_WORDS,
  TEMPLATE_REWRITE_CHECK,
  type StoredTemplate,
  type TemplateSlot,
} from "./template-types.js";

/** Everything buildTemplates needs from the variant groups, built once per analyser. */
export interface TemplateTerms {
  /** One matcher over every group's variants. */
  readonly matcher: TermMatcher;
  /** The placeholder of each matcher group number. */
  readonly placeholders: readonly string[];
  /** The variant group id of each matcher group number. */
  readonly groupIds: readonly string[];
}

const UPPER_CASE = /\p{Lu}/u;

/** "sign-in" gives "{SIGN_IN}". */
export function groupPlaceholder(groupId: string): string {
  if (!ID_PATTERN.test(groupId)) {
    throw new Error("Not a valid variant group id");
  }
  return "{" + groupId.toUpperCase().replaceAll("-", "_") + "}";
}

/** Built once from the resolved variant groups (synonym and verb-noun). */
export function createTemplateTerms(
  groups: readonly VariantGroup[],
): TemplateTerms {
  const placeholders: string[] = [];
  const groupIds: string[] = [];
  const entries: TermEntry[] = [];
  for (const group of groups) {
    const number = placeholders.length;
    placeholders.push(groupPlaceholder(group.id));
    groupIds.push(group.id);
    if (group.kind === "synonym") {
      for (const text of group.variants) {
        entries.push({ text, group: number });
      }
    } else {
      entries.push({ text: group.noun, group: number });
      entries.push({ text: group.verb, group: number });
    }
  }
  return { matcher: createTermMatcher(entries), placeholders, groupIds };
}

/** A group match as a run of whole tokens, first to last (inclusive). */
interface Run {
  readonly first: number;
  readonly last: number;
  readonly placeholder: string;
  readonly groupId: string;
}

/** Matches that line up with token edges, leftmost first, longest on a tie, none overlapping. */
function matchRuns(
  sentence: PreparedSentence,
  source: string,
  terms: TemplateTerms,
): Run[] {
  const matches = terms.matcher.find(sentence, source);
  if (matches.length === 0) {
    return [];
  }
  const startIndex = new Map<number, number>();
  const endIndex = new Map<number, number>();
  sentence.tokens.forEach((token, index) => {
    if (!startIndex.has(token.source.start)) {
      startIndex.set(token.source.start, index);
    }
    endIndex.set(token.source.end, index);
  });
  const runs: Run[] = [];
  for (const match of matches) {
    const placeholder = terms.placeholders[match.group];
    const groupId = terms.groupIds[match.group];
    const first = startIndex.get(match.range.start);
    const last = endIndex.get(match.range.end);
    if (
      placeholder !== undefined &&
      groupId !== undefined &&
      first !== undefined &&
      last !== undefined &&
      last >= first
    ) {
      runs.push({ first, last, placeholder, groupId });
    }
  }
  runs.sort((a, b) => a.first - b.first || b.last - a.last);
  const kept: Run[] = [];
  let lastKept = -1;
  for (const run of runs) {
    if (run.first > lastKept) {
      kept.push(run);
      lastKept = run.last;
    }
  }
  return kept;
}

/** A placeholder in a template's unsettled text: its offset there, and the writer's words. */
export interface PlaceholderAt {
  readonly at: number;
  readonly slot: TemplateSlot;
}

/**
 * What the walk records for one sentence when slots are wanted: every
 * placeholder, and the source range of every name word (one per pair in
 * `names`, same order).
 */
export interface SlotSink {
  readonly placeholders: PlaceholderAt[];
  readonly nameRanges: SourceRange[];
  /** See PageSentenceTemplate.plain, before product names are known. */
  plain: boolean;
}

const BLANK = /^\s*$/u;

/** True when source[from, to) is only whitespace (or empty). */
function isBlankBetween(source: string, from: number, to: number): boolean {
  return from >= to || BLANK.test(source.slice(from, to));
}

/** The template of one sentence, or undefined when it is left out. */
function sentenceTemplate(
  sentence: PreparedSentence,
  source: string,
  terms: TemplateTerms,
  sink: SlotSink | undefined,
): StoredTemplate | undefined {
  const tokens = sentence.tokens;
  let words = 0;
  for (const token of tokens) {
    if (token.kind === "word") {
      words += 1;
    }
  }
  if (words < MIN_TEMPLATE_WORDS) {
    return undefined;
  }
  const runs = matchRuns(sentence, source, terms);
  const parts: string[] = [];
  const names: number[] = [];
  let length = 0;
  let runIndex = 0;
  let previous: Token | undefined;
  let index = 0;
  // Where the source read so far ends; only tracked when slots are wanted.
  let cursor = sentence.source.start;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token === undefined) {
      break;
    }
    const run = runs[runIndex];
    const inRun = run !== undefined && run.first === index;
    const lastToken = inRun ? tokens[run.last] : token;
    if (lastToken === undefined) {
      break;
    }
    if (previous !== undefined && token.maskedStart > previous.maskedEnd) {
      parts.push(" ");
      length += 1;
    }
    if (sink?.plain === true) {
      sink.plain = isPlainStep(source, cursor, token, inRun);
      cursor = lastToken.source.end;
    }
    const piece = inRun ? run.placeholder : token.text;
    if (!inRun && token.kind === "word" && UPPER_CASE.test(token.text)) {
      names.push(length, length + piece.length);
      sink?.nameRanges.push(token.source);
    }
    if (sink !== undefined) {
      recordPlaceholder(sink, length, piece, token, lastToken, run, inRun);
    }
    parts.push(piece);
    length += piece.length;
    if (inRun) {
      runIndex += 1;
      index = run.last + 1;
    } else {
      index += 1;
    }
    previous = lastToken;
  }
  if (length === 0 || length > MAX_TEMPLATE_LENGTH) {
    return undefined;
  }
  if (sink?.plain === true) {
    sink.plain = isBlankBetween(source, cursor, sentence.source.end);
  }
  return [
    parts.join(""),
    sentence.start.line,
    names,
    sentence.source.start,
    sentence.source.end,
  ];
}

/**
 * One step of the plainness check: the source before this token or run is
 * whitespace only, and a token outside any slot reads as its own text. Words
 * of a group run and masked tokens are slots, so their source may differ.
 */
function isPlainStep(
  source: string,
  cursor: number,
  token: Token,
  inRun: boolean,
): boolean {
  if (!isBlankBetween(source, cursor, token.source.start)) return false;
  if (inRun || token.kind === "placeholder") return true;
  return source.slice(token.source.start, token.source.end) === token.text;
}

/** Notes a group run or a masked token as a placeholder at `at`; other tokens are not. */
function recordPlaceholder(
  sink: SlotSink,
  at: number,
  piece: string,
  first: Token,
  last: Token,
  run: Run | undefined,
  inRun: boolean,
): void {
  if (inRun && run !== undefined) {
    const range = { start: first.source.start, end: last.source.end };
    sink.placeholders.push({
      at,
      slot: { placeholder: piece, range, groupId: run.groupId },
    });
  } else if (first.kind === "placeholder") {
    sink.placeholders.push({
      at,
      slot: { placeholder: piece, range: first.source },
    });
  }
}

/**
 * The sentence start offsets that may become templates, or undefined when no
 * ignore comment names the rewrite check (then every sentence may). Uses the
 * same overlap rule as the observations an ignore comment drops.
 */
function allowedStarts(doc: PreparedDoc): ReadonlySet<number> | undefined {
  const ignores: IgnoredRange[] = doc.checkIgnores.filter((range) =>
    range.checks.includes(TEMPLATE_REWRITE_CHECK),
  );
  if (ignores.length === 0) {
    return undefined;
  }
  const probes: Observation[] = [];
  for (const block of doc.blocks) {
    if (block.kind !== "paragraph") continue;
    for (const sentence of block.sentences) {
      probes.push({
        dimension: TEMPLATE_REWRITE_CHECK,
        value: "",
        range: sentence.source,
        line: sentence.start.line,
        text: "",
      });
    }
  }
  const kept = dropIgnoredObservations(probes, ignores);
  return new Set(kept.map((probe) => probe.range.start));
}

/**
 * The one walk over the doc's paragraph sentences: calls `visit` for each
 * sentence that becomes a template, in document order, up to the per-doc
 * limit. A sink is made per sentence only when `wantSlots` is true.
 */
function forEachTemplate(
  doc: PreparedDoc,
  terms: TemplateTerms,
  wantSlots: boolean,
  visit: (template: StoredTemplate, sink: SlotSink | undefined) => void,
): void {
  const allowed = allowedStarts(doc);
  let count = 0;
  for (const block of doc.blocks) {
    if (block.kind !== "paragraph") {
      continue;
    }
    for (const sentence of block.sentences) {
      if (allowed !== undefined && !allowed.has(sentence.source.start)) {
        continue;
      }
      const sink: SlotSink | undefined = wantSlots
        ? { placeholders: [], nameRanges: [], plain: true }
        : undefined;
      const template = sentenceTemplate(
        sentence,
        doc.parsed.source,
        terms,
        sink,
      );
      if (template !== undefined) {
        visit(template, sink);
        count += 1;
        if (count >= MAX_TEMPLATES_PER_DOC) {
          return;
        }
      }
    }
  }
}

/** The doc's paragraph sentences as templates, in document order. */
export function buildTemplates(
  doc: PreparedDoc,
  terms: TemplateTerms,
): StoredTemplate[] {
  const templates: StoredTemplate[] = [];
  forEachTemplate(doc, terms, false, (template) => {
    templates.push(template);
  });
  return templates;
}

/**
 * Like buildTemplates, but each template comes with the slots of its
 * placeholders. Used for the page being checked, never stored.
 */
export function buildTemplatesWithSlots(
  doc: PreparedDoc,
  terms: TemplateTerms,
): { readonly template: StoredTemplate; readonly sink: SlotSink }[] {
  const result: { template: StoredTemplate; sink: SlotSink }[] = [];
  forEachTemplate(doc, terms, true, (template, sink) => {
    if (sink !== undefined) result.push({ template, sink });
  });
  return result;
}
