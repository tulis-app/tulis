import { styleText } from "node:util";
import type { CliStream } from "./cli-io.js";

/** Paints text that is already safe for a terminal. Calls are never nested. */
// Nothing here cleans text: pass repo, doc and command line text through toSafeText first.
export interface Style {
  /** Page names, check names, "Strong". */
  readonly bold: (text: string) => string;
  /** Labels, examples, notes. */
  readonly dim: (text: string) => string;
  /** The house style, and commands to copy. Cyan. */
  readonly accent: (text: string) => string;
  /** A line a fix adds. Green. */
  readonly added: (text: string) => string;
  /** A line a fix removes. Red. */
  readonly removed: (text: string) => string;
}

function unchanged(text: string): string {
  return text;
}

/** Gives every text back unchanged. */
export const PLAIN_STYLE: Style = {
  bold: unchanged,
  dim: unchanged,
  accent: unchanged,
  added: unchanged,
  removed: unchanged,
};

function painter(
  format: "bold" | "dim" | "cyan" | "green" | "red",
): (text: string) => string {
  // usesColour decides about colour, so styleText must not check the stream.
  return (text) =>
    text === "" ? "" : styleText(format, text, { validateStream: false });
}

const COLOUR_STYLE: Style = {
  bold: painter("bold"),
  dim: painter("dim"),
  accent: painter("cyan"),
  added: painter("green"),
  removed: painter("red"),
};

/** Whether text written to this stream gets colour. */
export function usesColour(stream: CliStream, env: NodeJS.ProcessEnv): boolean {
  return (
    stream.isTTY === true &&
    (env.NO_COLOR ?? "") === "" &&
    (env.CI ?? "") === "" &&
    env.GITHUB_ACTIONS !== "true" &&
    env.TERM !== "dumb"
  );
}

/** The style for one stream. */
export function styleFor(stream: CliStream, env: NodeJS.ProcessEnv): Style {
  return usesColour(stream, env) ? COLOUR_STYLE : PLAIN_STYLE;
}
