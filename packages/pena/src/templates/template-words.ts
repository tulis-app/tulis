const KEPT_CHARACTER = /[\p{L}\p{N}{}]/u;
const WHOLE_PLACEHOLDER = /^\{[A-Z0-9_]+\}$/;
const WHITESPACE = /\s+/;

/** True when a word key is a whole placeholder such as {UI} or {SIGN_IN}. */
export function isPlaceholderKey(key: string): boolean {
  return WHOLE_PLACEHOLDER.test(key);
}

/**
 * The template's word keys, in order: split on whitespace, edge punctuation
 * removed, lower case, placeholders ({PRODUCT}, {SIGN_IN}) kept as written.
 * Words that are only punctuation give no key.
 */
export function templateWords(text: string): string[] {
  const keys: string[] = [];
  for (const word of text.split(WHITESPACE)) {
    const key = templateWordKey(word);
    if (key !== "") keys.push(key);
  }
  return keys;
}

/** One word's key, or "" when the word is only punctuation. */
export function templateWordKey(word: string): string {
  // Walk by code point from both ends; a regex like /[^x]+$/ can be quadratic.
  const characters = Array.from(word);
  let start = 0;
  let end = characters.length;
  while (start < end && !isKept(characters[start])) start += 1;
  while (end > start && !isKept(characters[end - 1])) end -= 1;
  const trimmed = characters.slice(start, end).join("");
  if (isPlaceholderKey(trimmed)) return trimmed;
  return trimmed.toLowerCase();
}

function isKept(character: string | undefined): boolean {
  return character !== undefined && KEPT_CHARACTER.test(character);
}
