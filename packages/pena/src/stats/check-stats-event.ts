/** Turns checked pages into the event the local stats count. */

import { TEMPLATE_REWRITE_CHECK } from "../checker/check-model.js";
import type { PageCheck } from "../checker/check-page.js";
import type { Confidence } from "../checker/confidence-model.js";
import type { StatsEvent } from "./stats-model.js";

/** "strong" or "hint"; a hidden flag is never shown, so it is never asked about. */
export function shownLevel(confidence: Confidence): "strong" | "hint" {
  return confidence.level === "strong" ? "strong" : "hint";
}

/** The shown flags of each checked page, for the local stats. */
export function checkStatsEvent(
  pages: readonly Pick<
    Extract<PageCheck, { kind: "checked" }>,
    "outcome" | "rewrites"
  >[],
): StatsEvent {
  return {
    kind: "check",
    // Only check names and levels: nothing from a page's text or path.
    pages: pages.map(({ outcome, rewrites }) => [
      ...outcome.flags.map((flag) => ({
        check: flag.verdict.dimension,
        level: shownLevel(flag.confidence),
      })),
      ...rewrites.map((rewrite) => ({
        check: TEMPLATE_REWRITE_CHECK,
        level: shownLevel(rewrite.confidence),
      })),
    ]),
  };
}
