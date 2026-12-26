// The messages between the extension and the side panel's page, and the checks
// made on each one as it arrives. Nothing is imported here, because both sides
// use it.

/** One labelled line of a flag, such as "You wrote" and the words. */
export interface PanelRow {
  readonly label: string;
  readonly text: string;
}

/** A flag as the panel lists it. All of it can hold words from the page or the repo. */
export interface PanelFlag {
  readonly name: string;
  /** The level and the place, such as "Strong · line 8". */
  readonly about: string;
  readonly rows: readonly PanelRow[];
}

/** One place in the docs that follows the house style. */
export interface PanelExample {
  /** The file's name and line, such as "search.md:13". */
  readonly place: string;
  /** The file's folder, "" for the repo's root. */
  readonly folder: string;
  readonly text: string;
}

/** What the open flag shows below its rows. */
export interface PanelEvidence {
  /** The words on the button that fixes the flag; undefined when there is no fix. */
  readonly apply: string | undefined;
  /** The words on the button that dismisses the flag; undefined when it can't be. */
  readonly dismiss: string | undefined;
  /** The words on the button that chooses the team's term; undefined when there is none. */
  readonly choose: string | undefined;
  /** How many docs write it each way. Not shown when there are no rows. */
  readonly counts: {
    readonly heading: string;
    readonly rows: readonly PanelRow[];
  };
  readonly examples: {
    readonly heading: string;
    /** Shown when there are no lines (yet), such as "Finding examples...". */
    readonly note: string | undefined;
    readonly lines: readonly PanelExample[];
  };
}

/** Two words that may mean the same, as the panel shows them. */
export interface PanelPair {
  /** Such as "click, select". */
  readonly words: string;
  /** What Tulis saw, such as "3 sentences, 10 pages". */
  readonly about: string;
  /** The same sentence with each word. Only the question shows it. */
  readonly example: readonly string[];
}

/** The part below the flags: one question, and the list of all pairs. */
export interface PanelPairs {
  /** A new number for each time it is sent, so an old click can be told apart. */
  readonly set: number;
  readonly question: {
    readonly heading: string;
    /** The place in `pairs` of the one asked about; undefined asks nothing. */
    readonly pair: number | undefined;
  };
  /** The words that open and close the list. */
  readonly heading: string;
  readonly answers: {
    readonly yes: string;
    readonly no: string;
    /** Only the question has this one. */
    readonly later: string;
  };
  /** Nothing of the part is shown when there are none. */
  readonly pairs: readonly PanelPair[];
}

export type ToPanel =
  /** Shown in place of a list, when there is no result to list. */
  | { readonly kind: "message"; readonly text: string }
  | {
      readonly kind: "flags";
      /** A new number for each list sent, so an old click can be told apart. */
      readonly list: number;
      /** The page's file name. */
      readonly page: string;
      readonly summary: string;
      /** Smaller warnings about the page, one line each. */
      readonly notes: readonly string[];
      /** Set when there are more flags than the panel lists. */
      readonly note: string | undefined;
      /** The words on the button that reviews all fixes; undefined when there are none. */
      readonly review: string | undefined;
      readonly flags: readonly PanelFlag[];
      /** The flag at the cursor, by its place in the list. It is the open one. */
      readonly current: number | undefined;
    }
  /** Fills in the open flag. Sent again when something in it changed. */
  | {
      readonly kind: "evidence";
      readonly list: number;
      readonly index: number;
      readonly evidence: PanelEvidence;
    }
  | { readonly kind: "pairs"; readonly pairs: PanelPairs }
  /** The cursor moved, and the list did not change. */
  | {
      readonly kind: "current";
      readonly list: number;
      readonly current: number | undefined;
    };

export type FromPanel =
  /** The page has loaded and can take messages. Sent again each time it loads. */
  | { readonly kind: "ready" }
  /** The writer chose a flag. */
  | { readonly kind: "go"; readonly list: number; readonly index: number }
  /** The writer asked for a flag's fix. */
  | { readonly kind: "apply"; readonly list: number; readonly index: number }
  /** The writer asked to review all the page's fixes. */
  | { readonly kind: "review"; readonly list: number }
  /** The writer dismissed a flag. */
  | { readonly kind: "dismiss"; readonly list: number; readonly index: number }
  /** The writer asked to choose the term for a flag's words. */
  | { readonly kind: "choose"; readonly list: number; readonly index: number }
  /** The writer answered about a pair, in the question or in the list. */
  | {
      readonly kind: "answer";
      readonly set: number;
      readonly pair: number;
      readonly answer: "yes" | "no" | "later";
    }
  /** The writer chose one of a flag's examples. */
  | {
      readonly kind: "open";
      readonly list: number;
      readonly index: number;
      readonly example: number;
    };

