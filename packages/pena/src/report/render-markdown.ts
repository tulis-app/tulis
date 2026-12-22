/**
 * The house style report as Markdown for people. All text from the repo is
 * escaped (see markdown-escape.ts); the rest is wording fixed here.
 */
import { describeCommitAge, formatCommitDay } from "./commit-age.js";
import {
  CATEGORY_ORDER,
  categoryOf,
  categoryTitle,
  dimensionLabel,
  sectionLabel,
  valueLabel,
} from "./display-names.js";
import { escapeMarkdownText, markdownLink } from "./markdown-escape.js";
import type {
  CommonSection,
  HouseStyleReport,
  ReportDimension,
  ReportDocType,
  ReportValue,
  TeamTerm,
  TeamTermPlace,
} from "./report-model.js";

/** Most doc type rows in the table. */
const MAX_DOC_TYPE_ROWS = 50;
/** Most evidence links in one row cell per value (the JSON keeps more). */
const MAX_EVIDENCE_LINKS = 3;
/** The sentence shown once after the table that holds a report-only check. */
export const REPORT_ONLY_SENTENCES: ReadonlyMap<string, string> = new Map([
  [
    "code.lang-tag",
    "Tulis shows the language tag habit but never flags a block without a tag: leaving the tag off is often a fair choice for that block, and Tulis can't tell it from a slip.",
  ],
]);
const TABLE_HEADER = [
  "| What | Your house style | Share | Uses | Docs | Examples |",
  "| --- | --- | --- | --- | --- | --- |",
];

/** 1200 becomes "1,200", on every machine. */
function formatCount(n: number): string {
  const digits = String(Math.trunc(Math.abs(n)));
  let out = "";
  for (let i = 0; i < digits.length; i += 1) {
    if (i > 0 && (digits.length - i) % 3 === 0) out += ",";
    out += digits.charAt(i);
  }
  return n < 0 ? "-" + out : out;
}

function plural(n: number, noun: string): string {
  return `${formatCount(n)} ${noun}${n === 1 ? "" : "s"}`;
}

/**
 * Whole percent, rounded to the nearest; "<1%" for a share above 0 but under
 * 1%. A share below the threshold never shows at or above the threshold
 * percent (0.796 with threshold 0.8 shows 79%, not 80%). Only a share of
 * exactly 1 shows "100%"; any smaller share that would round to it shows
 * ">99%".
 */
function formatShare(share: number, threshold: number): string {
  const percent = Math.min(100, Math.max(0, share * 100));
  if (percent > 0 && percent < 1) return "<1%";
  // The small allowance absorbs float noise such as 0.58 * 100 = 57.999...
  let whole = Math.round(percent + 1e-9);
  // Only a unanimous share shows 100%.
  if (share < 1 && whole >= 100) return ">99%";
  if (share < threshold - 1e-9) {
    const highestBelow = Math.ceil(threshold * 100 - 1e-9) - 1;
    whole = Math.min(whole, highestBelow);
  }
  return `${String(whole)}%`;
}

function shortRef(ref: string): string {
  for (const prefix of ["refs/remotes/", "refs/heads/"]) {
    if (ref.startsWith(prefix)) return ref.slice(prefix.length);
  }
  return ref;
}

function evidenceLinks(value: ReportValue | undefined): string[] {
  if (value === undefined) return [];
  return value.evidence
    .slice(0, MAX_EVIDENCE_LINKS)
    .map((pointer) =>
      markdownLink(
        `${pointer.file} line ${String(pointer.line)}`,
        pointer.file,
        pointer.line,
      ),
    );
}

