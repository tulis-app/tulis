import { templateHash } from "./count-templates.js";
import { findTemplateCandidates } from "./template-index.js";
import {
  MAX_RANKED_WORD_EDITS,
  type NearMatch,
  type NearMatchOptions,
  type NearMatchResult,
  type TemplateCount,
  type TemplateWordIndex,
} from "./template-types.js";
import { templateWords } from "./template-words.js";
import { compareKeptWords, wordEditDistance } from "./word-compare.js";

const MAX_ADDED_WORDS_LIMIT = 5;

/** Uses of each template (by templateHash) in the page's own prod copy, from its settled template texts. */
export function countOwnTemplates(
  settledTexts: readonly string[],
): ReadonlyMap<string, number> {
  const own = new Map<string, number>();
  for (const text of settledTexts) {
    const hash = templateHash(text);
    own.set(hash, (own.get(hash) ?? 0) + 1);
  }
  return own;
}

interface Adjusted {
  readonly uses: number;
  readonly docs: number;
}

/** A template's totals with the page's own prod copy left out. */
function leaveOutOwn(
  hash: string,
  entry: TemplateCount,
  own: ReadonlyMap<string, number>,
): Adjusted {
  const ownUses = own.get(hash);
  if (ownUses === undefined) return { uses: entry.uses, docs: entry.docs };
  return {
    uses: Math.max(0, entry.uses - ownUses),
    docs: Math.max(0, entry.docs - 1),
  };
}

/** True when `a` is a better near match than `b` (rule 8). */
function isBetter(a: NearMatch, b: NearMatch): boolean {
  if (a.addedWords !== b.addedWords) return a.addedWords < b.addedWords;
  if (a.wordEdits !== b.wordEdits) return a.wordEdits < b.wordEdits;
  if (a.docs !== b.docs) return a.docs > b.docs;
  return a.hash < b.hash;
}

/** The near-match decision for one settled page sentence. */
export function findNearMatch(
  index: TemplateWordIndex,
  counts: ReadonlyMap<string, TemplateCount>,
  sentence: string,
  own: ReadonlyMap<string, number>,
  options: NearMatchOptions,
): NearMatchResult {
  const { maxAddedWords, minDocs } = options;
  if (
    !Number.isSafeInteger(maxAddedWords) ||
    maxAddedWords < 0 ||
    maxAddedWords > MAX_ADDED_WORDS_LIMIT
  ) {
    throw new RangeError("maxAddedWords must be an integer from 0 to 5");
  }
  if (!Number.isSafeInteger(minDocs) || minDocs < 1) {
    throw new RangeError("minDocs must be an integer of at least 1");
  }

  const words = templateWords(sentence);
  if (words.length === 0) return { kind: "none" };

  const sentenceHash = templateHash(sentence);
  const sentenceEntry = counts.get(sentenceHash);
  if (sentenceEntry !== undefined) {
    const adjusted = leaveOutOwn(sentenceHash, sentenceEntry, own);
    if (adjusted.docs >= minDocs) {
      return {
        kind: "exact",
        hash: sentenceHash,
        uses: adjusted.uses,
        docs: adjusted.docs,
      };
    }
  }

  // Enough: a template that keeps all n sentence words and adds g <=
  // maxAddedWords words has length gap g and shares n = m - g words, which
  // meets the index's rule (shares at least max(n, m) - maxAddedWords), so
  // the index never drops it.
  const candidates = findTemplateCandidates(index, words, maxAddedWords);

  let best: NearMatch | undefined;
  for (const candidate of candidates) {
    // The sentence itself would be rule 5 (same words, same order) anyway; this
    // skips it before any counting.
    if (candidate.hash === sentenceHash) continue;
    const entry = counts.get(candidate.hash);
    if (entry === undefined) continue;
    const adjusted = leaveOutOwn(candidate.hash, entry, own);
    if (adjusted.docs < minDocs) continue;
    const kept = compareKeptWords(words, candidate.words);
    if (kept === undefined) continue;
    if (kept.addedWords > maxAddedWords) continue;
    if (kept.addedWords === 0 && !kept.reordered) continue;
    const match: NearMatch = {
      hash: candidate.hash,
      text: candidate.text,
      uses: adjusted.uses,
      docs: adjusted.docs,
      addedWords: kept.addedWords,
      reordered: kept.reordered,
      wordEdits: wordEditDistance(
        words,
        candidate.words,
        MAX_RANKED_WORD_EDITS,
      ),
    };
    if (best === undefined || isBetter(match, best)) best = match;
  }
  return best === undefined ? { kind: "none" } : { kind: "near", match: best };
}
