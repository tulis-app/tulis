import type { DismissalTotals } from "../checker/confidence-model.js";
import type { WriterDecisions } from "./decisions-types.js";

/**
 * Adds up every writer's dismissals per check ID. Whoever made them, all
 * count, and the day of the latest one is ignored.
 *
 * The reader limits each count to 1,000,000 and reads at most 500 files of
 * 1,000 entries, so the largest possible total (5e14) is a safe integer and
 * needs no cap here. A `Map` keeps odd check IDs such as `__proto__` harmless.
 */
export function sumDismissals(
  writers: readonly WriterDecisions[],
): DismissalTotals {
  const totals = new Map<string, number>();
  for (const writer of writers) {
    for (const dismissal of writer.dismissals) {
      totals.set(
        dismissal.check,
        (totals.get(dismissal.check) ?? 0) + dismissal.count,
      );
    }
  }
  return totals;
}
