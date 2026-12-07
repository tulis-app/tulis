import { isPlaceholderKey } from "./template-words.js";
import type { KeptWords } from "./template-types.js";

export { isPlaceholderKey };

/**
 * Word-level edit distance (insert, delete or replace one word key, each
 * costing 1), or limit + 1 when the distance is over limit.
 *
 * Only a diagonal band of width 2 x limit + 1 is filled, with two rows of
 * memory, and the work stops as soon as a whole row is over the limit.
 */
export function wordEditDistance(
  a: readonly string[],
  b: readonly string[],
  limit: number,
): number {
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new RangeError("limit must be a non-negative safe integer");
  }
  const over = limit + 1;
  // Rows follow the shorter list, so the work is min(n, m) x band.
  const [rows, columns] = a.length <= b.length ? [a, b] : [b, a];
  const n = rows.length;
  const m = columns.length;
  if (m - n > limit) return over;

  let previous: number[] = [];
  let current: number[] = [];
  for (let j = 0; j <= m; j += 1) {
    previous.push(j <= limit ? j : over);
    current.push(over);
  }

  for (let i = 1; i <= n; i += 1) {
    const low = Math.max(1, i - limit);
    const high = Math.min(m, i + limit);
    current[low - 1] = low === 1 ? Math.min(i, over) : over;
    let rowBest = low === 1 ? (current[0] ?? over) : over;
    for (let j = low; j <= high; j += 1) {
      const cost = rows[i - 1] === columns[j - 1] ? 0 : 1;
      const value = Math.min(
        (previous[j - 1] ?? over) + cost,
        (previous[j] ?? over) + 1,
        (current[j - 1] ?? over) + 1,
        over,
      );
      current[j] = value;
      if (value < rowBest) rowBest = value;
    }
    if (high < m) current[high + 1] = over;
    if (rowBest > limit) return over;
    [previous, current] = [current, previous];
  }
  return Math.min(previous[m] ?? over, over);
}

/**
 * How the template keeps every word of the sentence, or undefined when it
 * doesn't: the sentence is empty, the template lacks a sentence word (counted
 * with repeats), an extra template word is a placeholder, or the order differs
 * while a placeholder appears 2 or more times in the sentence.
 */
export function compareKeptWords(
  sentence: readonly string[],
  template: readonly string[],
): KeptWords | undefined {
  if (sentence.length === 0 || template.length < sentence.length) {
    return undefined;
  }
  const sentenceCounts = new Map<string, number>();
  for (const word of sentence) {
    sentenceCounts.set(word, (sentenceCounts.get(word) ?? 0) + 1);
  }
  // Spend each sentence word on a template word; what is left over is extra.
  const unspent = new Map(sentenceCounts);
  let kept = 0;
  for (const word of template) {
    const left = unspent.get(word) ?? 0;
    if (left > 0) {
      unspent.set(word, left - 1);
      kept += 1;
    } else if (isPlaceholderKey(word)) {
      return undefined;
    }
  }
  if (kept !== sentence.length) return undefined;

  let next = 0;
  for (const word of template) {
    if (next < sentence.length && sentence[next] === word) next += 1;
  }
  const reordered = next !== sentence.length;
  if (reordered) {
    for (const [word, count] of sentenceCounts) {
      if (count >= 2 && isPlaceholderKey(word)) return undefined;
    }
  }
  return { addedWords: template.length - sentence.length, reordered };
}
