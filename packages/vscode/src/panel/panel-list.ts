// Draws what the extension sends: the page's name, a summary and its flags.
// Every word goes into the page as text, never as markup.

import { createEvidencePart, type EvidencePart } from "./panel-evidence.js";
import type { FromPanel, PanelFlag, ToPanel } from "./panel-messages.js";
import { createPairsPart } from "./panel-pairs.js";

type FlagList = Extract<ToPanel, { kind: "flags" }>;
type FlagEvidence = Extract<ToPanel, { kind: "evidence" }>;

/** The list on show. */
interface Shown {
  readonly list: number;
  readonly page: string;
  readonly flags: readonly PanelFlag[];
  readonly items: readonly HTMLLIElement[];
  readonly buttons: readonly HTMLButtonElement[];
  current: number | undefined;
}

/** The evidence on show, below the flag at the cursor. */
interface Open {
  readonly part: EvidencePart;
  /** The flag's place in the list. */
  readonly index: number;
  /** The flag's name and rows, to know it again in a new list. */
  readonly flag: string;
}

const PART_ID = "evidence";
/** How long after a click on Review all fixes another one is ignored. */
const REVIEW_HOLD_MS = 1_000;
const nameId = (index: number) => `flag-name-${String(index)}`;
const sameAs = (flag: PanelFlag) => JSON.stringify([flag.name, flag.rows]);

function textElement<Tag extends "h2" | "p" | "span">(
  tag: Tag,
  className: string,
  text: string,
): HTMLElementTagNameMap[Tag] {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

function flagButton(flag: PanelFlag, index: number): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "flag";
  const name = textElement("span", "name", flag.name);
  name.setAttribute("id", nameId(index));
  // The spaces keep the words apart when the button is read out.
  button.append(name, " ", textElement("span", "about", flag.about));
  for (const row of flag.rows) {
    const line = textElement("span", "row", "");
    line.append(
      textElement("span", "label", row.label),
      ": ",
      textElement("span", "text", row.text),
    );
    button.append(" ", line);
  }
  return button;
}

/** Makes one button the only one that the Tab key stops at. */
function setTabStop(
  buttons: readonly HTMLButtonElement[],
  index: number,
): void {
  buttons.forEach((button, place) => {
    button.tabIndex = place === index ? 0 : -1;
  });
}

function markCurrent(
  buttons: readonly HTMLButtonElement[],
  current: number | undefined,
): void {
  buttons.forEach((button, place) => {
    button.setAttribute("aria-expanded", String(place === current));
    if (place === current) {
      button.setAttribute("aria-current", "true");
    } else {
      button.removeAttribute("aria-current");
    }
  });
}

function scrollIfHidden(button: HTMLButtonElement | undefined): void {
  if (button === undefined) {
    return;
  }
  const { top, bottom } = button.getBoundingClientRect();
  if (top < 0 || bottom > window.innerHeight) {
    button.scrollIntoView({ block: "nearest" });
  }
}

/** The place an arrow, Home or End key leads to. */
function keyTarget(
  key: string,
  index: number,
  count: number,
): number | undefined {
  switch (key) {
    case "ArrowUp":
      return Math.max(index - 1, 0);
    case "ArrowDown":
      return Math.min(index + 1, count - 1);
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return undefined;
  }
}

/**
 * The place in `flags` of the listed flag that is `flag`. `keys` holds what
 * `sameAs` gives for each of them, worked out once. Of several alike,
 * the one on the same line, and then the nearest.
 */
function placeOf(
  flag: PanelFlag,
  around: number,
  flags: readonly PanelFlag[],
  keys: readonly string[],
): number | undefined {
  const wanted = sameAs(flag);
  let best: number | undefined;
  let score = Infinity;
  flags.forEach((listed, place) => {
    if (keys[place] !== wanted) {
      return;
    }
    const moved = listed.about === flag.about ? 0 : flags.length + 1;
    const distance = moved + Math.abs(place - around);
    if (distance < score) {
      best = place;
      score = distance;
    }
  });
  return best;
}

/**
 * Where the keyboard goes from the flag at `held` in the old list: that flag,
 * or else the one now after the last listed flag that came before it. That is
 * the next one, or the one before when none follows.
 */
function nearestPlace(
  old: readonly PanelFlag[],
  held: number,
  flags: readonly PanelFlag[],
): number | undefined {
  const keys = flags.map(sameAs);
  for (let place = held; place >= 0; place -= 1) {
    const flag = old[place];
    const found =
      flag === undefined ? undefined : placeOf(flag, place, flags, keys);
    if (found !== undefined) {
      const next = place === held ? found : found + 1;
      return Math.min(next, flags.length - 1);
    }
  }
  return flags.length === 0 ? undefined : 0;
}

function noteList(lines: readonly string[]): HTMLUListElement {
  const list = document.createElement("ul");
  list.setAttribute("aria-label", "Notes");
  list.className = "notes";
  for (const line of lines) {
    const item = document.createElement("li");
    item.textContent = line;
    list.append(item);
  }
  return list;
}

