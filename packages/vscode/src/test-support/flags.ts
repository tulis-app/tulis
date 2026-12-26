import type { PageFlag } from "../worker/messages.js";

/** A flag for tests: "login" at the top of the page, with no fix, unless told otherwise. */
export function makeFlag(parts: Partial<PageFlag> = {}): PageFlag {
  return {
    level: "strong",
    start: { line: 0, character: 0 },
    end: { line: 0, character: 5 },
    details: {
      name: "Wording: Login (verb)",
      youWrote: '"login"',
      target: { kind: "house-style", text: '"log in"' },
      usedIn: "5 of 5 docs",
    },
    fix: { kind: "none" },
    term: undefined,
    evidence: {
      subject: {
        kind: "value",
        dimension: "term.login.verb",
        value: "log in",
        docType: undefined,
      },
      counts: [
        { text: '"log in"', docs: 5 },
        { text: '"login"', docs: 0 },
      ],
    },
    dismiss: "term.login.verb",
    ...parts,
  };
}
