// Lists the flags shown on each page in VS Code's Problems panel, when the
// setting asks for it. The list follows the highlights.
import {
  Diagnostic,
  DiagnosticSeverity,
  languages,
  Range,
  workspace,
  type DiagnosticCollection,
  type TextDocument,
} from "vscode";
import type { Highlights } from "./highlights.js";
import { LEVEL_NAMES, UNSAFE } from "./validate-text.js";
import type { PageFlag } from "./worker/messages.js";

/** The most diagnostics one page gets. */
const MAX_PROBLEMS = 1_000;

const SOURCE = "Tulis";
/** A check's name starts with this for a word, which the list leaves out. */
const WORDING = /^Wording: /;

function quoted(text: string): string {
  return text.startsWith('"') ? text : `"${text}"`;
}

/** 'Strong: Login (verb). You wrote "login", house style "log in".' */
export function problemText({ level, details }: PageFlag): string {
  const { name, youWrote, target } = details;
  const said =
    target.kind === "suggestion"
      ? `You wrote ${quoted(youWrote)}, suggestion ${quoted(target.text)}.`
      : `You wrote ${youWrote}, house style ${target.text}.`;
  const text = `${LEVEL_NAMES[level]}: ${name.replace(WORDING, "")}. ${said}`;
  return text.replace(UNSAFE, " ");
}

function problem(flag: PageFlag): Diagnostic {
  const { start, end } = flag;
  const found = new Diagnostic(
    new Range(start.line, start.character, end.line, end.character),
    problemText(flag),
    // VS Code's "next problem" skips the lowest level, so all use this one.
    DiagnosticSeverity.Information,
  );
  found.source = SOURCE;
  return found;
}

export interface Problems {
  /** Adds or removes the whole list, as the setting now says. */
  readonly refresh: () => void;
  readonly dispose: () => void;
}

export function createProblems(
  highlights: Highlights,
  wanted: () => boolean,
): Problems {
  /** Only while the setting is on, so that nothing is done while it is off. */
  let listed: DiagnosticCollection | undefined;

  function show(
    page: TextDocument,
    flags: readonly PageFlag[] | undefined,
  ): void {
    if (listed === undefined) return;
    if (flags === undefined || flags.length === 0) {
      listed.delete(page.uri);
    } else {
      listed.set(page.uri, flags.slice(0, MAX_PROBLEMS).map(problem));
    }
  }

  function refresh(): void {
    if (!wanted()) {
      listed?.dispose();
      listed = undefined;
    } else if (listed === undefined) {
      listed = languages.createDiagnosticCollection(SOURCE);
      for (const page of workspace.textDocuments) {
        show(page, highlights.flags(page));
      }
    }
  }

  const subscription = highlights.onDidShow(show);
  refresh();

  return {
    refresh,
    dispose() {
      subscription.dispose();
      listed?.dispose();
      listed = undefined;
    },
  };
}