/** Sets up the panel inside `root` and returns what shows each message. */
export function createPanelList(
  root: HTMLElement,
  post: (message: FromPanel) => void,
): (message: ToPanel) => void {
  const heading = textElement("h2", "page", "");
  // Stays in the page from the start, so screen readers announce its changes.
  const status = textElement("p", "status", "");
  status.setAttribute("role", "status");
  // It takes the keyboard when there is no flag left to take it.
  status.tabIndex = -1;
  // Out of sight, and there for the page's whole life, so that what is written
  // to it is read out.
  const spoken = textElement("p", "spoken", "");
  spoken.setAttribute("role", "status");
  let reviewHeld = false;
  const note = textElement("p", "note", "");
  let notes: HTMLUListElement | undefined;
  let list: HTMLUListElement | undefined;
  let shown: Shown | undefined;
  let open: Open | undefined;
  /** The button that reviews all fixes, and the box it sits in. */
  let review:
    | { readonly box: HTMLDivElement; readonly button: HTMLButtonElement }
    | undefined;
  // A container each, so that new flags never rebuild the word pairs.
  const flagsArea = document.createElement("div");
  const pairsArea = document.createElement("div");
  const pairs = createPairsPart(pairsArea, post, () => {
    // The last flag is the one nearest to the word pairs.
    (shown?.buttons.at(-1) ?? review?.button ?? status).focus();
  });
  flagsArea.append(status);
  root.append(flagsArea, pairsArea, spoken);
  root.addEventListener("keydown", (event) => {
    // A key held down would click again and again, also on whatever button the
    // keyboard has moved to since.
    if (event.repeat && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
    }
  });

  /**
   * Has words read out, but only to a writer who is in the panel: never while
   * they type in the page. An empty text takes the words away.
   */
  function say(words: string): void {
    const text = document.hasFocus() ? words : "";
    // Writing the same words again would have them read again.
    if (spoken.textContent !== words && spoken.textContent !== text) {
      spoken.textContent = text;
    }
  }

  function setStatus(text: string): void {
    // Writing the same words again would have them announced again.
    if (status.textContent !== text) {
      status.textContent = text;
    }
  }

  /** The place of the button that has the keyboard, or -1. */
  function focusedIndex(): number {
    if (shown === undefined || !document.hasFocus()) {
      return -1;
    }
    return shown.buttons.findIndex(
      (button) => button === document.activeElement,
    );
  }

  function hasKeyboard(element: HTMLElement | undefined): boolean {
    return document.hasFocus() && document.activeElement === element;
  }

  function reviewButton(list: number, words: string) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "fix";
    button.textContent = words;
    // A second preview would have VS Code ask about the first. No new look,
    // and the keyboard stays.
    button.addEventListener("click", () => {
      if (reviewHeld) {
        return;
      }
      reviewHeld = true;
      setTimeout(() => {
        reviewHeld = false;
      }, REVIEW_HOLD_MS);
      post({ kind: "review", list });
    });
    const box = document.createElement("div");
    box.className = "review";
    box.append(button);
    return { box, button };
  }

  function clear(): void {
    heading.remove();
    note.remove();
    notes?.remove();
    notes = undefined;
    review?.box.remove();
    review = undefined;
    list?.remove();
    list = undefined;
    shown = undefined;
    open = undefined;
  }

  /** Puts the evidence below its flag's button. */
  function attach(
    { items, buttons }: Pick<Shown, "items" | "buttons">,
    { part, index }: Open,
  ): void {
    part.element.setAttribute("aria-labelledby", nameId(index));
    items[index]?.append(part.element);
    buttons[index]?.setAttribute("aria-controls", PART_ID);
  }

  /** Takes the evidence away. The keyboard, if it was there, goes to the flag. */
  function close(): void {
    if (shown === undefined || open === undefined) {
      return;
    }
    const button = shown.buttons[open.index];
    const hadKeyboard = open.part.focused() !== undefined;
    open.part.element.remove();
    button?.removeAttribute("aria-controls");
    open = undefined;
    say("");
    if (hadKeyboard) {
      button?.focus({ preventScroll: true });
    }
  }

  function listItem(
    message: FlagList,
    buttons: HTMLButtonElement[],
    flag: PanelFlag,
  ): HTMLLIElement {
    const index = buttons.length;
    const button = flagButton(flag, index);
    buttons.push(button);
    button.addEventListener("click", () => {
      post({ kind: "go", list: message.list, index });
    });
    button.addEventListener("focus", () => {
      setTabStop(buttons, index);
    });
    button.addEventListener("keydown", (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
        return;
      }
      const target = keyTarget(event.key, index, buttons.length);
      if (target !== undefined) {
        event.preventDefault();
        buttons[target]?.focus();
      }
    });
    const item = document.createElement("li");
    item.append(button);
    return item;
  }

  function showList(message: FlagList): void {
    const previous = shown;
    const samePage = previous?.page === message.page;
    const { current } = message;
    const before = open;
    const inPart = before?.part.focused();
    const flag = current === undefined ? undefined : message.flags[current];
    // The same flag is still open, so its evidence stays until it is sent
    // again. That keeps the page from jumping.
    const kept =
      samePage &&
      current !== undefined &&
      flag !== undefined &&
      before?.flag === sameAs(flag)
        ? { ...before, index: current }
        : undefined;
    // A flag whose evidence goes away gets the keyboard that was in it.
    const held: number =
      inPart !== undefined && kept === undefined
        ? (before?.index ?? -1)
        : focusedIndex();
    const scrolled = samePage ? window.scrollY : 0;
    const onReview = review !== undefined && hasKeyboard(review.button);
    const items: HTMLLIElement[] = [];
    const buttons: HTMLButtonElement[] = [];

    clear();
    heading.textContent = message.page;
    status.before(heading);
    setStatus(message.summary);
    if (message.notes.length > 0) {
      notes = noteList(message.notes);
      flagsArea.append(notes);
    }
    if (message.note !== undefined) {
      note.textContent = message.note;
      flagsArea.append(note);
    }
    if (message.review !== undefined) {
      review = reviewButton(message.list, message.review);
      flagsArea.append(review.box);
    }
    if (message.flags.length > 0) {
      list = document.createElement("ul");
      list.setAttribute("aria-label", "Flags");
      list.className = "flags";
      for (const listed of message.flags) {
        const item = listItem(message, buttons, listed);
        items.push(item);
        list.append(item);
      }
      flagsArea.append(list);
    }
    shown = {
      list: message.list,
      page: message.page,
      flags: message.flags,
      items,
      buttons,
      current,
    };
    if (kept !== undefined) {
      open = kept;
      // Its buttons would post for the old list.
      kept.part.hold();
      attach(shown, kept);
    }

    if (kept === undefined) {
      say("");
    }

    // The flag that had the keyboard, or the one nearest to it.
    const nearest =
      held === -1
        ? undefined
        : samePage
          ? nearestPlace(previous.flags, held, message.flags)
          : Math.min(held, buttons.length - 1);
    const tabStop = nearest ?? current ?? 0;
    markCurrent(buttons, current);
    setTabStop(buttons, tabStop);
    window.scrollTo(0, scrolled);
    if (onReview) {
      // With the button gone, the keyboard stays in the list.
      const next = review?.button ?? buttons[tabStop] ?? status;
      next.focus({ preventScroll: true });
    } else if (held !== -1) {
      (buttons[tabStop] ?? status).focus({ preventScroll: samePage });
    } else if (inPart !== undefined) {
      kept?.part.focus(inPart);
    } else if (
      current !== undefined &&
      (!samePage || previous.current !== current)
    ) {
      scrollIfHidden(buttons[current]);
    }
  }

  function moveCurrent(listNumber: number, place: number | undefined): void {
    if (shown?.list !== listNumber) {
      return;
    }
    const current =
      place !== undefined && place < shown.buttons.length ? place : undefined;
    if (current !== shown.current) {
      close();
    }
    const held = focusedIndex() !== -1;
    // Tab leads to the flag at the cursor, but never moves under the keyboard.
    if (current !== undefined && !held) {
      setTabStop(shown.buttons, current);
    }
    if (current === shown.current) {
      return;
    }
    shown.current = current;
    markCurrent(shown.buttons, current);
    // Evidence that closed higher up can push the chosen flag out of sight.
    if (current !== undefined && (!held || focusedIndex() === current)) {
      scrollIfHidden(shown.buttons[current]);
    }
  }

  function showEvidence({ list, index, evidence }: FlagEvidence): void {
    if (shown?.list !== list || shown.current !== index) {
      return;
    }
    const flag = shown.flags[index];
    const button = shown.buttons[index];
    if (flag === undefined || button === undefined) {
      return;
    }
    if (open === undefined) {
      const part = createEvidencePart(post, say);
      part.element.setAttribute("id", PART_ID);
      open = { part, index, flag: sameAs(flag) };
      // Before it is filled: a status is announced when it changes in the page.
      attach(shown, open);
    }
    const { part } = open;
    const place = part.focused();
    part.show(evidence, { list, index });
    if (place !== undefined && !part.focus(place)) {
      button.focus({ preventScroll: true });
    }
  }

  return (message) => {
    switch (message.kind) {
      case "message": {
        const had =
          focusedIndex() !== -1 ||
          open?.part.focused() !== undefined ||
          (review !== undefined && hasKeyboard(review.button));
        clear();
        say("");
        setStatus(message.text);
        if (had) {
          status.focus();
        }
        break;
      }
      case "flags":
        showList(message);
        break;
      case "current":
        moveCurrent(message.list, message.current);
        break;
      case "evidence":
        showEvidence(message);
        break;
      case "pairs":
        pairs(message.pairs);
        break;
    }
  };
}
