// What the panel shows below its open flag: the counts and the button at once,
// and the examples once they are found. Also asks for those examples.
import { workspace, type TextDocument } from "vscode";
import type { EvidenceQuery, EvidenceSource } from "./evidence-source.js";
import type { PanelEvidence, PanelExample } from "./panel/panel-messages.js";
import { MAX_COUNT_ROWS, MAX_EXAMPLE_LINES } from "./panel/panel-messages.js";
import { canApply } from "./quick-fix.js";
import { CHOOSE_TERM_BUTTON, DISMISS_BUTTON } from "./team-text.js";
import {
  APPLY_FIX,
  COUNTS_HEADING,
  docCount,
  examplePlace,
  EXAMPLES_FAILED,
  EXAMPLES_HEADING,
  FINDING_EXAMPLES,
  NO_EXAMPLES,
} from "./validate-text.js";
import type {
  EvidenceExample,
  EvidenceSubject,
  PageFlag,
} from "./worker/messages.js";

/** The flag that is open in the panel, and where it is in the list. */
export interface OpenFlag {
  readonly list: number;
  readonly index: number;
  readonly page: TextDocument;
  readonly flag: PageFlag;
}

export interface OpenFlagEvidence {
  /** Called with what is open after each look at the page; none is undefined. */
  show(open: OpenFlag | undefined): void;
  /** What the panel was last sent for this flag. */
  sentFor(flag: PageFlag): PanelEvidence | undefined;
  /** The example with this number, as last sent. */
  example(number: number): EvidenceExample | undefined;
  dispose(): void;
}

type Answer = ReturnType<EvidenceSource["examples"]>;
type Found = Exclude<Answer, "finding">;

interface Sent {
  readonly key: string;
  readonly evidence: PanelEvidence;
  readonly examples: readonly EvidenceExample[];
}

/** How long a flag must stay open before its examples are looked for. */
const ASK_AFTER_MS = 150;

// The longest text the panel's page takes.
const MAX_TEXT_LENGTH = 1_000;

function cut(text: string): string {
  return text.slice(0, MAX_TEXT_LENGTH);
}

function exampleLine({
  name,
  folder,
  line,
  text,
}: EvidenceExample): PanelExample {
  const room = MAX_TEXT_LENGTH - examplePlace("", line).length;
  return {
    place: examplePlace(name.slice(0, room), line),
    folder: cut(folder),
    text: cut(text),
  };
}

function noteFor(answer: Answer): string | undefined {
  if (answer === "finding") return FINDING_EXAMPLES;
  if (answer === "failed") return EXAMPLES_FAILED;
  return answer.length === 0 ? NO_EXAMPLES : undefined;
}

/** True when two checks would look for the same thing. */
function sameSubject(first: EvidenceSubject, second: EvidenceSubject): boolean {
  if (first.kind === "template") {
    return second.kind === "template" && first.hash === second.hash;
  }
  return (
    second.kind === "value" &&
    first.dimension === second.dimension &&
    first.value === second.value &&
    first.docType === second.docType
  );
}

export function createOpenFlagEvidence(
  source: EvidenceSource,
  send: (list: number, index: number, evidence: PanelEvidence) => void,
): OpenFlagEvidence {
  let open: OpenFlag | undefined;
  let sent: Sent | undefined;
  /** The last answer shown, which stands in while a new check is asked. */
  let last:
    { address: string; subject: EvidenceSubject; answer: Found } | undefined;
  const known = new WeakMap<EvidenceSubject, Found>();
  /** The search that has not answered. Only one is ever asked for. */
  let pending: EvidenceQuery | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function answerFor({ page, flag }: OpenFlag): Answer {
    const subject = flag.evidence?.subject;
    if (subject === undefined) return [];
    const answer = known.get(subject);
    if (answer !== undefined) return answer;
    return last !== undefined &&
      last.address === page.uri.toString() &&
      sameSubject(last.subject, subject)
      ? last.answer
      : "finding";
  }

  /** Sends what the open flag should show, unless it shows that already. */
  function update(): void {
    if (open === undefined) return;
    const { list, index, page, flag } = open;
    const answer = answerFor(open);
    const examples =
      typeof answer === "string" ? [] : answer.slice(0, MAX_EXAMPLE_LINES);
    const counts = flag.evidence?.counts.slice(0, MAX_COUNT_ROWS) ?? [];
    const evidence: PanelEvidence = {
      apply: canApply(page, flag.fix) ? APPLY_FIX : undefined,
      dismiss: flag.dismiss === undefined ? undefined : DISMISS_BUTTON,
      choose: flag.term === undefined ? undefined : CHOOSE_TERM_BUTTON,
      counts: {
        heading: COUNTS_HEADING,
        rows: counts.map(({ text, docs }) => ({
          label: cut(text),
          text: docCount(docs),
        })),
      },
      examples: {
        heading: EXAMPLES_HEADING,
        note: noteFor(answer),
        lines: examples.map(exampleLine),
      },
    };
    const subject = flag.evidence?.subject;
    if (subject !== undefined && answer !== "finding") {
      last = { address: page.uri.toString(), subject, answer };
    }
    const key = JSON.stringify([list, index, evidence]);
    const same = sent?.key === key;
    // Kept even when nothing is sent: an example's doc may have a new ID.
    sent = { key, evidence, examples };
    if (!same) send(list, index, evidence);
  }

  /** The open flag's subject, when its examples still have to be asked for. */
  function wanted(): EvidenceSubject | undefined {
    const subject = open?.flag.evidence?.subject;
    return subject === undefined || known.has(subject) ? undefined : subject;
  }

  function stopTimer(): void {
    clearTimeout(timer);
    timer = undefined;
  }

  function ask(): void {
    stopTimer();
    const subject = wanted();
    // While a search runs, the next one waits for its answer.
    if (open === undefined || subject === undefined || pending !== undefined) {
      return;
    }
    const folder = workspace.getWorkspaceFolder(open.page.uri);
    if (folder === undefined) {
      known.set(subject, "failed");
      update();
      return;
    }
    const query = {
      folder: folder.uri.fsPath,
      file: open.page.uri.fsPath,
      subject,
    };
    const answer = source.examples(query);
    if (answer === "finding") {
      pending = query;
    } else {
      known.set(subject, answer);
      update();
    }
  }

  const changes = source.onDidChange(() => {
    if (pending === undefined) return;
    const answer = source.examples(pending);
    if (answer === "finding") return;
    known.set(pending.subject, answer);
    pending = undefined;
    update();
    // A flag opened during the search has waited long enough already.
    if (timer === undefined) ask();
  });

  return {
    show(next) {
      const before = open?.flag.evidence?.subject;
      open = next;
      if (next === undefined) {
        sent = undefined;
        stopTimer();
        return;
      }
      if (next.flag.evidence?.subject !== before) stopTimer();
      update();
      if (wanted() !== undefined) timer ??= setTimeout(ask, ASK_AFTER_MS);
    },
    sentFor(flag) {
      return open?.flag === flag ? sent?.evidence : undefined;
    },
    example(number) {
      return sent?.examples[number];
    },
    dispose() {
      stopTimer();
      open = undefined;
      sent = undefined;
      changes.dispose();
    },
  };
}