function conventionRow(dimension: ReportDimension, threshold: number): string {
  const [first, second] = dimension.values;
  const name = dimension.dimension;
  const winner =
    dimension.winner === undefined
      ? undefined
      : dimension.values.find((v) => v.value === dimension.winner);
  const top = dimension.status === "convention" ? (winner ?? first) : first;

  let result: string;
  let evidence: string[] = [];
  if (dimension.status === "convention") {
    result =
      dimension.winner === undefined
        ? "No clear style"
        : valueLabel(name, dimension.winner, top?.spelling);
    evidence = evidenceLinks(top);
  } else if (dimension.status === "too-few-docs") {
    result = "Not enough docs to tell";
  } else {
    const shown = [first, second].flatMap((v) => (v ? [v] : []));
    result = "No clear style";
    if (shown.length > 0) {
      const parts = shown.map(
        (v) =>
          `${valueLabel(name, v.value, v.spelling)} ${formatShare(v.share, threshold)}`,
      );
      result += `: ${parts.join(", ")}`;
    }
    evidence = shown.flatMap((v) => evidenceLinks(v));
  }

  const share = top === undefined ? "" : formatShare(top.share, threshold);
  const uses =
    top === undefined
      ? ""
      : `${formatCount(top.observations)} of ${formatCount(dimension.totalObservations)}`;
  const docs = top === undefined ? "" : formatCount(top.docs);
  return `| ${[dimensionLabel(name), result, share, uses, docs, evidence.join(", ")].join(" | ")} |`;
}

function conventionTable(
  dimensions: readonly ReportDimension[],
  threshold: number,
): string {
  return [
    ...TABLE_HEADER,
    ...dimensions.map((dimension) => conventionRow(dimension, threshold)),
  ].join("\n");
}

function sectionList(
  sections: readonly CommonSection[],
  scopeDocs: number,
  threshold: number,
): string {
  return sections
    .map(
      (s) =>
        `- ${sectionLabel(s.displayName)}: ${formatCount(s.docs)} of ${plural(scopeDocs, "doc")} (${formatShare(s.share, threshold)})`,
    )
    .join("\n");
}

function assignedBy(
  docType: ReportDocType,
  frontmatterKey: string | undefined,
): string {
  const parts: string[] = [];
  if (docType.assignedBy.frontmatter > 0) {
    const key =
      frontmatterKey === undefined
        ? "A field at the top of the page"
        : `The "${escapeMarkdownText(frontmatterKey)}" field at the top of the page`;
    parts.push(`${key} (${formatCount(docType.assignedBy.frontmatter)})`);
  }
  if (docType.assignedBy.folder > 0) {
    parts.push(`Folder name (${formatCount(docType.assignedBy.folder)})`);
  }
  for (const rule of docType.assignedBy.rules) {
    const globs = rule.include.map(escapeMarkdownText).join(", ");
    parts.push(
      `Rule ${formatCount(rule.rule)} in .tulis/config.yaml: ${globs} (${formatCount(rule.docs)})`,
    );
  }
  return parts.join(", ");
}

const NO_WORD_GROUPS =
  "No wording checks yet. They arrive with Tulis's built-in list of word groups.";

/** Where in a sentence a check applies, for a group with two habits. */
function placeName(place: TeamTermPlace): string | undefined {
  if (place.dimension.endsWith(".before-noun")) return "before a noun";
  return place.dimension.endsWith(".elsewhere") ? "elsewhere" : undefined;
}

function usedIn(place: TeamTermPlace): string {
  return `used in ${formatCount(place.termDocs)} of the ${plural(place.docs, "doc")} where this comes up`;
}

function teamTermLine(term: TeamTerm): string {
  const name = escapeMarkdownText(term.term);
  if (term.settled) {
    return `- ${name}: your docs follow this now. You can remove its "preferred" line from .tulis/variants.yaml.`;
  }
  const [first, second] = term.places.filter((place) => place.docs > 0);
  if (first === undefined) {
    return `- ${name}: none of your docs use this or the words it replaces yet.`;
  }
  const where = placeName(first);
  if (second !== undefined) {
    return `- ${name}: ${where ?? ""}, ${usedIn(first)}; ${placeName(second) ?? ""}, used in ${formatCount(second.termDocs)} of ${formatCount(second.docs)}.`;
  }
  const bracket = where === undefined ? "" : ` (${where})`;
  return `- ${name}${bracket}: ${usedIn(first)}.`;
}

