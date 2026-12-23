/**
 * The short summary `tulis report` prints: the main conventions of each kind,
 * where the docs are split, and the terms the team chose. The full report is
 * the Markdown one.
 */
import {
  CATEGORY_ORDER,
  categoryOf,
  categoryTitle,
  describeCommitAge,
  formatShare,
  plainDimensionLabel,
  plainValueLabel,
  toSafeText,
  type HouseStyleReport,
  type ReportCategory,
  type ReportDimension,
  type ReportValue,
} from "@tulis/pena";
import { formatCount, shortCommit } from "../format.js";
import {
  columnLines,
  labelledLines,
  type Cell,
  type Column,
} from "../layout.js";
import {
  REPORT_CHOSEN_TITLE,
  REPORT_FOOTER_COMMAND,
  REPORT_FOOTER_LABEL,
  REPORT_HEADINGS,
  REPORT_NO_CLEAR_TITLE,
  REPORT_WORDING_TITLE,
  reportCountsMessage,
  reportMoreMessage,
  reportNoClearChecks,
  reportTeamTermMessage,
  reportTitleMessage,
  reportTooFewDocsMessage,
} from "../messages.js";
import type { Style } from "../style.js";

/** Most rows listed in one group. */
const MAX_ROWS = 5;
const ROW_INDENT = 4;
/** Least width of the names, so most reports line up the same way. */
const NAME_WIDTH = 33;
/** Least width of the doc counts: room for "10,000". */
const DOCS_WIDTH = 6;
const COLUMNS: readonly Column[] = [
  { align: "left" },
  { align: "left" },
  { align: "right" },
  { align: "right" },
];
/** Wording is by far the longest group, so it comes last. */
const GROUP_ORDER: readonly ReportCategory[] = [
  ...CATEGORY_ORDER.filter((category) => category !== "terminology"),
  "terminology",
];

interface Convention {
  readonly dimension: ReportDimension;
  /** The house style's value. */
  readonly value: ReportValue;
}

interface Group {
  readonly title: string;
  readonly shown: readonly Convention[];
  readonly more: number;
}

function conventionsOf(report: HouseStyleReport): Convention[] {
  return report.repo.dimensions.flatMap((dimension) => {
    if (
      dimension.status !== "convention" ||
      dimension.teamChoice !== undefined
    ) {
      return [];
    }
    const value = dimension.values.find(
      (each) => each.value === dimension.winner,
    );
    return value === undefined ? [] : [{ dimension, value }];
  });
}

/** Each group with its rows used in the most docs; empty groups are left out. */
function groupsOf(conventions: readonly Convention[]): Group[] {
  return GROUP_ORDER.flatMap((category) => {
    const rows = conventions
      .filter((row) => categoryOf(row.dimension.dimension) === category)
      // The sort is stable, so ties keep the report's order.
      .sort((a, b) => b.value.docs - a.value.docs);
    if (rows.length === 0) {
      return [];
    }
    const title =
      category === "terminology"
        ? REPORT_WORDING_TITLE
        : categoryTitle(category);
    return [
      {
        title,
        shown: rows.slice(0, MAX_ROWS),
        more: Math.max(0, rows.length - MAX_ROWS),
      },
    ];
  });
}

function nameOf(dimension: string): string {
  return toSafeText(plainDimensionLabel(dimension));
}

/** The plain value; a note marker is shown as the docs write it. */
function valueOf(dimension: string, value: ReportValue): string {
  const { text, quoted } = plainValueLabel(dimension, value.value);
  if (
    !quoted &&
    dimension === "admonition.syntax" &&
    value.spelling !== undefined
  ) {
    const start = text.indexOf(" (");
    if (start !== -1) {
      return toSafeText(`${text.slice(0, start)} (${value.spelling})`);
    }
  }
  return toSafeText(text);
}

/** "Purpose first 56%, Purpose last 44%" */
function splitValues(dimension: ReportDimension, threshold: number): string {
  return dimension.values
    .slice(0, 2)
    .map(
      (value) =>
        `${valueOf(dimension.dimension, value)} ${formatShare(value.share, threshold)}`,
    )
    .join(", ");
}

/** Rows of a name and one more piece of text, with a "more" line after them. */
function listLines(
  rows: readonly { readonly name: Cell; readonly text: Cell }[],
  total: number,
  nameWidth: number,
  style: Style,
): string[] {
  const lines = labelledLines(
    rows.map((row) => ({ label: row.name, values: [row.text] })),
    { indent: ROW_INDENT, labelWidth: nameWidth },
  );
  return [...lines, ...moreLines(total - rows.length, style)];
}

