import type { VariantGroup } from "../config/variants-types.js";
import type { SentenceExtractor } from "../extract/extractor.js";
import type { Finding } from "../extract/observation.js";
import { createTermMatcher, type TermEntry } from "./term-matcher.js";
import { isPositionGroup, termPosition } from "./term-position.js";

/**
 * The `term.synonyms` sentence extractor over the synonym groups (verb-noun
 * groups are ignored). Dimension `term.<group id>`, value from the matcher.
 * A group that differs only by hyphen versus space ("how-to" / "how to")
 * records `term.<id>.before-noun` or `term.<id>.elsewhere` instead. All block
 * kinds. Builds its matcher once.
 */
export function createSynonymExtractor(
  groups: readonly VariantGroup[],
): SentenceExtractor {
  const dimensions: string[] = [];
  const positionGroups = new Set<number>();
  const entries: TermEntry[] = [];
  for (const group of groups) {
    if (group.kind !== "synonym") {
      continue;
    }
    const number = dimensions.length;
    dimensions.push("term." + group.id);
    if (isPositionGroup(group)) {
      positionGroups.add(number);
    }
    for (const text of group.variants) {
      entries.push({ text, group: number });
    }
  }
  const matcher = createTermMatcher(entries);

  return {
    id: "term.synonyms",
    scope: "sentence",
    extract(sentence, ctx): readonly Finding[] {
      const matches = matcher.find(sentence, ctx.doc.parsed.source);
      if (matches.length === 0) {
        return [];
      }
      let startIndex: Map<number, number> | undefined;
      let endIndex: Map<number, number> | undefined;
      const findings: Finding[] = [];
      for (const match of matches) {
        const dimension = dimensions[match.group];
        if (dimension === undefined) {
          continue;
        }
        if (!positionGroups.has(match.group)) {
          findings.push({ dimension, value: match.value, range: match.range });
          continue;
        }
        if (startIndex === undefined || endIndex === undefined) {
          startIndex = new Map<number, number>();
          endIndex = new Map<number, number>();
          sentence.tokens.forEach((token, index) => {
            if (!startIndex?.has(token.source.start)) {
              startIndex?.set(token.source.start, index);
            }
            endIndex?.set(token.source.end, index);
          });
        }
        const first = startIndex.get(match.range.start);
        const last = endIndex.get(match.range.end);
        if (first === undefined || last === undefined) {
          continue;
        }
        const position = termPosition(sentence.tokens, first, last);
        if (position !== undefined) {
          findings.push({
            dimension: dimension + "." + position,
            value: match.value,
            range: match.range,
          });
        }
      }
      return findings;
    },
  };
}
