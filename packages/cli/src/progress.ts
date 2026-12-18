import type { IndexProgress } from "@tulis/pena";
import type { CliStream } from "./cli-io.js";
import { historyStatusMessage, progressMessage } from "./messages.js";

const MIN_WRITE_GAP_MS = 100;
const CLEAR_LINE = "\u001b[K";

export interface Progress {
  /** Shows the count on one line that is rewritten in place. */
  report(progress: IndexProgress): void;
  /** Clears the line if anything was written. Safe to call more than once. */
  done(): void;
}

/** Progress for a terminal. Writes nothing when the stream is not a TTY. */
export function createProgress(
  stream: CliStream,
  clock: () => number = () => performance.now(),
): Progress {
  if (stream.isTTY !== true) {
    return { report: () => undefined, done: () => undefined };
  }
  let written = false;
  let lastWriteAt = 0;
  return {
    report(progress) {
      const at = clock();
      const isFinal = progress.done >= progress.total;
      if (written && !isFinal && at - lastWriteAt < MIN_WRITE_GAP_MS) {
        return;
      }
      stream.write(`\r${progressMessage(progress)}${CLEAR_LINE}`);
      written = true;
      lastWriteAt = at;
    },
    done() {
      if (written) {
        stream.write(`\r${CLEAR_LINE}`);
        written = false;
      }
    },
  };
}

/**
 * Shows the history line on a terminal and returns a function that clears it.
 * Writes nothing when the stream is not a TTY.
 */
export function showHistoryStatus(stream: CliStream): () => void {
  if (stream.isTTY !== true) {
    return () => undefined;
  }
  stream.write(`\r${historyStatusMessage()}${CLEAR_LINE}`);
  return () => {
    stream.write(`\r${CLEAR_LINE}`);
  };
}