function categorySections(report: HouseStyleReport): string[] {
  const blocks: string[] = [];
  const hasTerms = report.repo.dimensions.some(
    (d) => categoryOf(d.dimension) === "terminology",
  );
  let tooFew = 0;
  for (const category of CATEGORY_ORDER) {
    // Checks with a chosen term are listed on their own, not in the tables.
    const dimensions = report.repo.dimensions.filter(
      (d) => categoryOf(d.dimension) === category && d.teamChoice === undefined,
    );
    const decided = dimensions.filter((d) => d.status !== "too-few-docs");
    tooFew += dimensions.length - decided.length;
    const teamTerms = category === "terminology" ? report.teamTerms : [];
    if (category === "terminology" && !hasTerms && teamTerms.length === 0) {
      blocks.push(`## ${categoryTitle(category)}`, NO_WORD_GROUPS);
      continue;
    }
    if (decided.length === 0 && teamTerms.length === 0) continue;
    blocks.push(`## ${categoryTitle(category)}`);
    if (decided.length > 0) {
      blocks.push(conventionTable(decided, report.settings.threshold));
    }
    for (const d of decided) {
      const sentence = REPORT_ONLY_SENTENCES.get(d.dimension);
      if (sentence !== undefined) blocks.push(sentence);
    }
    if (teamTerms.length > 0) {
      blocks.push(
        "Terms your team chose:",
        teamTerms.map(teamTermLine).join("\n"),
      );
    }
  }
  if (tooFew > 0) {
    blocks.push(
      tooFew === 1
        ? "Tulis left out 1 more check because too few docs use it to tell your style. Run tulis report --format json to see it."
        : `Tulis left out ${String(tooFew)} more checks because too few docs use them to tell your style. Run tulis report --format json to see them.`,
    );
  }
  return blocks;
}

function docTypeSections(report: HouseStyleReport): string[] {
  if (report.docTypes.length === 0) return [];
  const shown = report.docTypes.slice(0, MAX_DOC_TYPE_ROWS);
  const rows = shown.map((t) => {
    const counts = t.ownCounts
      ? "Docs of this type"
      : `All your docs (this type has fewer than ${String(report.settings.docTypeMinDocs)})`;
    return `| ${[
      escapeMarkdownText(t.type),
      formatCount(t.docs),
      assignedBy(t, report.settings.frontmatterKey),
      counts,
    ].join(" | ")} |`;
  });
  const blocks = [
    "## Doc types",
    [
      "| Doc type | Docs | How Tulis knew the type | Compared with |",
      "| --- | --- | --- | --- |",
      ...rows,
    ].join("\n"),
  ];
  const cut = report.docTypes.slice(MAX_DOC_TYPE_ROWS);
  if (cut.length > 0) {
    const cutDocs = cut.reduce((sum, t) => sum + t.docs, 0);
    blocks.push(
      `and ${plural(cut.length, "more doc type")} with ${plural(cutDocs, "doc")}`,
    );
  }
  for (const t of report.docTypes) {
    if (!t.ownCounts) continue;
    const differences = t.differences.filter(
      (d) => d.status !== "too-few-docs",
    );
    if (differences.length === 0 && t.commonSections.length === 0) continue;
    blocks.push(`### ${escapeMarkdownText(t.type)}`);
    if (differences.length > 0) {
      blocks.push(
        "Where these docs differ from the rest of your docs:",
        conventionTable(differences, report.settings.threshold),
      );
    }
    if (t.commonSections.length > 0) {
      blocks.push(
        "Common sections:",
        sectionList(t.commonSections, t.docs, report.settings.threshold),
      );
    }
  }
  return blocks;
}

