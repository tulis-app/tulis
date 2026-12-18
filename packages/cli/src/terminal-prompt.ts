import { createInterface, type Interface } from "node:readline/promises";
import type { CliPrompt } from "./cli-io.js";

type Input = NodeJS.ReadableStream & { readonly isTTY?: boolean };
type Output = NodeJS.WritableStream & { readonly isTTY?: boolean };

/**
 * Questions on the terminal. The line reader is made on the first question,
 * so a command that never asks does not hold stdin open.
 */
export function createTerminalPrompt(input: Input, output: Output): CliPrompt {
  let reader: Interface | undefined;
  let finished = false;

  function open(): Interface {
    reader ??= createInterface({
      input,
      output,
      terminal: output.isTTY === true,
    });
    return reader;
  }

  return {
    interactive: input.isTTY === true && output.isTTY === true,

    async ask(question) {
      if (finished) return undefined;
      const lines = open();
      const stop = new AbortController();
      const onInterrupt = (): void => {
        stop.abort();
      };
      let onClose: (() => void) | undefined;
      // Input that ends leaves a pending question unanswered, so wait for the close too.
      const closed = new Promise<undefined>((resolve) => {
        onClose = () => {
          resolve(undefined);
        };
        lines.once("close", onClose);
      });
      lines.once("SIGINT", onInterrupt);
      try {
        return await Promise.race([
          lines.question(question, { signal: stop.signal }),
          closed,
        ]);
      } catch {
        // Ctrl+C aborts the question.
        return undefined;
      } finally {
        lines.off("SIGINT", onInterrupt);
        if (onClose !== undefined) lines.off("close", onClose);
      }
    },

    close() {
      finished = true;
      reader?.close();
      reader = undefined;
    },
  };
}
