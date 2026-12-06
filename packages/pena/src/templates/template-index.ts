import { templateWords } from "./template-words.js";
import {
  MAX_TEMPLATE_CANDIDATES,
  type IndexedTemplate,
  type TemplateCandidate,
  type TemplateCount,
  type TemplatePosting,
  type TemplateWordIndex,
} from "./template-types.js";

/** The word index over one scope's templates (a TemplateCounts map). */
export function buildTemplateWordIndex(
  templates: ReadonlyMap<string, TemplateCount>,
): TemplateWordIndex {
  const indexed: IndexedTemplate[] = [];
  const postings = new Map<string, TemplatePosting[]>();
  for (const [hash, entry] of templates) {
    const position = indexed.length;
    const words = templateWords(entry.text);
    indexed.push({ hash, text: entry.text, words });
    const counts = new Map<string, number>();
    for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
    for (const [word, count] of counts) {
      const list = postings.get(word);
      if (list === undefined)
        postings.set(word, [{ template: position, count }]);
      else list.push({ template: position, count });
    }
  }
  return { templates: indexed, postings };
}

interface Match {
  readonly position: number;
  readonly shared: number;
  readonly lengthGap: number;
  readonly hash: string;
}

function compareMatches(a: Match, b: Match): number {
  if (a.shared !== b.shared) return b.shared - a.shared;
  if (a.lengthGap !== b.lengthGap) return a.lengthGap - b.lengthGap;
  if (a.hash < b.hash) return -1;
  return a.hash > b.hash ? 1 : 0;
}

/**
 * Templates that could be within maxEdits word edits of a sentence whose word
 * keys are `words`. Never misses one: drops a template only when the lengths
 * differ by more than maxEdits or they share fewer than
 * max(length, length) - maxEdits words.
 */
export function findTemplateCandidates(
  index: TemplateWordIndex,
  words: readonly string[],
  maxEdits: number,
): TemplateCandidate[] {
  if (!Number.isSafeInteger(maxEdits) || maxEdits < 0) {
    throw new RangeError("maxEdits must be a non-negative safe integer");
  }
  if (words.length === 0) return [];

  const sentenceCounts = new Map<string, number>();
  for (const word of words) {
    sentenceCounts.set(word, (sentenceCounts.get(word) ?? 0) + 1);
  }

  // Shared words per template position, filled by walking postings only.
  const shared = new Int32Array(index.templates.length);
  const touched: number[] = [];
  for (const [word, sentenceCount] of sentenceCounts) {
    const list = index.postings.get(word);
    if (list === undefined) continue;
    for (const posting of list) {
      if (shared[posting.template] === 0) touched.push(posting.template);
      shared[posting.template] =
        (shared[posting.template] ?? 0) +
        Math.min(sentenceCount, posting.count);
    }
  }

  const n = words.length;
  const matches: Match[] = [];
  for (const position of touched) {
    const template = index.templates[position];
    const count = shared[position];
    if (template === undefined || count === undefined) continue;
    const m = template.words.length;
    const lengthGap = Math.abs(n - m);
    if (lengthGap > maxEdits || count < Math.max(n, m) - maxEdits) continue;
    matches.push({ position, shared: count, lengthGap, hash: template.hash });
  }
  matches.sort(compareMatches);

  const candidates: TemplateCandidate[] = [];
  for (const match of matches.slice(0, MAX_TEMPLATE_CANDIDATES)) {
    const template = index.templates[match.position];
    if (template === undefined) continue;
    candidates.push({
      hash: template.hash,
      text: template.text,
      words: template.words,
      sharedWords: match.shared,
    });
  }
  return candidates;
}
