// Finds which suggested word pairs a page uses, so they can be asked about
// while the writer has the page open.
import {
  syntaxForPath,
  type MarkdownSyntax,
} from "../markdown/parse-markdown.js";
import { PREPARE_TIME_LIMIT_MS } from "../prepare/doc-preparer.js";
import { prepareDoc } from "../prepare/prepare-doc.js";
import { runWithTimeLimit } from "../prepare/time-limit.js";
import { createTermMatcher } from "../terms/term-matcher.js";
import type { PendingGroup } from "./pending-types.js";

function placesIn(
  text: string,
  syntax: MarkdownSyntax,
  pairs: readonly PendingGroup[],
): number[] {
  const doc = prepareDoc(text, syntax);
  if (doc.kind === "skipped") return [];
  // One matcher group for each word, not for each pair, so a word that many
  // pairs share costs no more than any other.
  const words = [...new Set(pairs.flatMap((pair) => pair.words))];
  const matcher = createTermMatcher(
    words.map((word, group) => ({ text: word, group })),
  );
  const used = new Set<string>();
  for (const block of doc.blocks) {
    for (const sentence of block.sentences) {
      for (const { group } of matcher.find(sentence, doc.parsed.source)) {
        const word = words[group];
        if (word !== undefined) used.add(word);
      }
    }
  }
  return pairs.flatMap((pair, place) =>
    pair.words.some((word) => used.has(word)) ? [place] : [],
  );
}

/**
 * The places in `pairs`, in order, of the pairs with at least one of their two
 * words, in any form the term matcher knows, in the page's prose. None for a
 * page that is not Markdown, can't be read or takes too long to read.
 */
export function findPairsOnPage(options: {
  readonly text: string;
  readonly path: string;
  readonly pairs: readonly PendingGroup[];
}): readonly number[] {
  const { text, path, pairs } = options;
  const syntax = syntaxForPath(path);
  if (syntax === undefined || pairs.length === 0) return [];
  const found = runWithTimeLimit(
    () => placesIn(text, syntax, pairs),
    PREPARE_TIME_LIMIT_MS,
  );
  return found.kind === "done" ? found.value : [];
}
