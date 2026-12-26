// The part below the flags: one question about two words that may mean the
// same, and the list of every pair that waits for an answer.

import type { FromPanel, PanelPair, PanelPairs } from "./panel-messages.js";

type Answer = Extract<FromPanel, { kind: "answer" }>["answer"];

/** The answer buttons of one pair, in the question or in the list. */
interface Choices {
  /** The pair's words, to know it again in a new message. */
  readonly words: string;
  readonly buttons: ReadonlyMap<Answer, HTMLButtonElement>;
}

/** The button that has the keyboard. */
interface Held {
  /** The pair's place in the list; undefined for the question. */
  readonly place: number | undefined;
  readonly words: string;
  readonly answer: Answer;
}

const HEADING_ID = "question-heading";
const WORDS_ID = "question-words";
const SUMMARY_ID = "pairs-summary";

function element<Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  className: string,
  text = "",
): HTMLElementTagNameMap[Tag] {
  const created = document.createElement(tag);
  created.className = className;
  created.textContent = text;
  return created;
}

/** What Tulis saw, when there is something to say. */
function seenLines({ about }: PanelPair): HTMLParagraphElement[] {
  return about === "" ? [] : [element("p", "seen", about)];
}

/**
 * Sets up the part inside `container` and returns what shows each message.
 * `lost` takes the keyboard when the part goes while it has it.
 */
export function createPairsPart(
  container: HTMLElement,
  post: (message: FromPanel) => void,
  lost: () => void,
): (pairs: PanelPairs) => void {
  const part = element("div", "pairs");
  // Kept for good, so the list stays open or closed as the writer left it.
  const details = element("details", "");
  const summary = element("summary", "");
  summary.setAttribute("id", SUMMARY_ID);
  details.append(summary);
  part.append(details);

  let question: { element: HTMLDivElement; choices: Choices } | undefined;
  let list: HTMLUListElement | undefined;
  let listed: readonly Choices[] = [];
  // Set from an answer until the next message, so it is not posted twice.
  let answered = false;

  function choices(
    set: number,
    pair: number,
    words: string,
    offered: readonly (readonly [Answer, string])[],
  ): { row: HTMLDivElement; choices: Choices } {
    const row = element("div", "answers");
    const buttons = new Map<Answer, HTMLButtonElement>();
    for (const [answer, text] of offered) {
      const button = element("button", "answer", text);
      button.type = "button";
      button.addEventListener("click", () => {
        if (!answered) {
          answered = true;
          post({ kind: "answer", set, pair, answer });
        }
      });
      buttons.set(answer, button);
      row.append(button);
    }
    return { row, choices: { words, buttons } };
  }

  function questionPart(
    { set, question: asked, answers }: PanelPairs,
    place: number,
    pair: PanelPair,
  ): { element: HTMLDivElement; choices: Choices } {
    const group = element("div", "question");
    group.setAttribute("role", "group");
    group.setAttribute("aria-labelledby", `${HEADING_ID} ${WORDS_ID}`);
    const heading = element("h2", "heading", asked.heading);
    heading.setAttribute("id", HEADING_ID);
    const words = element("p", "words", pair.words);
    words.setAttribute("id", WORDS_ID);
    const samples = pair.example
      .filter((line) => line !== "")
      .map((line) => element("p", "sample", line));
    const made = choices(set, place, pair.words, [
      ["yes", answers.yes],
      ["no", answers.no],
      ["later", answers.later],
    ]);
    group.append(heading, words, ...seenLines(pair), ...samples, made.row);
    return { element: group, choices: made.choices };
  }

  function listItem(
    { set, answers }: PanelPairs,
    place: number,
    pair: PanelPair,
  ): { item: HTMLLIElement; choices: Choices } {
    const made = choices(set, place, pair.words, [
      ["yes", answers.yes],
      ["no", answers.no],
    ]);
    // The words on the button alone would not say which pair it answers.
    for (const [answer, button] of made.choices.buttons) {
      const text = answer === "yes" ? answers.yes : answers.no;
      button.setAttribute("aria-label", `${text}: ${pair.words}`);
    }
    const item = element("li", "");
    item.append(
      element("p", "words", pair.words),
      ...seenLines(pair),
      made.row,
    );
    return { item, choices: made.choices };
  }

  function focused(): Held | undefined {
    if (!document.hasFocus()) {
      return undefined;
    }
    const active = document.activeElement;
    const find = (shown: Choices, place: number | undefined) => {
      for (const [answer, button] of shown.buttons) {
        if (button === active) {
          return { place, words: shown.words, answer };
        }
      }
      return undefined;
    };
    if (question !== undefined) {
      const found = find(question.choices, undefined);
      if (found !== undefined) {
        return found;
      }
    }
    for (const [place, shown] of listed.entries()) {
      const found = find(shown, place);
      if (found !== undefined) {
        return found;
      }
    }
    return undefined;
  }

  /** Where the keyboard goes after its button was drawn again. */
  function nextFocus({ place, words, answer }: Held): HTMLElement | undefined {
    if (place === undefined) {
      const asked = question?.choices;
      if (asked === undefined) {
        return summary;
      }
      return asked.buttons.get(asked.words === words ? answer : "yes");
    }
    // The same pair if it still waits, or else the one now in its place.
    const same = listed.find((shown) => shown.words === words);
    return (same ?? listed[place] ?? listed.at(-1))?.buttons.get(answer);
  }

  return (message) => {
    const { pairs, heading } = message;
    const held = focused();
    const onSummary = document.hasFocus() && document.activeElement === summary;
    const scrolled = window.scrollY;
    answered = false;

    question?.element.remove();
    question = undefined;
    list?.remove();
    list = undefined;
    listed = [];

    if (pairs.length === 0) {
      part.remove();
    } else {
      const place = message.question.pair;
      const asked = place === undefined ? undefined : pairs[place];
      if (place !== undefined && asked !== undefined) {
        question = questionPart(message, place, asked);
        details.before(question.element);
      }
      summary.textContent = heading;
      const items = pairs.map((pair, index) => listItem(message, index, pair));
      listed = items.map((entry) => entry.choices);
      list = element("ul", "pair-list");
      list.setAttribute("aria-labelledby", SUMMARY_ID);
      list.append(...items.map((entry) => entry.item));
      details.append(list);
      if (!container.contains(part)) {
        container.append(part);
      }
    }
    window.scrollTo(0, scrolled);
    if (pairs.length === 0) {
      if (held !== undefined || onSummary) {
        lost();
      }
    } else if (held !== undefined) {
      nextFocus(held)?.focus({ preventScroll: true });
    }
  };
}
