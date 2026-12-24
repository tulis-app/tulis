import { stringify } from "yaml";
import type {
  ProposedGroup,
  Review,
  ReviewCandidate,
  ReviewExample,
  ReviewSpelling,
  ReviewSpellingRepo,
} from "./review-types.js";
import { REVIEW_FORMAT_VERSION } from "./review-types.js";

const NOT_FOUND_NOTE =
  "  # Not found in the latest run. Kept because you decided it.";
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/gu;

/** A double-quoted YAML string on one line, made by the yaml package. */
function quote(text: string): string {
  return stringify(text, {
    defaultStringType: "QUOTE_DOUBLE",
    lineWidth: 0,
    // A string split over lines would lack the indent of the line it goes on,
    // and the file would not read back.
    doubleQuotedMinMultiLineLength: Number.MAX_SAFE_INTEGER,
  }).trimEnd();
}

/** A list of strings on one line: ["a", "b"]. */
function quoteList(items: readonly string[]): string {
  return `[${items.map(quote).join(", ")}]`;
}

function groupLines(group: ProposedGroup, indent: string): string[] {
  const lines = [
    `${indent}id: ${quote(group.id)}`,
    `${indent}kind: ${group.kind}`,
  ];
  if (group.kind === "synonym") {
    lines.push(`${indent}variants: ${quoteList(group.variants)}`);
  } else {
    lines.push(`${indent}noun: ${quote(group.noun)}`);
    lines.push(`${indent}verb: ${quote(group.verb)}`);
  }
  return lines;
}

function exampleText(example: ReviewExample): string {
  return `${example.path}:${String(example.line)}: ${example.text}`;
}

function repoLines(repo: ReviewSpellingRepo): string[] {
  const lines = [
    `          - repo: ${quote(repo.repo)}`,
    `            uses: ${String(repo.uses)}`,
    `            docs: ${String(repo.docs)}`,
  ];
  if (repo.examples.length === 0) {
    lines.push("            examples: []");
  } else {
    lines.push("            examples:");
    for (const example of repo.examples) {
      lines.push(`              - ${quote(exampleText(example))}`);
    }
  }
  return lines;
}

function spellingLines(spelling: ReviewSpelling): string[] {
  const lines = [
    `      - spelling: ${quote(spelling.spelling)}`,
    `        uses: ${String(spelling.uses)}`,
    `        forms: ${quoteList(spelling.forms)}`,
  ];
  if (spelling.repos.length === 0) {
    lines.push("        repos: []");
  } else {
    lines.push("        repos:");
    for (const repo of spelling.repos) {
      lines.push(...repoLines(repo));
    }
  }
  return lines;
}

function candidateLines(candidate: ReviewCandidate): string[] {
  const lines = [""];
  if (candidate.notFound) {
    lines.push(NOT_FOUND_NOTE);
  }
  lines.push(
    `  - key: ${quote(candidate.key)}`,
    candidate.decision === undefined
      ? "    decision:"
      : `    decision: ${candidate.decision}`,
    ...groupLines(candidate.group, "    "),
    `    reposWithVariation: ${String(candidate.reposWithVariation)}`,
    `    reposUsing: ${String(candidate.reposUsing)}`,
    `    uses: ${String(candidate.uses)}`,
  );
  if (candidate.spellings.length === 0) {
    lines.push("    spellings: []");
  } else {
    lines.push("    spellings:");
    for (const spelling of candidate.spellings) {
      lines.push(...spellingLines(spelling));
    }
  }
  return lines;
}

/** Writes a review as review file text (YAML with guidance comments). */
export function renderReviewFile(
  review: Review,
  options: { readonly generatedOn: string },
): string {
  const date = options.generatedOn.replace(CONTROL_OR_FORMAT, " ");
  const lines = [
    `# Tulis discovery review, written by tulis discover on ${date}.`,
    '# For each candidate, write accept or reject after "decision:".',
    "# Leave it empty to decide later. Running tulis discover again keeps your decisions.",
    "# Before accepting, you can change a group's id, kind and words.",
    '# A synonym group lists its words under "variants". A verb-noun group has a "noun" and a "verb".',
    '# Add groups discovery missed under "added" at the end, in the same format.',
    `version: ${String(REVIEW_FORMAT_VERSION)}`,
  ];
  if (review.repos.length === 0) {
    lines.push("repos: []");
  } else {
    lines.push("repos:");
    for (const repo of review.repos) {
      lines.push(
        `  - name: ${quote(repo.name)}`,
        `    commit: ${quote(repo.commit)}`,
        `    docs: ${String(repo.docs)}`,
      );
    }
  }
  if (review.candidates.length === 0) {
    lines.push("candidates: []");
  } else {
    lines.push("candidates:");
    for (const candidate of review.candidates) {
      lines.push(...candidateLines(candidate));
    }
  }
  lines.push("");
  if (review.added.length === 0) {
    lines.push("added: []");
  } else {
    lines.push("added:");
    for (const group of review.added) {
      const [first = "", ...rest] = groupLines(group, "    ");
      lines.push(`  - ${first.trimStart()}`, ...rest);
    }
  }
  return `${lines.join("\n")}\n`;
}
