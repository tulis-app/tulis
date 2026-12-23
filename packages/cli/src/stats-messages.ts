import {
  formatCommitDay,
  toSafeText,
  type CheckStats,
  type LocalStats,
} from "@tulis/pena";
import { formatCount, formatPlural, formatSeconds } from "./format.js";
import {
  columnLines,
  labelledLines,
  type Cell,
  type Column,
} from "./layout.js";
import { plainCheckName } from "./messages.js";
import { PLAIN_STYLE, type Style } from "./style.js";

const TEAM_ROW_NAME = "Your own word groups";
const HEADINGS = ["Strong", "Hint", "Fixed", "Dismissed"] as const;
const GAP = "  ";
const LEFT: Column = { align: "left" };
const RIGHT: Column = { align: "right" };

interface Row {
  readonly name: string;
  readonly counts: CheckStats;
}

export function statsNoneMessage(): string {
  return "No stats yet. They start with your next tulis check.";
}

export function statsDamagedMessage(): string {
  return "Can't read the stats for this repo. They restart from zero the next time you use Tulis here.";
}

export function statsNewerMessage(): string {
  return "Saved by a newer Tulis. Upgrade to see them.";
}

function usedText(stats: LocalStats): string {
  const days = formatPlural(stats.daysUsed, "day");
  const first = formatCommitDay(stats.firstDay);
  return stats.daysUsed === 1
    ? `${days}, ${first}`
    : `${days}, from ${first} to ${formatCommitDay(stats.lastDay)}`;
}

function lastIndexText(lastIndex: LocalStats["lastIndex"]): string {
  return lastIndex === undefined
    ? "not run yet"
    : `${formatSeconds(lastIndex.elapsedMs)} for ${formatPlural(lastIndex.docs, "doc")}`;
}

/** The label and value lines at the top. */
function summaryLines(
  stats: LocalStats,
  version: string,
  style: Style,
): string[] {
  const rows: readonly (readonly [string, string])[] = [
    ["Used", usedText(stats)],
    [
      "Pages checked",
      `${formatCount(stats.pagesChecked)} in ${formatPlural(stats.checkRuns, "run")}`,
    ],
    ["Pages with no flags", formatCount(stats.pagesWithoutFlags)],
    [
      "Fixes",
      `${formatCount(stats.fixPreviews)} previewed, ${formatCount(stats.fixesSaved)} saved`,
    ],
    [
      "Suggested pairs",
      `${formatCount(stats.pairsAccepted)} accepted, ${formatCount(stats.pairsRejected)} rejected`,
    ],
    ["Last full index", lastIndexText(stats.lastIndex)],
    ["Tulis version", toSafeText(version)],
  ];
  return labelledLines(
    rows.map(([label, value]) => ({
      label: { text: label, paint: style.dim },
      values: [{ text: value }],
    })),
  );
}

function hasCounts(counts: CheckStats): boolean {
  return (
    counts.strong > 0 ||
    counts.hint > 0 ||
    counts.fixed > 0 ||
    counts.dismissed > 0
  );
}

/** The order of the checks: busiest first, then by the name shown. */
export function compareCheckRows(
  a: CheckStats & { readonly name: string },
  b: CheckStats & { readonly name: string },
): number {
  const byCounts =
    b.strong + b.hint - (a.strong + a.hint) ||
    b.fixed - a.fixed ||
    b.dismissed - a.dismissed;
  if (byCounts !== 0) return byCounts;
  if (a.name === b.name) return 0;
  return a.name < b.name ? -1 : 1;
}

/** Checks that ship with Tulis, busiest first; the team's groups always last. */
function tableRows(stats: LocalStats): Row[] {
  const rows = [...stats.checks]
    .map(([check, counts]) => ({
      name: toSafeText(plainCheckName(check)),
      counts,
    }))
    .filter((row) => hasCounts(row.counts))
    .sort((a, b) =>
      compareCheckRows(
        { name: a.name, ...a.counts },
        { name: b.name, ...b.counts },
      ),
    );
  if (hasCounts(stats.teamGroups)) {
    rows.push({ name: TEAM_ROW_NAME, counts: stats.teamGroups });
  }
  return rows;
}

function totalOf(rows: readonly Row[]): Row {
  const sum = (pick: (counts: CheckStats) => number): number =>
    rows.reduce((total, row) => total + pick(row.counts), 0);
  return {
    name: "Total",
    counts: {
      strong: sum((c) => c.strong),
      hint: sum((c) => c.hint),
      fixed: sum((c) => c.fixed),
      dismissed: sum((c) => c.dismissed),
    },
  };
}

function cells({ name, counts }: Row): Cell[] {
  const numbers = [counts.strong, counts.hint, counts.fixed, counts.dismissed];
  return [
    { text: name },
    ...numbers.map((value) => ({ text: formatCount(value) })),
  ];
}

/** A line of dashes as wide as the table made from these rows. */
export function tableRule(
  rows: readonly (readonly Cell[])[],
  style: Style,
): string {
  const widths = (rows[0] ?? []).map((_cell, column) =>
    Math.max(...rows.map((row) => Array.from(row[column]?.text ?? "").length)),
  );
  const width =
    widths.reduce((total, one) => total + one, 0) +
    GAP.length * (widths.length - 1);
  return GAP + style.dim("-".repeat(width));
}

/** Names on the left, numbers right-aligned under their headings. */
function tableLines(rows: readonly Row[], style: Style): string[] {
  const header = ["Check", ...HEADINGS].map((text) => ({
    text,
    paint: style.dim,
  }));
  const all = [header, ...rows.map(cells), cells(totalOf(rows))];
  const lines = columnLines(all, [LEFT, RIGHT, RIGHT, RIGHT, RIGHT]);
  const rule = tableRule(all, style);
  return [
    ...lines.slice(0, 1),
    rule,
    ...lines.slice(1, -1),
    rule,
    ...lines.slice(-1),
  ];
}

/** Everything `tulis stats` prints for a repo that has stats. */
export function statsReportLines(
  stats: LocalStats,
  version: string,
  style: Style = PLAIN_STYLE,
): string[] {
  const rows = tableRows(stats);
  return [
    ...summaryLines(stats, version, style),
    "",
    ...(rows.length === 0 ? ["  None yet."] : tableLines(rows, style)),
    "",
    style.dim(
      "Counts only, kept on this computer. A flag counts each time it is shown.",
    ),
  ];
}
