/**
 * Display names for the Markdown report: categories, convention names,
 * values and common sections.
 * Lookups use Map and switch, never a plain object indexed by report text.
 */
import {
  partsMarkdown,
  partsPlain,
  words,
  type ReportPart,
} from "./report-parts.js";

export type ReportCategory =
  | "terminology"
  | "phrasing"
  | "headings"
  | "procedures"
  | "notes"
  | "code"
  | "ui"
  | "shape"
  | "other";

export const CATEGORY_ORDER: readonly ReportCategory[] = [
  "terminology",
  "phrasing",
  "headings",
  "procedures",
  "notes",
  "code",
  "ui",
  "shape",
  "other",
];

const CATEGORY_PREFIXES: readonly (readonly [string, ReportCategory])[] = [
  ["term.", "terminology"],
  ["phrasing.", "phrasing"],
  ["heading.", "headings"],
  ["procedure.", "procedures"],
  ["admonition.", "notes"],
  ["code.", "code"],
  ["ui.", "ui"],
  ["shape.", "shape"],
];

export function categoryOf(dimension: string): ReportCategory {
  for (const [prefix, category] of CATEGORY_PREFIXES) {
    if (dimension.startsWith(prefix)) return category;
  }
  return "other";
}

export function categoryTitle(category: ReportCategory): string {
  switch (category) {
    case "terminology":
      return "Terminology";
    case "phrasing":
      return "Phrasing";
    case "headings":
      return "Headings";
    case "procedures":
      return "Procedures";
    case "notes":
      return "Notes and warnings";
    case "code":
      return "Code blocks";
    case "ui":
      return "UI labels";
    case "shape":
      return "Page shape";
    case "other":
      return "Other";
  }
}

const DIMENSION_LABELS = new Map<string, string>([
  ["heading.case.h1", "Page title case"],
  ["heading.case.h2plus", "Lower heading case"],
  ["heading.end-punct", "Heading end punctuation"],
  ["procedure.numbering", "Step numbering"],
  ["procedure.step-start", "Step opening"],
  ["procedure.step-end-punct", "Step end punctuation"],
  ["procedure.intro", "Procedure introduction"],
  ["admonition.syntax", "Note syntax"],
  ["admonition.label-format", "Note label format"],
  ["code.fence", "Code fence style"],
  ["code.lang-tag", "Language tag on code blocks"],
  ["code.shell-prompt", "Shell prompt"],
  ["ui.format", "UI label format"],
  ["shape.intro", "Intro paragraph after the title"],
  ["shape.heading-skip", "Heading level jumps"],
  ["phrasing.purpose-clause", "Purpose clause position"],
]);

const LANG_NAME_PREFIX = "code.lang-name.";
const TERM_PREFIX = "term.";

/** Upper-cases the first code point and leaves the rest as written. */
export function upperFirst(text: string): string {
  const first = String.fromCodePoint(text.codePointAt(0) ?? 0x20);
  return text.length === 0
    ? text
    : first.toUpperCase() + text.slice(first.length);
}

/** The words of a dimension label. */
export function dimensionParts(dimension: string): ReportPart[] {
  const known = DIMENSION_LABELS.get(dimension);
  if (known !== undefined) return [words(known)];
  if (dimension.startsWith(LANG_NAME_PREFIX)) {
    const group = dimension.slice(LANG_NAME_PREFIX.length);
    return [words("Language name for "), { code: group }];
  }
  if (dimension.startsWith(TERM_PREFIX)) {
    let group = dimension.slice(TERM_PREFIX.length);
    let suffix = "";
    if (group.endsWith(".verb")) {
      group = group.slice(0, -".verb".length);
      suffix = " (verb)";
    } else if (group.endsWith(".noun")) {
      group = group.slice(0, -".noun".length);
      suffix = " (noun)";
    } else if (group.endsWith(".before-noun")) {
      group = group.slice(0, -".before-noun".length);
      suffix = " (before a noun)";
    } else if (group.endsWith(".elsewhere")) {
      group = group.slice(0, -".elsewhere".length);
      suffix = " (elsewhere)";
    }
    const name = { text: upperFirst(group.replaceAll("-", " ")) };
    return suffix === "" ? [name] : [name, words(suffix)];
  }
  return [{ text: dimension }];
}

/** Markdown-ready (already escaped) label for a dimension. */
export function dimensionLabel(dimension: string): string {
  return partsMarkdown(dimensionParts(dimension));
}

/** The words of a style value: a name and, optionally, an example in code. */
interface ValueWords {
  readonly name: string;
  readonly example: string | undefined;
}

function style(name: string, example?: string): ValueWords {
  return { name, example };
}

/** The name, then the example in parentheses. */
function styleParts({ name, example }: ValueWords): ReportPart[] {
  return example === undefined
    ? [words(name)]
    : [words(`${name} (`), { code: example, fixed: true }, words(")")];
}

