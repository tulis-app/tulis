// Test-only helper. Never import it from product code.
import type { MarkdownSyntax } from "../markdown/parse-markdown.js";
import {
  prepareDoc,
  type PreparedDoc,
  type PrepareOptions,
} from "../prepare/prepare-doc.js";

/**
 * Prepares `text` and returns the prepared doc. Tests that expect a skip call
 * `prepareDoc` themselves, so here a skip is a broken test input.
 */
export function preparedDoc(
  text: string,
  syntax: MarkdownSyntax = "markdown",
  options: PrepareOptions = {},
): PreparedDoc {
  const result = prepareDoc(text, syntax, options);
  if (result.kind !== "prepared") {
    throw new Error("expected a prepared doc, got " + result.reason);
  }
  return result;
}
