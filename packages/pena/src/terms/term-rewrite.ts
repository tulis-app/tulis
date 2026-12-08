import { applyWordForm, wordFormOf } from "./word-forms.js";

function isUpperCase(char: string): boolean {
  return char.toUpperCase() === char && char.toLowerCase() !== char;
}

function isLowerCase(char: string): boolean {
  return char.toLowerCase() === char && char.toUpperCase() !== char;
}

function firstChar(text: string): string {
  const code = text.codePointAt(0);
  return code === undefined ? "" : String.fromCodePoint(code);
}

/**
 * The winning variant written the way the writer wrote theirs: same word
 * ending ("logged in" with base "log in" and winner "sign in" gives
 * "signed in") and a capital first letter when the writer started with one.
 * The winner keeps its own spelling for the base form.
 */
export function rewriteTerm(
  written: string,
  base: string,
  winner: string,
): string {
  const form = wordFormOf(base, written) ?? "base";
  const result = applyWordForm(winner, form);
  const first = firstChar(result);
  if (isUpperCase(firstChar(written)) && isLowerCase(first)) {
    return first.toUpperCase() + result.slice(first.length);
  }
  return result;
}
