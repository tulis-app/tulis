import type {
  LabelFile,
  LabelledFlag,
  PrecisionLine,
  PrecisionScore,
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

/** Works out precision overall, per corpus and per check. Only `flags` count, never `retired`. */
export function scoreLabels(file: LabelFile): PrecisionScore {
  const overall = emptyTally();
  const corpora = new Map<string, Tally>();
  for (const corpus of file.corpora) {
    corpora.set(corpus.name, emptyTally());
  }
  const checks = new Map<string, { name: string; tally: Tally }>();
  for (const flag of file.flags) {
    add(overall, flag);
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

/** The score in plain English, ending with one newline. */
export function renderScore(score: PrecisionScore): string {
  const { overall } = score;
  const lines = [
    headline(overall),
    `Right ${String(overall.right)}, wrong ${String(overall.wrong)}, not sure ${String(overall.unsure)}, not labelled yet ${String(overall.unlabelled)}.`,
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
