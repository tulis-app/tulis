import type { VariantGroup } from "../config/variants-types.js";
import { tagSentence } from "../language/tag-tokens.js";
import type { Token } from "../language/tokens.js";

export type TermPosition = "before-noun" | "elsewhere";

/** How many tokens before and after a match the second tagging reads. */
const WINDOW = 15;

/** Tags of the word after a match that mean the match modifies a noun. */
const NOUN_STARTS: ReadonlySet<string> = new Set([
  "noun",
  "properNoun",
  "adjective",
  "placeholder",
]);

/**
 * True for a synonym group with a hyphen variant whose space spelling ("how-to"
 * and "how to") is also a variant. Such a group has two habits: before a noun
 * and everywhere else.
 */
export function isPositionGroup(group: VariantGroup): boolean {
  if (group.kind !== "synonym") {
    return false;
  }
  const variants = new Set(group.variants);
  return group.variants.some(
    (variant) =>
      variant.includes("-") && variants.has(variant.replaceAll("-", " ")),
  );
}

/**
 * Decides whether one use of a position group sits right before a noun.
 * tokens: the sentence's tokens. first/last: indexes of the match's first and
 * last token. Returns undefined when the match is ambiguous (coordinated
 * modifiers). Tags at most 31 tokens.
 */
export function termPosition(
  tokens: readonly Token[],
  first: number,
  last: number,
): TermPosition | undefined {
  const firstToken = tokens[first];
  const lastToken = tokens[last];
  if (firstToken === undefined || lastToken === undefined || last < first) {
    return undefined;
  }
  if (lastToken.text.toLowerCase() === "to") {
    return "elsewhere";
  }
  const next = tokens[last + 1];
  if (next === undefined) {
    return "elsewhere";
  }
  const nextWord = next.text.toLowerCase();
  if (nextWord === "and" || nextWord === "or") {
    return undefined;
  }
  // One plain adjective in place of the match, so every spelling gives the
  // tagger the same sentence.
  const replacement: Token = {
    ...firstToken,
    text: "new",
    kind: "word",
    placeholder: undefined,
    maskedEnd: lastToken.maskedEnd,
    source: {
      start: firstToken.source.start,
      end: lastToken.source.end,
    },
  };
  const from = Math.max(0, first - WINDOW);
  const window = [
    ...tokens.slice(from, first),
    replacement,
    ...tokens.slice(last + 1, last + 1 + WINDOW),
  ];
  const tag = tagSentence(window)[first - from + 1];
  return tag !== undefined && NOUN_STARTS.has(tag.pos)
    ? "before-noun"
    : "elsewhere";
}
