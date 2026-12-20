import type {
  CutoffLine,
  LabelFile,
  LabelledFlag,
  PrecisionLine,
  PrecisionScore,
  SampleLevel,
} from "./precision-types.ts";

const Z = 1.96;

interface Tally {
  right: number;
  wrong: number;
  unsure: number;
  unlabelled: number;
}

function emptyTally(): Tally {
  return { right: 0, wrong: 0, unsure: 0, unlabelled: 0 };
}

function add(tally: Tally, flag: LabelledFlag): void {
  if (flag.label === undefined) {
    tally.unlabelled++;
  } else {
    tally[flag.label]++;
  }
}

/** Precision and its Wilson 95% interval, when anything is labelled right or wrong. */
function toLine(tally: Tally): PrecisionLine {
  const n = tally.right + tally.wrong;
  if (n === 0) {
    return { ...tally };
  }
  const p = tally.right / n;
  const z2 = Z * Z;
  const denominator = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denominator;
  const spread =
    (Z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denominator;
  return {
    ...tally,
    precision: p,
    low: Math.max(0, centre - spread),
    high: Math.min(1, centre + spread),
  };
}

const LEVEL_ORDER: readonly (SampleLevel | "none")[] = [
  "strong",
  "hint",
  "none",
];

function total(tally: Tally): number {
  return tally.right + tally.wrong + tally.unsure + tally.unlabelled;
}

/** Works out precision overall, per corpus and per check. Only `flags` count, never `retired`. */
export function scoreLabels(file: LabelFile): PrecisionScore {
  const overall = emptyTally();
  const corpora = new Map<string, Tally>();
  for (const corpus of file.corpora) {
    corpora.set(corpus.name, emptyTally());
  }
  const checks = new Map<string, { name: string; tally: Tally }>();
  const levels: Record<SampleLevel | "none", Tally> = {
    strong: emptyTally(),
    hint: emptyTally(),
    none: emptyTally(),
  };
  for (const flag of file.flags) {
    add(overall, flag);
    add(levels[flag.level ?? "none"], flag);
    // parseLabelFile refuses a flag whose corpus is not listed, so this finds it.
    const corpusTally = corpora.get(flag.corpus);
    if (corpusTally !== undefined) {
      add(corpusTally, flag);
    }
    let check = checks.get(flag.checkId);
    if (check === undefined) {
      check = { name: flag.name, tally: emptyTally() };
      checks.set(flag.checkId, check);
    }
    add(check.tally, flag);
  }
  const byCheck = [...checks.entries()]
    .map(([checkId, check]) => ({
      checkId,
      name: check.name,
      ...toLine(check.tally),
    }))
    .sort((a, b) => {
      const difference = b.right + b.wrong - (a.right + a.wrong);
      if (difference !== 0) {
        return difference;
      }
      return a.checkId < b.checkId ? -1 : a.checkId > b.checkId ? 1 : 0;
    });
  return {
    overall: toLine(overall),
    byLevel: LEVEL_ORDER.filter((level) => total(levels[level]) > 0).map(
      (level) => ({ level, ...toLine(levels[level]) }),
    ),
    byCorpus: [...corpora.entries()].map(([corpus, tally]) => ({
      corpus,
      ...toLine(tally),
    })),
    byCheck,
  };
}

function percent(value: number): string {
  return `${String(Math.round(value * 100))}%`;
}

function counts(line: PrecisionLine): string {
  return `${String(line.right)} right, ${String(line.wrong)} wrong, ${String(line.unsure)} not sure, ${String(line.unlabelled)} not labelled`;
}

function row(name: string, width: number, line: PrecisionLine): string {
  const figure =
    line.precision === undefined ? "no labels yet" : percent(line.precision);
  return `  ${name.padEnd(width)}${figure}  (${counts(line)})`;
}

function section(
  title: string,
  rows: readonly { name: string; line: PrecisionLine }[],
): string[] {
  if (rows.length === 0) {
    return [];
  }
  const width = Math.max(...rows.map((entry) => entry.name.length)) + 3;
  return [
    "",
    title,
    ...rows.map((entry) => row(entry.name, width, entry.line)),
  ];
}

function headline(overall: PrecisionLine): string {
  const { precision, low, high } = overall;
  if (precision === undefined || low === undefined || high === undefined) {
    return "No flags are labelled right or wrong yet, so there is no precision number.";
  }
  const labelled = overall.right + overall.wrong;
  const noun = labelled === 1 ? "labelled flag" : "labelled flags";
  return `Precision on ${String(labelled)} ${noun}: ${percent(precision)}, likely between ${percent(low)} and ${percent(high)}.`;
}

const LEVEL_NAMES: Record<SampleLevel | "none", string> = {
  strong: "Strong",
  hint: "Hint",
  none: "No score",
};

/** The score in plain English, ending with one newline. */
export function renderScore(score: PrecisionScore): string {
  const { overall } = score;
  const lines = [
    headline(overall),
    `Right ${String(overall.right)}, wrong ${String(overall.wrong)}, not sure ${String(overall.unsure)}, not labelled yet ${String(overall.unlabelled)}.`,
    ...section(
      "By level",
      score.byLevel.map((entry) => ({
        name: LEVEL_NAMES[entry.level],
        line: entry,
      })),
    ),
    ...section(
      "By corpus",
      score.byCorpus.map((entry) => ({ name: entry.corpus, line: entry })),
    ),
    ...section(
      "By check",
      score.byCheck.map((entry) => ({
        name: `${entry.name} (${entry.checkId})`,
        line: entry,
      })),
    ),
  ];
  return `${lines.join("\n")}\n`;
}

const CUTOFF_STEP = 5;
const CUTOFF_LIMIT = 95;

/**
 * What precision would be at each cut-off (0, 5, ... 95 hundredths) if flags
 * under it were hidden. Flags with no confidence are left out. Scores are
 * compared in whole hundredths, so 0.6 is never under 60.
 */
export function cutoffTable(file: LabelFile): CutoffLine[] {
  const lines: CutoffLine[] = [];
  for (let cutoff = 0; cutoff <= CUTOFF_LIMIT; cutoff += CUTOFF_STEP) {
    const shown = emptyTally();
    const hidden = emptyTally();
    for (const flag of file.flags) {
      if (flag.confidence === undefined) {
        continue;
      }
      add(Math.round(flag.confidence * 100) >= cutoff ? shown : hidden, flag);
    }
    lines.push({ cutoff, shown: toLine(shown), hidden: toLine(hidden) });
  }
  return lines;
}

function cutoffFigures(line: PrecisionLine): string {
  return `${String(line.right)} right, ${String(line.wrong)} wrong`;
}

function cutoffRow(line: CutoffLine): string {
  const score = (line.cutoff / 100).toFixed(2);
  const { shown, hidden } = line;
  const figure =
    shown.precision === undefined
      ? "no labels"
      : `${percent(shown.precision)} right`;
  return `  under ${score} hidden: ${String(total(shown))} shown, ${figure} (${cutoffFigures(shown)}); ${String(total(hidden))} hidden (${cutoffFigures(hidden)})`;
}

/** The cut-off table in plain English, ending with one newline. */
export function renderCutoffs(lines: readonly CutoffLine[]): string {
  return `${["If flags under a score were hidden", ...lines.map(cutoffRow)].join("\n")}\n`;
}