/** The most flags the panel lists. */
export const MAX_PANEL_FLAGS = 1_000;
/** The most notes a list shows. */
const MAX_PANEL_NOTES = 20;
/** The most counts one flag shows. */
export const MAX_COUNT_ROWS = 5;
/** The most word pairs the panel lists. */
export const MAX_PANEL_PAIRS = 500;
/** The most example sentences one word pair has. */
export const MAX_PAIR_EXAMPLES = 2;
/** The most examples one flag shows. */
export const MAX_EXAMPLE_LINES = 5;

// The longest text a message may hold, and the most rows one flag may have.
const MAX_TEXT_LENGTH = 1_000;
const MAX_ROWS = 4;

function isText(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_TEXT_LENGTH;
}

/** The words on a button, which can't be nothing. */
function isWords(value: unknown): value is string {
  return isText(value) && value !== "";
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function parseRow(value: unknown): PanelRow | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("label" in value) ||
    !("text" in value)
  ) {
    return undefined;
  }
  const { label, text } = value;
  return isText(label) && isText(text) ? { label, text } : undefined;
}

/** Every item read, or undefined if the list or any item is wrong. */
function parseItems<T>(
  value: unknown,
  most: number,
  parse: (item: unknown) => T | undefined,
): T[] | undefined {
  if (!Array.isArray(value) || value.length > most) {
    return undefined;
  }
  const items: readonly unknown[] = value;
  const parsed: T[] = [];
  for (const item of items) {
    const result = parse(item);
    if (result === undefined) {
      return undefined;
    }
    parsed.push(result);
  }
  return parsed;
}

function parseFlag(value: unknown): PanelFlag | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("name" in value) ||
    !("about" in value) ||
    !("rows" in value)
  ) {
    return undefined;
  }
  const { name, about } = value;
  const rows = parseItems(value.rows, MAX_ROWS, parseRow);
  if (!isText(name) || !isText(about) || !rows || rows.length === 0) {
    return undefined;
  }
  return { name, about, rows };
}

function parseList(value: object): ToPanel | undefined {
  if (
    !("list" in value) ||
    !("page" in value) ||
    !("summary" in value) ||
    !("notes" in value) ||
    !("flags" in value)
  ) {
    return undefined;
  }
  const { list, page, summary } = value;
  // A key that holds undefined can be dropped on the way.
  const note = "note" in value ? value.note : undefined;
  const current = "current" in value ? value.current : undefined;
  const review = "review" in value ? value.review : undefined;
  const flags = parseItems(value.flags, MAX_PANEL_FLAGS, parseFlag);
  const notes = parseItems(value.notes, MAX_PANEL_NOTES, (line) =>
    isText(line) ? line : undefined,
  );
  if (!isCount(list) || !isText(page) || !isText(summary) || !flags) {
    return undefined;
  }
  if (!notes) {
    return undefined;
  }
  if (note !== undefined && !isText(note)) {
    return undefined;
  }
  if (current !== undefined && !(isCount(current) && current < flags.length)) {
    return undefined;
  }
  if (review !== undefined && !isWords(review)) {
    return undefined;
  }
  return {
    kind: "flags",
    list,
    page,
    summary,
    notes,
    note,
    review,
    flags,
    current,
  };
}

function parseExample(value: unknown): PanelExample | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("place" in value) ||
    !("folder" in value) ||
    !("text" in value)
  ) {
    return undefined;
  }
  const { place, folder, text } = value;
  return isText(place) && isText(folder) && isText(text)
    ? { place, folder, text }
    : undefined;
}

function parseCounts(value: unknown): PanelEvidence["counts"] | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("heading" in value) ||
    !("rows" in value)
  ) {
    return undefined;
  }
  const { heading } = value;
  const rows = parseItems(value.rows, MAX_COUNT_ROWS, parseRow);
  return isText(heading) && rows ? { heading, rows } : undefined;
}

function parseExamples(value: unknown): PanelEvidence["examples"] | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("heading" in value) ||
    !("lines" in value)
  ) {
    return undefined;
  }
  const { heading } = value;
  const note = "note" in value ? value.note : undefined;
  const lines = parseItems(value.lines, MAX_EXAMPLE_LINES, parseExample);
  if (!isText(heading) || !lines) {
    return undefined;
  }
  if (note !== undefined && !isText(note)) {
    return undefined;
  }
  return { heading, note, lines };
}

function parseEvidence(value: unknown): PanelEvidence | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("counts" in value) ||
    !("examples" in value)
  ) {
    return undefined;
  }
  const apply = "apply" in value ? value.apply : undefined;
  const counts = parseCounts(value.counts);
  const examples = parseExamples(value.examples);
  if (!counts || !examples) {
    return undefined;
  }
  const dismiss = "dismiss" in value ? value.dismiss : undefined;
  if (apply !== undefined && !isWords(apply)) {
    return undefined;
  }
  if (dismiss !== undefined && !isWords(dismiss)) {
    return undefined;
  }
  const choose = "choose" in value ? value.choose : undefined;
  if (choose !== undefined && !isWords(choose)) {
    return undefined;
  }
  return { apply, dismiss, choose, counts, examples };
}

