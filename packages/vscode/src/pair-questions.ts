// The word pairs below the flags: when they are asked for, which one is the
// question, and what happens with the writer's answers.
import { workspace, type TextDocument } from "vscode";
import type {
  AnswerToSave,
  PairsToFind,
  Stopped,
  Unsure,
} from "./engine-host.js";
import { tellAboutFile } from "./notices.js";
import {
  MAX_PANEL_PAIRS,
  type PanelPair,
  type PanelPairs,
} from "./panel/panel-messages.js";
import {
  PAIR_ANSWERS,
  PAIR_QUESTION_HEADING,
  answerProblem,
  answersSummary,
  pairAbout,
  pairExample,
  pairListHeading,
  pairWords,
} from "./team-text.js";
import type {
  AnswerOutcome,
  BuiltInGroup,
  PairsOutcome,
  WordPair,
} from "./worker/team-messages.js";

export interface PairPlace {
  readonly folder: string;
  /** Only a page that was checked. */
  readonly page: TextDocument | undefined;
}

export interface PairQuestions {
  /** What the panel is about now; undefined while the panel is hidden or has no folder. Called often. */
  show(place: PairPlace | undefined): void;
  /** The writer clicked Validate and got a result, so the page is looked at again. */
  validated(page: TextDocument): void;
  /** The folder was learned (again), so its pairs may have changed. */
  learned(folder: string): void;
  answer(
    set: number,
    pair: number,
    answer: "yes" | "no" | "later",
  ): Promise<void>;
  dispose(): void;
}

export interface PairQuestionsOptions {
  /** Undefined when Tulis was closed before it could be asked for. */
  readonly find: (
    wanted: PairsToFind,
  ) => Promise<PairsOutcome | Stopped | undefined>;
  readonly save: (
    wanted: AnswerToSave,
  ) => Promise<AnswerOutcome | Stopped | Unsure | undefined>;
  readonly send: (pairs: PanelPairs) => void;
  readonly relearn: (folder: string) => void;
  readonly tell: (message: string) => void;
}

/** A search for pairs that has not answered yet. */
interface Search {
  /** The page whose text was sent, by address. */
  readonly page: string | undefined;
  /** True once what it was asked about is forgotten. */
  stale: boolean;
}

/** What is known of one folder. Pairs and pages are held by their keys. */
interface Folder {
  pairs: readonly WordPair[];
  /** For each page looked at, the pairs it uses a word of, best first. */
  readonly onPage: Map<string, readonly string[]>;
  /** The pages that need no search, by address. */
  readonly pagesAsked: Set<string>;
  /** True once the folder's pairs need no search. */
  asked: boolean;
  search: Search | undefined;
  /** Answered yes or no, so no longer listed. */
  readonly answered: Set<string>;
  /** Put off, so never the question again. */
  readonly later: Set<string>;
  // The saves running, and what was saved since the last summary.
  saving: number;
  added: number;
  rejected: number;
  readonly switchedOff: Map<string, BuiltInGroup>;
  timer: ReturnType<typeof setTimeout> | undefined;
}

/** What the panel was last sent. */
interface Sent {
  readonly set: number;
  readonly folder: string;
  readonly pairs: readonly WordPair[];
  readonly question: number | undefined;
  /** Changes whenever something shown does. */
  readonly signature: string;
}

/** How long after the last saved answer the answers are summed up. */
const SUMMARY_PAUSE_MS = 3_000;
const MAX_TEXT_LENGTH = 1_000;

// With the words, because an ID can come to stand for another pair.
function keyOf({ id, words }: WordPair): string {
  return JSON.stringify([id, ...words]);
}

function cut(text: string): string {
  return text.slice(0, MAX_TEXT_LENGTH);
}

function panelPair(pair: WordPair): PanelPair {
  const example = pair.sentences?.example ?? [];
  return {
    words: cut(pairWords(pair.words)),
    about: cut(pairAbout(pair)),
    example: example.map((sentence) => cut(pairExample(sentence))),
  };
}

