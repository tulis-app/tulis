import { LANGUAGE_GROUPS } from "../code-blocks/language-groups.js";
import type { VariantGroup } from "../config/variants-types.js";
import type { HeadingLevel } from "../headings/heading-units.js";
import { TEMPLATE_REWRITE_CHECK } from "../templates/template-types.js";
import { isPositionGroup } from "../terms/term-position.js";
import type { TermPosition } from "../terms/term-position.js";
import type { TermRole } from "../terms/verb-noun-role.js";

const HEADING_LEVELS: readonly HeadingLevel[] = ["h1", "h2plus"];
const TERM_POSITIONS: readonly TermPosition[] = ["before-noun", "elsewhere"];
const TERM_ROLES: readonly TermRole[] = ["verb", "noun"];

/**
 * Dimensions that do not depend on the team's groups. The extractors write
 * these as plain strings, so the list is kept next to a test that runs every
 * built-in extractor and fails when one emits a name missing here.
 */
const FIXED_NAMES: readonly string[] = [
  "phrasing.purpose-clause",
  "heading.end-punct",
  "procedure.numbering",
  "procedure.step-start",
  "procedure.step-end-punct",
  "procedure.intro",
  "admonition.syntax",
  "admonition.label-format",
  "code.fence",
  "code.lang-tag",
  "code.shell-prompt",
  "ui.format",
  "shape.intro",
  "shape.heading-skip",
  "shape.sections",
  TEMPLATE_REWRITE_CHECK,
];

function groupNames(group: VariantGroup): string[] {
  const base = "term." + group.id;
  if (group.kind === "verb-noun") {
    return TERM_ROLES.map((role) => base + "." + role);
  }
  // A group with a hyphen and a space spelling is checked before a noun and
  // elsewhere, each apart, and never under its plain name.
  return isPositionGroup(group)
    ? TERM_POSITIONS.map((position) => base + "." + position)
    : [base];
}

/**
 * Every check name a flag can carry for these groups: what the built-in
 * extractors produce, plus the sentence pattern rewrite. A dismissal may only
 * name one of these.
 */
export function knownCheckNames(
  groups: readonly VariantGroup[],
): ReadonlySet<string> {
  const names = new Set<string>(FIXED_NAMES);
  for (const level of HEADING_LEVELS) {
    names.add("heading.case." + level);
  }
  for (const language of LANGUAGE_GROUPS) {
    names.add("code.lang-name." + language.id);
  }
  for (const group of groups) {
    for (const name of groupNames(group)) {
      names.add(name);
    }
  }
  return names;
}