function parseOpenFlag(value: object): ToPanel | undefined {
  if (!("list" in value) || !("index" in value) || !("evidence" in value)) {
    return undefined;
  }
  const { list, index } = value;
  const evidence = parseEvidence(value.evidence);
  return isCount(list) && isCount(index) && evidence
    ? { kind: "evidence", list, index, evidence }
    : undefined;
}

function parsePair(value: unknown): PanelPair | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("words" in value) ||
    !("about" in value) ||
    !("example" in value)
  ) {
    return undefined;
  }
  const { words, about } = value;
  const example = parseItems(value.example, MAX_PAIR_EXAMPLES, (line) =>
    isText(line) ? line : undefined,
  );
  return isText(words) && isText(about) && example
    ? { words, about, example }
    : undefined;
}

function parseQuestion(
  value: unknown,
  pairs: number,
): PanelPairs["question"] | undefined {
  if (typeof value !== "object" || value === null || !("heading" in value)) {
    return undefined;
  }
  const { heading } = value;
  const pair = "pair" in value ? value.pair : undefined;
  if (!isText(heading)) {
    return undefined;
  }
  if (pair !== undefined && !(isCount(pair) && pair < pairs)) {
    return undefined;
  }
  return { heading, pair };
}

function parseAnswerWords(value: unknown): PanelPairs["answers"] | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("yes" in value) ||
    !("no" in value) ||
    !("later" in value)
  ) {
    return undefined;
  }
  const { yes, no, later } = value;
  return isWords(yes) && isWords(no) && isWords(later)
    ? { yes, no, later }
    : undefined;
}

function parsePairs(value: unknown): ToPanel | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("set" in value) ||
    !("question" in value) ||
    !("heading" in value) ||
    !("answers" in value) ||
    !("pairs" in value)
  ) {
    return undefined;
  }
  const { set, heading } = value;
  const pairs = parseItems(value.pairs, MAX_PANEL_PAIRS, parsePair);
  if (!isCount(set) || !isText(heading) || !pairs) {
    return undefined;
  }
  const question = parseQuestion(value.question, pairs.length);
  const answers = parseAnswerWords(value.answers);
  return question && answers
    ? { kind: "pairs", pairs: { set, question, heading, answers, pairs } }
    : undefined;
}

function parseAnswer(value: object): FromPanel | undefined {
  if (!("set" in value) || !("pair" in value) || !("answer" in value)) {
    return undefined;
  }
  const { set, pair, answer } = value;
  if (!isCount(set) || !isCount(pair) || pair >= MAX_PANEL_PAIRS) {
    return undefined;
  }
  return answer === "yes" || answer === "no" || answer === "later"
    ? { kind: "answer", set, pair, answer }
    : undefined;
}

export function parseToPanel(value: unknown): ToPanel | undefined {
  if (typeof value !== "object" || value === null || !("kind" in value)) {
    return undefined;
  }
  if (value.kind === "flags") {
    return parseList(value);
  }
  if (value.kind === "evidence") {
    return parseOpenFlag(value);
  }
  if (value.kind === "pairs") {
    return "pairs" in value ? parsePairs(value.pairs) : undefined;
  }
  if (value.kind === "message") {
    return "text" in value && isText(value.text)
      ? { kind: "message", text: value.text }
      : undefined;
  }
  if (value.kind !== "current" || !("list" in value)) {
    return undefined;
  }
  const { list } = value;
  const current = "current" in value ? value.current : undefined;
  if (!isCount(list) || (current !== undefined && !isCount(current))) {
    return undefined;
  }
  return { kind: "current", list, current };
}

export function parseFromPanel(value: unknown): FromPanel | undefined {
  if (typeof value !== "object" || value === null || !("kind" in value)) {
    return undefined;
  }
  if (value.kind === "ready") {
    return { kind: "ready" };
  }
  if (value.kind === "answer") {
    return parseAnswer(value);
  }
  if (value.kind === "review") {
    return "list" in value && isCount(value.list)
      ? { kind: "review", list: value.list }
      : undefined;
  }
  if (!("list" in value) || !("index" in value)) {
    return undefined;
  }
  const { list, index } = value;
  if (!isCount(list) || !isCount(index)) {
    return undefined;
  }
  if (
    value.kind === "go" ||
    value.kind === "apply" ||
    value.kind === "dismiss" ||
    value.kind === "choose"
  ) {
    return { kind: value.kind, list, index };
  }
  if (value.kind !== "open" || !("example" in value)) {
    return undefined;
  }
  const { example } = value;
  return isCount(example) && example < MAX_EXAMPLE_LINES
    ? { kind: "open", list, index, example }
    : undefined;
}
