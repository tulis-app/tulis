// Holds back most of the thousands of progress calls of one indexing, so the
// editor is told only a few times a second. Runs in the worker.

export interface Progress {
  readonly done: number;
  readonly total: number;
}

/** About four a second. */
const PAUSE_MS = 250;

/**
 * Passes on the first call at once, then at most one each pause, and always the
 * last. A first call that is already done means the saved index was used, and
 * then there is nothing to tell.
 */
export function throttleProgress(
  send: (progress: Progress) => void,
): (progress: Progress) => void {
  let started = false;
  let nothingToTell = false;
  let sentAt = 0;
  return ({ done, total }) => {
    const first = !started;
    started = true;
    if (first) nothingToTell = done === total;
    if (nothingToTell) return;
    const now = performance.now();
    if (!first && done < total && now - sentAt < PAUSE_MS) return;
    sentAt = now;
    send({ done, total });
  };
}
