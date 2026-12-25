// Asks for the examples of a flag's house style, one search at a time, and
// keeps the answers for as long as the flags they belong to.
import type {
  EvidenceExample,
  EvidenceOutcome,
  EvidenceSubject,
} from "./worker/messages.js";

export interface EvidenceQuery {
  readonly folder: string;
  readonly file: string;
  readonly subject: EvidenceSubject;
}

export type FindEvidence = (
  request: EvidenceQuery,
) => Promise<EvidenceOutcome | { readonly kind: "stopped" } | undefined>;

export interface EvidenceSource {
  /** Never waits: "finding" until the answer is in. */
  examples(
    request: EvidenceQuery,
  ): readonly EvidenceExample[] | "finding" | "failed";
  /** Called each time an answer comes in. */
  onDidChange(listener: () => void): { dispose(): void };
}

type Answer = readonly EvidenceExample[] | "failed";

export function createEvidenceSource(find: FindEvidence): EvidenceSource {
  // By the subject itself: a new check makes new ones, so it never gets an
  // old answer, and a flag that only moved keeps its own.
  const answers = new WeakMap<EvidenceSubject, Answer>();
  const listeners = new Set<() => void>();
  let running: EvidenceSubject | undefined;
  let waiting: EvidenceQuery | undefined;

  function finish(subject: EvidenceSubject, answer: Answer): void {
    answers.set(subject, answer);
    running = undefined;
    const next = waiting;
    waiting = undefined;
    // Before the listeners, so that what they ask for waits its turn.
    if (next !== undefined && !answers.has(next.subject)) search(next);
    for (const listener of [...listeners]) listener();
  }

  function search(request: EvidenceQuery): void {
    running = request.subject;
    void new Promise<Awaited<ReturnType<FindEvidence>>>((resolve) => {
      resolve(find(request));
    })
      .then(
        (outcome): Answer =>
          outcome?.kind === "found" ? outcome.examples : "failed",
        (): Answer => "failed",
      )
      .then((answer) => {
        finish(request.subject, answer);
      });
  }

  return {
    examples(request) {
      const known = answers.get(request.subject);
      if (known !== undefined) return known;
      if (running === undefined) search(request);
      // Only the last one asked for waits.
      else waiting = running === request.subject ? undefined : request;
      return "finding";
    },
    onDidChange(listener) {
      listeners.add(listener);
      return {
        dispose: () => {
          listeners.delete(listener);
        },
      };
    },
  };
}
