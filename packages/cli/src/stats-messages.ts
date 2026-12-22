import {
  formatCommitDay,
  toSafeText,
  type CheckStats,
  type LocalStats,
} from "@tulis/pena";
import { formatCount, formatPlural, formatSeconds } from "./format.js";
import { plainCheckName } from "./messages.js";

const TEAM_ROW_NAME = "Your own word groups";
const HEADINGS = ["Strong", "Hint", "Fixed", "Dismissed"] as const;
const GAP = "  ";

interface Row {
  readonly name: string;
  readonly counts: CheckStats;
}

export function statsNoneMessage(): string {
  return "Tulis has no stats for this repo yet. They start with your next tulis check.";
}

export function statsDamagedMessage(): string {
  return "Tulis couldn't read its stats for this repo, so it can't show them. They start again from zero the next time you use Tulis here.";
}

export function statsNewerMessage(): string {
  return "These stats were saved by a newer version of Tulis. Upgrade Tulis to see them.";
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

/** The label and value lines at the top, with every value in one column. */
function summaryLines(stats: LocalStats, version: string): string[] {
  const rows: readonly (readonly [string, string])[] = [
    ["Used", usedText(stats)],
    [
      "Pages checked",
      `${formatCount(stats.pagesChecked)}, in ${formatPlural(stats.checkRuns, "run")} of tulis check`,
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
  const width = Math.max(...rows.map(([label]) => label.length));
  return rows.map(
    ([label, value]) => `${GAP}${label.padEnd(width)}${GAP}${value}`,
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

function compareRows(a: Row, b: Row): number {
  const shown = (row: Row): number => row.counts.strong + row.counts.hint;
  const byCounts =
    shown(b) - shown(a) ||
    b.counts.fixed - a.counts.fixed ||
    b.counts.dismissed - a.counts.dismissed;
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
    .sort(compareRows);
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

function cells({ counts }: Row): string[] {
  return [counts.strong, counts.hint, counts.fixed, counts.dismissed].map(
    formatCount,
  );
}

/** Names on the left, numbers right-aligned under their headings. */
function tableLines(rows: readonly Row[]): string[] {
  const total = totalOf(rows);
  const all = [...rows, total];
  const nameWidth = Math.max(
    "Check".length,
    ...all.map((row) => row.name.length),
  );
  const widths = HEADINGS.map((heading, column) =>
    Math.max(
      heading.length,
      ...all.map((row) => (cells(row)[column] ?? "").length),
    ),
  );
  const line = (name: string, values: readonly string[]): string =>
    GAP +
    [
      name.padEnd(nameWidth),
      ...values.map((value, column) => value.padStart(widths[column] ?? 0)),
    ].join(GAP);
  const header = line("Check", HEADINGS);
  const divider = GAP + "-".repeat(header.length - GAP.length);
  return [
    header,
    divider,
    ...rows.map((row) => line(row.name, cells(row))),
    divider,
    line(total.name, cells(total)),
    "",
    "  Strong, Hint  Flags tulis check showed. A flag counts each time it is shown.",
    "  Fixed         Flags fixed with tulis fix --write. Edits you make by hand don't count.",
    "  Dismissed     Times you used tulis dismiss.",
  ];
}

/** Everything `tulis stats` prints for a repo that has stats. */
export function statsReportLines(stats: LocalStats, version: string): string[] {
  const rows = tableRows(stats);
  return [
    "Tulis stats for this repo",
    "",
    ...summaryLines(stats, version),
    "",
    "Flags by check",
    "",
    ...(rows.length === 0 ? ["  None yet."] : tableLines(rows)),
    "",
    "These are counts only: no text from your docs, no file names, and no words from your team's list.",
    "They stay on this computer unless you share them.",
  ];
}
