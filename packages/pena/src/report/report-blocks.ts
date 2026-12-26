/**
 * The house style report as plain data, the one place its words are written.
 * Markdown and the editor's page are both made from it.
 */
import { describeCommitAge, formatCommitDay } from "./commit-age.js";
import {
  CATEGORY_ORDER,
  categoryOf,
  categoryTitle,
  dimensionParts,
  sectionParts,
  valueParts,
} from "./display-names.js";
import { formatShare } from "./format-share.js";
import type {
  CommonSection,
  HouseStyleReport,
  ReportDimension,
  ReportDocType,
  ReportValue,
  TeamTerm,
  TeamTermPlace,
} from "./report-model.js";
import { words, type ReportPart } from "./report-parts.js";

export type ReportBlock =
  | {
      readonly kind: "heading";
      readonly level: 1 | 2 | 3;
      readonly parts: readonly ReportPart[];
    }
  | { readonly kind: "paragraph"; readonly parts: readonly ReportPart[] }
  | {
      readonly kind: "list";
      readonly items: readonly (readonly ReportPart[])[];
    }
  | {
      readonly kind: "table";
      readonly header: readonly (readonly ReportPart[])[];
      /** Each row has a cell, a list of parts, for each column. */
      readonly rows: readonly (readonly (readonly ReportPart[])[])[];
    };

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
  "What",
  "Your house style",
  "Share",
  "Uses",
  "Docs",
  "Examples",
];
const DOC_TYPE_HEADER = [
  "Doc type",
  "Docs",
  "How Tulis knew the type",
  "Compared with",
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

function shortRef(ref: string): string {
  for (const prefix of ["refs/remotes/", "refs/heads/"]) {
    if (ref.startsWith(prefix)) return ref.slice(prefix.length);
  }
  return ref;
}

function heading(level: 1 | 2 | 3, ...parts: ReportPart[]): ReportBlock {
  return { kind: "heading", level, parts };
}

function paragraph(...parts: ReportPart[]): ReportBlock {
  return { kind: "paragraph", parts };
}

function list(items: readonly ReportPart[][]): ReportBlock {
  return { kind: "list", items };
}

function table(
  header: readonly string[],
  rows: readonly ReportPart[][][],
): ReportBlock {
  return { kind: "table", header: header.map((name) => [words(name)]), rows };
}

/** The lists one after another, with a comma between each. */
function joined(lists: readonly ReportPart[][]): ReportPart[] {
  return lists.flatMap((parts, index) =>
    index === 0 ? parts : [words(", "), ...parts],
  );
}

/** A cell of our own words; an empty one has no part. */
function cell(text: string): ReportPart[] {
  return text === "" ? [] : [words(text)];
}

function examples(value: ReportValue | undefined): ReportPart[][] {
  if (value === undefined) return [];
  return value.evidence
    .slice(0, MAX_EVIDENCE_LINKS)
    .map(({ file, line }) => [{ example: { file, line } }]);
}

function conventionRow(
  dimension: ReportDimension,
  threshold: number,
): ReportPart[][] {
  const [first, second] = dimension.values;
  const name = dimension.dimension;
  const winner =
    dimension.winner === undefined
      ? undefined
      : dimension.values.find((v) => v.value === dimension.winner);
  const top = dimension.status === "convention" ? (winner ?? first) : first;

  let result: ReportPart[];
  let evidence: ReportPart[][] = [];
  if (dimension.status === "convention") {
    result =
      dimension.winner === undefined
        ? [words("No clear style")]
        : valueParts(name, dimension.winner, top?.spelling);
    evidence = examples(top);
  } else if (dimension.status === "too-few-docs") {
    result = [words("Not enough docs to tell")];
  } else {
    const shown = [first, second].flatMap((v) => (v ? [v] : []));
    result = [words("No clear style")];
    if (shown.length > 0) {
      const parts = shown.map((v) => [
        ...valueParts(name, v.value, v.spelling),
        words(` ${formatShare(v.share, threshold)}`),
      ]);
      result.push(words(": "), ...joined(parts));
    }
    evidence = shown.flatMap((v) => examples(v));
  }

  const share = top === undefined ? "" : formatShare(top.share, threshold);
  const uses =
    top === undefined
      ? ""
      : `${formatCount(top.observations)} of ${formatCount(dimension.totalObservations)}`;
  const docs = top === undefined ? "" : formatCount(top.docs);
  return [
    dimensionParts(name),
    result,
    cell(share),
    cell(uses),
    cell(docs),
    joined(evidence),
  ];
}

function conventionTable(
  dimensions: readonly ReportDimension[],
  threshold: number,
): ReportBlock {
  return table(
    TABLE_HEADER,
    dimensions.map((dimension) => conventionRow(dimension, threshold)),
  );
}

function sectionList(
  sections: readonly CommonSection[],
  scopeDocs: number,
  threshold: number,
): ReportBlock {
  return list(
    sections.map((s) => [
      ...sectionParts(s.displayName),
      words(
        `: ${formatCount(s.docs)} of ${plural(scopeDocs, "doc")} (${formatShare(s.share, threshold)})`,
      ),
    ]),
  );
}

function assignedBy(
  docType: ReportDocType,
  frontmatterKey: string | undefined,
): ReportPart[] {
  const parts: ReportPart[][] = [];
  if (docType.assignedBy.frontmatter > 0) {
    const key =
      frontmatterKey === undefined
        ? [words("A field at the top of the page")]
        : [
            words('The "'),
            { text: frontmatterKey },
            words('" field at the top of the page'),
          ];
    parts.push([
      ...key,
      words(` (${formatCount(docType.assignedBy.frontmatter)})`),
    ]);
  }
  if (docType.assignedBy.folder > 0) {
    parts.push(cell(`Folder name (${formatCount(docType.assignedBy.folder)})`));
  }
  for (const rule of docType.assignedBy.rules) {
    parts.push([
      words(`Rule ${formatCount(rule.rule)} in .tulis/config.yaml: `),
      ...joined(rule.include.map((glob) => [{ text: glob }])),
      words(` (${formatCount(rule.docs)})`),
    ]);
  }
  return joined(parts);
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

function teamTermLine(term: TeamTerm): ReportPart[] {
  const name = { text: term.term };
  const said = (rest: string): ReportPart[] => [name, words(rest)];
  if (term.settled) {
    return said(
      `: your docs follow this now. You can remove its "preferred" line from .tulis/variants.yaml.`,
    );
  }
  const [first, second] = term.places.filter((place) => place.docs > 0);
  if (first === undefined) {
    return said(": none of your docs use this or the words it replaces yet.");
  }
  const where = placeName(first);
  if (second !== undefined) {
    return said(
      `: ${where ?? ""}, ${usedIn(first)}; ${placeName(second) ?? ""}, used in ${formatCount(second.termDocs)} of ${formatCount(second.docs)}.`,
    );
  }
  const bracket = where === undefined ? "" : ` (${where})`;
  return said(`${bracket}: ${usedIn(first)}.`);
}

function categorySections(report: HouseStyleReport): ReportBlock[] {
  const blocks: ReportBlock[] = [];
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
    const title = heading(2, words(categoryTitle(category)));
    if (category === "terminology" && !hasTerms && teamTerms.length === 0) {
      blocks.push(title, paragraph(words(NO_WORD_GROUPS)));
      continue;
    }
    if (decided.length === 0 && teamTerms.length === 0) continue;
    blocks.push(title);
    if (decided.length > 0) {
      blocks.push(conventionTable(decided, report.settings.threshold));
    }
    for (const d of decided) {
      const sentence = REPORT_ONLY_SENTENCES.get(d.dimension);
      if (sentence !== undefined) blocks.push(paragraph(words(sentence)));
    }
    if (teamTerms.length > 0) {
      blocks.push(
        paragraph(words("Terms your team chose:")),
        list(teamTerms.map(teamTermLine)),
      );
    }
  }
  if (tooFew > 0) {
    blocks.push(
      paragraph(
        words(
          tooFew === 1
            ? "Tulis left out 1 more check because too few docs use it to tell your style. Run tulis report --format json to see it."
            : `Tulis left out ${String(tooFew)} more checks because too few docs use them to tell your style. Run tulis report --format json to see them.`,
        ),
      ),
    );
  }
  return blocks;
}

function docTypeSections(report: HouseStyleReport): ReportBlock[] {
  if (report.docTypes.length === 0) return [];
  const shown = report.docTypes.slice(0, MAX_DOC_TYPE_ROWS);
  const rows = shown.map((t) => {
    const counts = t.ownCounts
      ? "Docs of this type"
      : `All your docs (this type has fewer than ${String(report.settings.docTypeMinDocs)})`;
    return [
      [{ text: t.type }],
      cell(formatCount(t.docs)),
      assignedBy(t, report.settings.frontmatterKey),
      cell(counts),
    ];
  });
  const blocks = [heading(2, words("Doc types")), table(DOC_TYPE_HEADER, rows)];
  const cut = report.docTypes.slice(MAX_DOC_TYPE_ROWS);
  if (cut.length > 0) {
    const cutDocs = cut.reduce((sum, t) => sum + t.docs, 0);
    blocks.push(
      paragraph(
        words(
          `and ${plural(cut.length, "more doc type")} with ${plural(cutDocs, "doc")}`,
        ),
      ),
    );
  }
  for (const t of report.docTypes) {
    if (!t.ownCounts) continue;
    const differences = t.differences.filter(
      (d) => d.status !== "too-few-docs",
    );
    if (differences.length === 0 && t.commonSections.length === 0) continue;
    blocks.push(heading(3, { text: t.type }));
    if (differences.length > 0) {
      blocks.push(
        paragraph(words("Where these docs differ from the rest of your docs:")),
        conventionTable(differences, report.settings.threshold),
      );
    }
    if (t.commonSections.length > 0) {
      blocks.push(
        paragraph(words("Common sections:")),
        sectionList(t.commonSections, t.docs, report.settings.threshold),
      );
    }
  }
  return blocks;
}

function notCounted(report: HouseStyleReport): ReportBlock[] {
  const t = report.totals;
  const lines: ReportPart[][] = [];
  const add = (n: number, text: string): void => {
    if (n !== 0) lines.push([words(text)]);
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
    : [heading(2, words("Docs Tulis didn't count")), list(lines)];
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

/** The report as headings, paragraphs, lists and tables. No text is escaped. */
export function buildReportBlocks(
  report: HouseStyleReport,
  options: { readonly now?: Date } = {},
): ReportBlock[] {
  const now = options.now ?? new Date();
  const blocks: ReportBlock[] = [heading(1, words("House style report"))];
  const { branch, ref, commit, committedAt } = report.prod;
  blocks.push(
    paragraph(
      words("Learned from your prod branch, "),
      { text: branch },
      words(", as it was on "),
      { text: formatCommitDay(committedAt) },
      words(" ("),
      { text: describeCommitAge(committedAt, now) },
      words("). Source: "),
      { text: shortRef(ref) },
      words(", commit "),
      { text: commit.slice(0, 7) },
      words("."),
    ),
    paragraph({ text: recencyLine(report.recency) }),
  );
  let summary = `Tulis learned ${plural(report.conventionCount, "convention")} from ${plural(report.totals.analysedDocs, "doc")}.`;
  if (report.tooFewDocs !== undefined) {
    summary += ` Tulis needs at least ${plural(report.tooFewDocs.needed, "doc")} to learn conventions and found ${formatCount(report.tooFewDocs.found)}. The report still lists what it found.`;
  }
  blocks.push(paragraph(words(summary)));
  const percent = String(Math.round(report.settings.threshold * 100));
  blocks.push(
    paragraph(
      words(
        `A convention is a style your docs use at least ${percent}% of the time, in at least ${plural(report.settings.minDocs, "doc")}.`,
      ),
    ),
  );
  blocks.push(...categorySections(report));
  if (report.repo.commonSections.length > 0) {
    blocks.push(
      heading(2, words("Common sections")),
      sectionList(
        report.repo.commonSections,
        report.repo.docs,
        report.settings.threshold,
      ),
    );
  }
  blocks.push(...docTypeSections(report), ...notCounted(report));
  return blocks;
}