const VALUE_LABELS = new Map<string, ReadonlyMap<string, ValueWords>>([
  [
    "heading.case.h1",
    new Map([
      ["sentence", style("Sentence case")],
      ["title", style("Title case")],
    ]),
  ],
  [
    "heading.case.h2plus",
    new Map([
      ["sentence", style("Sentence case")],
      ["title", style("Title case")],
    ]),
  ],
  [
    "heading.end-punct",
    new Map([
      ["none", style("No punctuation")],
      ["period", style("Period")],
      ["colon", style("Colon")],
    ]),
  ],
  [
    "procedure.numbering",
    new Map([
      ["sequential", style("Sequential", "1. 2. 3.")],
      ["all-ones", style("All ones", "1. 1. 1.")],
    ]),
  ],
  [
    "procedure.step-start",
    new Map([
      ["imperative", style("Imperative verb")],
      ["other", style("Other")],
    ]),
  ],
  [
    "procedure.step-end-punct",
    new Map([
      ["period", style("Period")],
      ["none", style("No punctuation")],
    ]),
  ],
  [
    "procedure.intro",
    new Map([
      ["colon", style("Intro sentence with a colon")],
      ["heading", style("Heading only")],
    ]),
  ],
  [
    "admonition.syntax",
    new Map([
      ["blockquote-label", style("Blockquote label", "> **Note:**")],
      ["github-alert", style("GitHub alert", "> [!NOTE]")],
      ["directive", style("Directive", ":::note")],
      ["hugo-shortcode", style("Hugo shortcode", "{{< note >}}")],
      ["paragraph-label", style("Paragraph label", "**Note:**")],
    ]),
  ],
  [
    "admonition.label-format",
    new Map([
      ["title-case-colon", style("Title case with colon", "Note:")],
      ["upper-case-colon", style("Upper case with colon", "NOTE:")],
      ["title-case", style("Title case", "Note")],
    ]),
  ],
  [
    "code.fence",
    new Map([
      ["backticks", style("Backticks", "```")],
      ["tildes", style("Tildes", "~~~")],
      ["indented", style("Indented")],
    ]),
  ],
  [
    "code.lang-tag",
    new Map([
      ["present", style("Present")],
      ["missing", style("Missing")],
    ]),
  ],
  [
    "code.shell-prompt",
    new Map([
      ["dollar", style("Dollar sign", "$")],
      ["none", style("No prompt")],
    ]),
  ],
  [
    "ui.format",
    new Map([
      ["bold", style("Bold")],
      ["quotes", style("Quotes")],
      ["code", style("Code")],
      ["plain", style("Plain text")],
      ["hugo-shortcode", style("Hugo ui shortcode")],
    ]),
  ],
  [
    "shape.intro",
    new Map([
      ["yes", style("Yes")],
      ["no", style("No")],
    ]),
  ],
  [
    "shape.heading-skip",
    new Map([
      ["none", style("No skips")],
      ["jump", style("Levels jump")],
    ]),
  ],
  [
    "phrasing.purpose-clause",
    new Map([
      ["start", style("Purpose first")],
      ["end", style("Purpose last")],
    ]),
  ],
]);

/** The label start for the note syntaxes that show the repo's own marker. */
const SPELLING_LABELS = new Map<string, string>([
  ["github-alert", "GitHub alert"],
  ["hugo-shortcode", "Hugo shortcode"],
  ["directive", "Directive"],
]);

/**
 * The words of a value. `spelling` is the marker as the repo writes it, for
 * note syntaxes.
 */
export function valueParts(
  dimension: string,
  value: string,
  spelling?: string,
): ReportPart[] {
  if (dimension.startsWith(LANG_NAME_PREFIX)) return [{ code: value }];
  if (dimension === "admonition.syntax" && spelling !== undefined) {
    const prefix = SPELLING_LABELS.get(value);
    if (prefix !== undefined) {
      return [words(`${prefix} (`), { code: spelling }, words(")")];
    }
  }
  const known = VALUE_LABELS.get(dimension)?.get(value);
  return known === undefined ? [{ text: value }] : styleParts(known);
}

/** Markdown-ready (already escaped, or a code span) display of a value. */
export function valueLabel(
  dimension: string,
  value: string,
  spelling?: string,
): string {
  return partsMarkdown(valueParts(dimension, value, spelling));
}

const HEADING_PLACEHOLDER_START = '{{% heading "';
const HEADING_PLACEHOLDER_END = '" %}}';

/** True for the name of an unknown Hugo heading key: `{{% heading "key" %}}`. */
export function isHeadingPlaceholder(name: string): boolean {
  return (
    name.length >=
      HEADING_PLACEHOLDER_START.length + HEADING_PLACEHOLDER_END.length &&
    name.startsWith(HEADING_PLACEHOLDER_START) &&
    name.endsWith(HEADING_PLACEHOLDER_END)
  );
}

/** The words of a common section's display name. */
export function sectionParts(displayName: string): ReportPart[] {
  return isHeadingPlaceholder(displayName)
    ? [{ code: displayName }]
    : [{ text: displayName }];
}

/** Markdown-ready display of a common section's display name. */
export function sectionLabel(displayName: string): string {
  return partsMarkdown(sectionParts(displayName), false);
}

/**
 * Plain-text label for a dimension (no Markdown), for terminal output.
 * Same words as dimensionLabel. Not safe for a terminal by itself: callers
 * pass it through toSafeText.
 */
export function plainDimensionLabel(dimension: string): string {
  return partsPlain(dimensionParts(dimension));
}

/**
 * The name of a check as `tulis check` and `tulis report` give it: its label,
 * with "Wording: " before a term's. Same escaping rule as the label.
 */
export function plainDimensionName(dimension: string): string {
  const label = plainDimensionLabel(dimension);
  return dimension.startsWith(TERM_PREFIX) ? `Wording: ${label}` : label;
}

/**
 * Plain-text label for a value (no Markdown), for terminal output.
 * `quoted` is true when the label is the docs' own words (a term spelling,
 * a language name, an unknown value) rather than the name of a style.
 */
export function plainValueLabel(
  dimension: string,
  value: string,
): { readonly text: string; readonly quoted: boolean } {
  const known = dimension.startsWith(LANG_NAME_PREFIX)
    ? undefined
    : VALUE_LABELS.get(dimension)?.get(value);
  if (known === undefined) return { text: value, quoted: true };
  return { text: partsPlain(styleParts(known)), quoted: false };
}
