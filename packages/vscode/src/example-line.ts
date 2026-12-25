// Finding in the writer's own copy of a doc a line that was found on the main
// branch. Nothing from VS Code is imported, so these are plain functions.

/** How many lines on each side tell equal lines apart. */
const NEIGHBOURS = 3;

/** How many of the lines around one line are the same as around the other. */
function agreement(
  own: readonly string[],
  at: number,
  main: readonly string[],
  line: number,
): number {
  let same = 0;
  for (let step = -NEIGHBOURS; step <= NEIGHBOURS; step += 1) {
    const theirs = main[line + step];
    if (step !== 0 && theirs !== undefined && own[at + step] === theirs) {
      same += 1;
    }
  }
  return same;
}

function trimmed(lines: readonly string[]): string[] {
  return lines.map((text) => text.trim());
}

/**
 * Where line `line` of `main` is in `own`, both counted from 0. Of several
 * equal lines, the one whose neighbours agree most wins, then the one nearest
 * to `line`, then the earlier one. Undefined when no line is equal, or there is
 * no line or only white space to look for.
 */
export function findExampleLine(
  own: readonly string[],
  main: readonly string[],
  line: number,
): number | undefined {
  const theirs = trimmed(main);
  const wanted = theirs[line];
  if (wanted === undefined || wanted === "") return undefined;
  const mine = trimmed(own);
  let best: number | undefined;
  let bestAgreement = -1;
  let bestDistance = Infinity;
  for (const [at, text] of mine.entries()) {
    if (text !== wanted) continue;
    const same = agreement(mine, at, theirs, line);
    const distance = Math.abs(at - line);
    if (
      same > bestAgreement ||
      (same === bestAgreement && distance < bestDistance)
    ) {
      best = at;
      bestAgreement = same;
      bestDistance = distance;
    }
  }
  return best;
}
