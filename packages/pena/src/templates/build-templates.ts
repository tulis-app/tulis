import { ID_PATTERN } from "../config/check-variants.js";
import type { VariantGroup } from "../config/variants-types.js";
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
  type StoredTemplate,
} from "./template-types.js";

/** Everything buildTemplates needs from the variant groups, built once per analyser. */
export interface TemplateTerms {
  /** One matcher over every group's variants. */
  readonly matcher: TermMatcher;
  /** The placeholder of each matcher group number. */
  readonly placeholders: readonly string[];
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
  const entries: TermEntry[] = [];
  for (const group of groups) {
    const number = placeholders.length;
    placeholders.push(groupPlaceholder(group.id));
    if (group.kind === "synonym") {
      for (const text of group.variants) {
        entries.push({ text, group: number });
      }
    } else {
      entries.push({ text: group.noun, group: number });
      entries.push({ text: group.verb, group: number });
    }
  }
  return { matcher: createTermMatcher(entries), placeholders };
}

/** A group match as a run of whole tokens, first to last (inclusive). */
interface Run {
  readonly first: number;
  readonly last: number;
  readonly placeholder: string;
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
    const first = startIndex.get(match.range.start);
    const last = endIndex.get(match.range.end);
    if (
      placeholder !== undefined &&
      first !== undefined &&
      last !== undefined &&
      last >= first
    ) {
      runs.push({ first, last, placeholder });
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

/** The template of one sentence, or undefined when it is left out. */
function sentenceTemplate(
  sentence: PreparedSentence,
  source: string,
  terms: TemplateTerms,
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
    const piece = inRun ? run.placeholder : token.text;
    if (!inRun && token.kind === "word" && UPPER_CASE.test(token.text)) {
      names.push(length, length + piece.length);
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
  return [parts.join(""), sentence.start.line, names];
}

/** The doc's paragraph sentences as templates, in document order. */
export function buildTemplates(
  doc: PreparedDoc,
  terms: TemplateTerms,
): StoredTemplate[] {
  const templates: StoredTemplate[] = [];
  for (const block of doc.blocks) {
    if (block.kind !== "paragraph") {
      continue;
    }
    for (const sentence of block.sentences) {
      const template = sentenceTemplate(sentence, doc.parsed.source, terms);
      if (template !== undefined) {
        templates.push(template);
        if (templates.length >= MAX_TEMPLATES_PER_DOC) {
          return templates;
        }
      }
    }
  }
  return templates;
}
