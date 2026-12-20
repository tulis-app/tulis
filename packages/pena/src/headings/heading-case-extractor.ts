import type { DocumentExtractor } from "../extract/extractor.js";
import type { Finding } from "../extract/observation.js";
import type { Token } from "../language/tokens.js";
import type { PreparedDoc } from "../prepare/prepare-doc.js";
import { acronymNameKeys, headingCase } from "./heading-case.js";
import { headingUnits } from "./heading-units.js";
import { pageNameKeys } from "./proper-nouns.js";

export interface HeadingCaseOptions {
  /** Learned proper-noun keys (see `properNounKey`). */
  readonly properNouns?: ReadonlySet<string>;
}

/**
 * The keys of words that are names in this heading: the learned proper
 * nouns, the names this page capitalises everywhere, and the words an
 * acronym in brackets spells out.
 */
export function namesForHeading(
  doc: PreparedDoc,
  tokens: readonly Token[],
  properNouns?: ReadonlySet<string>,
): ReadonlySet<string> {
  const page = pageNameKeys(doc);
  const acronyms = acronymNameKeys(tokens);
  if (acronyms.size === 0 && properNouns === undefined) return page;
  if (acronyms.size === 0 && page.size === 0 && properNouns !== undefined) {
    return properNouns;
  }
  return new Set([...(properNouns ?? []), ...page, ...acronyms]);
}

/** `heading.case.h1` or `heading.case.h2plus`: value `sentence` or `title`. */
export function createHeadingCaseExtractor(
  options: HeadingCaseOptions = {},
): DocumentExtractor {
  return {
    id: "heading.case",
    scope: "document",
    extract(doc): readonly Finding[] {
      const findings: Finding[] = [];
      for (const unit of headingUnits(doc)) {
        const value = headingCase(
          unit.tokens,
          namesForHeading(doc, unit.tokens, options.properNouns),
        );
        if (value === undefined) continue;
        findings.push({
          dimension: `heading.case.${unit.level}`,
          value,
          range: unit.range,
        });
      }
      return findings;
    },
  };
}