function moreLines(more: number, style: Style): string[] {
  return more > 0
    ? [" ".repeat(ROW_INDENT) + style.dim(reportMoreMessage(more))]
    : [];
}

/** The heading line, then each group's title and rows, all in one set of columns. */
function tableLines(
  groups: readonly Group[],
  nameWidth: number,
  threshold: number,
  style: Style,
): string[] {
  if (groups.length === 0) {
    return [];
  }
  const heading = (text: string): Cell => ({ text, paint: style.dim });
  const rows: Cell[][] = [
    [
      // Blank, and as wide as the widest name of the whole summary.
      { text: " ".repeat(nameWidth) },
      heading(REPORT_HEADINGS.houseStyle),
      heading(REPORT_HEADINGS.share),
      heading(REPORT_HEADINGS.docs.padStart(DOCS_WIDTH)),
    ],
    ...groups.flatMap((group) =>
      group.shown.map(({ dimension, value }): Cell[] => [
        { text: nameOf(dimension.dimension) },
        { text: valueOf(dimension.dimension, value), paint: style.accent },
        { text: formatShare(value.share, threshold) },
        { text: formatCount(value.docs) },
      ]),
    ),
  ];
  const [header = "", ...lines] = columnLines(rows, COLUMNS, {
    indent: ROW_INDENT,
  });
  let next = 0;
  return [
    header,
    ...groups.flatMap((group) => {
      const own = lines.slice(next, next + group.shown.length);
      next += group.shown.length;
      return [
        `  ${style.bold(group.title)}`,
        ...own,
        ...moreLines(group.more, style),
      ];
    }),
  ];
}

/** The summary as terminal text, ending with one line break. */
export function renderReportText(
  report: HouseStyleReport,
  options: { readonly now: Date; readonly style: Style },
): string {
  const { now, style } = options;
  const { branch, commit, committedAt } = report.prod;
  const age = describeCommitAge(committedAt, now);
  const lines = [
    `${style.bold(reportTitleMessage(branch))}, ${age}${style.dim(` (${toSafeText(shortCommit(commit))})`)}`,
    reportCountsMessage(report),
  ];
  if (report.tooFewDocs !== undefined) {
    const { found, needed } = report.tooFewDocs;
    lines.push(reportTooFewDocsMessage(found, needed));
  }

  const { threshold } = report.settings;
  const groups = groupsOf(conventionsOf(report));
  const noClear = reportNoClearChecks(report);
  // Ordered by the docs of the leading value, as conventions are.
  const split = [...noClear]
    .sort((a, b) => (b.values[0]?.docs ?? 0) - (a.values[0]?.docs ?? 0))
    .slice(0, MAX_ROWS);
  const terms = report.teamTerms.slice(0, MAX_ROWS);
  if (groups.length === 0 && split.length === 0 && terms.length === 0) {
    return `${lines.join("\n")}\n`;
  }

  const splitRows = split.map((dimension) => ({
    name: { text: nameOf(dimension.dimension) },
    text: { text: splitValues(dimension, threshold) },
  }));
  const termRows = terms.map((term) => ({
    name: { text: toSafeText(term.term), paint: style.accent },
    text: { text: reportTeamTermMessage(term) },
  }));
  const nameWidth = [
    ...groups.flatMap((group) =>
      group.shown.map((row) => nameOf(row.dimension.dimension)),
    ),
    ...[...splitRows, ...termRows].map((row) => row.name.text),
  ].reduce(
    (widest, name) => Math.max(widest, Array.from(name).length),
    NAME_WIDTH,
  );

  lines.push("", ...tableLines(groups, nameWidth, threshold, style));
  if (splitRows.length > 0) {
    lines.push(
      `  ${style.bold(REPORT_NO_CLEAR_TITLE)}`,
      ...listLines(splitRows, noClear.length, nameWidth, style),
    );
  }
  if (termRows.length > 0) {
    lines.push(
      `  ${style.bold(REPORT_CHOSEN_TITLE)}`,
      ...listLines(termRows, report.teamTerms.length, nameWidth, style),
    );
  }
  lines.push(
    "",
    `${REPORT_FOOTER_LABEL}${style.accent(REPORT_FOOTER_COMMAND)}`,
  );
  return `${lines.join("\n")}\n`;
}