export function createPairQuestions(
  options: PairQuestionsOptions,
): PairQuestions {
  const folders = new Map<string, Folder>();
  let place: PairPlace | undefined;
  let sent: Sent | undefined;
  let nextSet = 1;
  /** The page whose question was answered, which gets no other one yet. */
  let quiet: string | undefined;
  let disposed = false;

  // A function, because it can change while a search or a save is awaited.
  function isDisposed(): boolean {
    return disposed;
  }

  function folderAt(path: string): Folder {
    let folder = folders.get(path);
    if (folder === undefined) {
      folder = {
        pairs: [],
        onPage: new Map(),
        pagesAsked: new Set(),
        asked: false,
        search: undefined,
        answered: new Set(),
        later: new Set(),
        saving: 0,
        added: 0,
        rejected: 0,
        switchedOff: new Map(),
        timer: undefined,
      };
      folders.set(path, folder);
    }
    return folder;
  }

  async function search(
    path: string,
    folder: Folder,
    page: TextDocument | undefined,
  ): Promise<void> {
    const address = page?.uri.toString();
    const running: Search = { page: address, stale: false };
    folder.search = running;
    let outcome: Awaited<ReturnType<PairQuestionsOptions["find"]>>;
    try {
      outcome = await options.find({
        folder: path,
        page: page && { file: page.uri.fsPath, text: page.getText() },
      });
    } catch {
      outcome = undefined;
    }
    folder.search = undefined;
    if (!running.stale) {
      // Also after a failure, so that it is not asked for again and again.
      folder.asked = true;
      if (address !== undefined) folder.pagesAsked.add(address);
      if (outcome?.kind === "found") {
        const { pairs, onPage } = outcome;
        folder.pairs = pairs;
        if (address !== undefined) {
          const used = onPage.flatMap((at) => pairs.slice(at, at + 1));
          folder.onPage.set(address, used.map(keyOf));
        }
      }
    }
    lookUp();
    update();
  }

  /** Searches for what the panel is about now, if that is still unknown. */
  function lookUp(): void {
    if (disposed || place === undefined) return;
    const folder = folderAt(place.folder);
    if (folder.search !== undefined) return;
    const page = place.page?.isClosed === false ? place.page : undefined;
    const known =
      page === undefined
        ? folder.asked
        : folder.pagesAsked.has(page.uri.toString());
    if (!known) void search(place.folder, folder, page);
  }

  function questionFor(
    folder: Folder,
    keys: readonly string[],
  ): number | undefined {
    const address = place?.page?.uri.toString();
    if (address === undefined || address === quiet) return undefined;
    for (const key of folder.onPage.get(address) ?? []) {
      const at = keys.indexOf(key);
      if (at !== -1 && !folder.later.has(key)) return at;
    }
    return undefined;
  }

  /** Sends the panel what it should show, if that changed. */
  function update(): void {
    if (disposed || place === undefined) return;
    const folder = folderAt(place.folder);
    const pairs = folder.pairs
      .filter((pair) => !folder.answered.has(keyOf(pair)))
      .slice(0, MAX_PANEL_PAIRS);
    if (pairs.length === 0 && (sent?.pairs.length ?? 0) === 0) return;
    const keys = pairs.map(keyOf);
    const question = questionFor(folder, keys);
    const shown = pairs.map(panelPair);
    const signature = JSON.stringify([place.folder, keys, question, shown]);
    if (sent?.signature === signature) return;
    const set = nextSet++;
    sent = { set, folder: place.folder, pairs, question, signature };
    options.send({
      set,
      question: { heading: PAIR_QUESTION_HEADING, pair: question },
      heading: pairListHeading(pairs.length),
      answers: PAIR_ANSWERS,
      pairs: shown,
    });
  }

  function sumUp(path: string, folder: Folder): void {
    folder.timer = undefined;
    const { added, rejected } = folder;
    const switchedOff = [...folder.switchedOff.values()];
    folder.added = 0;
    folder.rejected = 0;
    folder.switchedOff.clear();
    options.tell(answersSummary(added, rejected, switchedOff));
    if (added > 0) options.relearn(path);
  }

  /** Starts the wait for the summary, once no save is running. */
  function waitToSumUp(path: string, folder: Folder): void {
    if (folder.saving > 0 || folder.added + folder.rejected === 0) return;
    folder.timer = setTimeout(() => {
      sumUp(path, folder);
    }, SUMMARY_PAUSE_MS);
  }

  async function save(
    path: string,
    pair: WordPair,
    answer: "yes" | "no",
  ): Promise<void> {
    const folder = folderAt(path);
    const key = keyOf(pair);
    folder.answered.add(key);
    folder.saving += 1;
    clearTimeout(folder.timer);
    update();
    let outcome: Awaited<ReturnType<PairQuestionsOptions["save"]>>;
    try {
      outcome = await options.save({
        folder: path,
        pair: pair.id,
        words: pair.words,
        answer,
      });
    } catch {
      outcome = { kind: "failed", problem: "other", errorName: undefined };
    }
    folder.saving -= 1;
    if (isDisposed()) return;
    if (outcome?.kind === "saved") {
      if (answer === "yes") folder.added += 1;
      else folder.rejected += 1;
      for (const group of outcome.switchedOff) {
        folder.switchedOff.set(group.id, group);
      }
    } else {
      if (outcome?.kind !== "gone") folder.answered.delete(key);
      // Stopping has its own message, shown when it happened.
      if (outcome !== undefined && outcome.kind !== "stopped") {
        tellAboutFile(answerProblem(outcome), outcome, options.tell);
      }
      update();
    }
    waitToSumUp(path, folder);
  }

  const closing = workspace.onDidCloseTextDocument((page) => {
    const address = page.uri.toString();
    for (const folder of folders.values()) {
      folder.onPage.delete(address);
      folder.pagesAsked.delete(address);
      if (folder.search?.page === address) folder.search.stale = true;
    }
  });

  return {
    show(next) {
      if (disposed) return;
      place = next;
      if (next === undefined) {
        // The panel's page is thrown away, so the next one starts empty.
        sent = undefined;
        return;
      }
      const address = next.page?.uri.toString();
      if (address !== undefined && address !== quiet) quiet = undefined;
      lookUp();
      update();
    },
    validated(page) {
      if (disposed) return;
      const address = page.uri.toString();
      if (address !== quiet) quiet = undefined;
      for (const folder of folders.values()) {
        folder.pagesAsked.delete(address);
        if (folder.search?.page === address) folder.search.stale = true;
      }
      lookUp();
      update();
    },
    learned(path) {
      const folder = folders.get(path);
      // A folder that was never shown has nothing to forget.
      if (disposed || folder === undefined) return;
      folder.asked = false;
      folder.pagesAsked.clear();
      if (folder.search !== undefined) folder.search.stale = true;
      lookUp();
    },
    async answer(set, index, answer) {
      if (disposed || place === undefined || sent?.set !== set) return;
      const pair = sent.pairs[index];
      if (pair === undefined) return;
      const path = sent.folder;
      if (index === sent.question) quiet = place.page?.uri.toString();
      if (answer === "later") {
        folderAt(path).later.add(keyOf(pair));
        // The panel holds its buttons until it is sent the pairs again, also
        // when this changed nothing it shows.
        sent = { ...sent, signature: "" };
        update();
        return;
      }
      await save(path, pair, answer);
    },
    dispose() {
      disposed = true;
      closing.dispose();
      for (const folder of folders.values()) clearTimeout(folder.timer);
      folders.clear();
    },
  };
}
