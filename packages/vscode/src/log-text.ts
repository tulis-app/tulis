// The words Tulis writes to its log about each folder. Nothing here comes
// from the engine's error messages, which can hold text from a repo.
import type { IndexOutcome } from "./worker/messages.js";

export const PAUSED_LINE = "Paused until you trust this folder.";
export const RESTART_LINE = "The background worker stopped. Starting it again.";
export const STOPPED_LINE =
  "The background worker stopped again. Tulis is off until you reload the window.";

export interface LogLine {
  readonly level: "info" | "warn";
  readonly text: string;
}

const MAX_NAME_LENGTH = 100;
// Control characters and the two Unicode line and paragraph separators.
const BREAKS = /[\p{Cc}\p{Zl}\p{Zp}]+/gu;
// Characters that change the direction text is shown in.
const BIDI = /\p{Bidi_Control}/gu;

/** A folder's name as one short line that reads the way it is written. */
export function folderName(name: string): string {
  const clean = name.replace(BREAKS, " ").replace(BIDI, "");
  // By code point, so that a cut never leaves half of a character.
  return Array.from(clean).slice(0, MAX_NAME_LENGTH).join("");
}

function learned(docs: number, ms: number): string {
  const count = docs.toLocaleString("en-US");
  const noun = docs === 1 ? "doc" : "docs";
  return `learned from ${count} ${noun} in ${(ms / 1000).toFixed(1)} s.`;
}

function failure(outcome: Extract<IndexOutcome, { kind: "failed" }>): LogLine {
  switch (outcome.problem) {
    case "not-a-repo":
      return {
        level: "info",
        text: "not a git repo, so there are no docs to learn from.",
      };
    case "no-git":
      return {
        level: "warn",
        text: "Tulis needs Git 2.25 or later and couldn't use one.",
      };
    case "folder-gone":
      return { level: "warn", text: "the folder was moved or deleted." };
    case "no-branches":
      return { level: "warn", text: "no branches yet." };
    case "no-prod-branch":
      return { level: "warn", text: "couldn't find the main branch." };
    case "team-file":
      return {
        level: "warn",
        text: 'a file in .tulis needs fixing. Run "tulis index" in a terminal to see what\'s wrong.',
      };
    case "other": {
      const name =
        outcome.errorName === undefined ? "" : ` (${outcome.errorName})`;
      return {
        level: "warn",
        text: `couldn't learn from this folder${name}.`,
      };
    }
  }
}

export function outcomeLine(name: string, outcome: IndexOutcome): LogLine {
  const { level, text } =
    outcome.kind === "indexed"
      ? { level: "info" as const, text: learned(outcome.docs, outcome.ms) }
      : failure(outcome);
  return { level, text: `${folderName(name)}: ${text}` };
}