function notCounted(report: HouseStyleReport): string[] {
  const t = report.totals;
  const lines: string[] = [];
  const add = (n: number, text: string): void => {
    if (n !== 0) lines.push(`- ${text}`);
  };
  add(t.skipped, `${plural(t.skipped, "doc")} skipped`);
  add(t.nonEnglish, `${plural(t.nonEnglish, "doc")} not in English`);
  add(t.tooLarge, `${plural(t.tooLarge, "file")} over the size limit`);
  add(
    t.missing,
    `${plural(t.missing, "file")} missing from this copy of the repo`,
  );
  add(t.untypedDocs, `${plural(t.untypedDocs, "doc")} with no doc type`);
  add(
    report.evidenceUnavailableDocs,
    `${plural(report.evidenceUnavailableDocs, "doc")} Tulis couldn't use for examples`,
  );
  return lines.length === 0
    ? []
    : ["## Docs Tulis didn't count", lines.join("\n")];
}

/** "2 years" for a half-life that is whole years, otherwise "45 days". */
function halfLifeSpan(days: number): string {
  return days % 365 === 0 ? plural(days / 365, "year") : plural(days, "day");
}

/** The sentence that says how pages were weighted. */
function recencyLine(recency: HouseStyleReport["recency"]): string {
  if (recency.kind === "weighted") {
    const line = `Newer pages count more: a page last changed ${halfLifeSpan(recency.halfLifeDays)} before this snapshot counts half as much.`;
    return recency.complete
      ? line
      : `${line} Tulis ran out of time dating some pages, so they count as the oldest.`;
  }
  switch (recency.reason) {
    case "shallow-clone":
      return "Every page counts the same: this is a shallow clone, so Tulis can't tell which pages are newer.";
    case "no-history":
      return "Every page counts the same: this clone's history is too short to tell which pages are newer.";
    case "unavailable":
      return "Every page counts the same: Tulis couldn't read when each page last changed.";
  }
}

export function renderReportMarkdown(
  report: HouseStyleReport,
  options: { readonly now?: Date } = {},
): string {
  const now = options.now ?? new Date();
  const blocks: string[] = ["# House style report"];
  const { branch, ref, commit, committedAt } = report.prod;
  const day = escapeMarkdownText(formatCommitDay(committedAt));
  const age = escapeMarkdownText(describeCommitAge(committedAt, now));
  blocks.push(
    `Learned from your prod branch, ${escapeMarkdownText(branch)}, as it was on ${day} (${age}). Source: ${escapeMarkdownText(shortRef(ref))}, commit ${escapeMarkdownText(commit.slice(0, 7))}.`,
    escapeMarkdownText(recencyLine(report.recency)),
  );
  let summary = `Tulis learned ${plural(report.conventionCount, "convention")} from ${plural(report.totals.analysedDocs, "doc")}.`;
  if (report.tooFewDocs !== undefined) {
    summary += ` Tulis needs at least ${plural(report.tooFewDocs.needed, "doc")} to learn conventions and found ${formatCount(report.tooFewDocs.found)}. The report still lists what it found.`;
  }
  blocks.push(summary);
  const percent = String(Math.round(report.settings.threshold * 100));
  blocks.push(
    `A convention is a style your docs use at least ${percent}% of the time, in at least ${plural(report.settings.minDocs, "doc")}.`,
  );
  blocks.push(...categorySections(report));
  if (report.repo.commonSections.length > 0) {
    blocks.push(
      "## Common sections",
      sectionList(
        report.repo.commonSections,
        report.repo.docs,
        report.settings.threshold,
      ),
    );
  }
  blocks.push(...docTypeSections(report), ...notCounted(report));
  const text = blocks.join("\n\n");
  return (
    text
      .split("\n")
      .map((line) => line.trimEnd())
      .join("\n") + "\n"
  );
}
