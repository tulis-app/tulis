// Draws what the extension sends: the page's name, a summary and its flags.
// Every word goes into the page as text, never as markup.

import type { FromPanel, PanelFlag, ToPanel } from "./panel-messages.js";

type FlagList = Extract<ToPanel, { kind: "flags" }>;

/** The list on show. */
interface Shown {
  readonly list: number;
  readonly page: string;
  readonly buttons: readonly HTMLButtonElement[];
  current: number | undefined;
}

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

function flagButton(flag: PanelFlag): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  // The spaces keep the words apart when the button is read out.
  button.append(
    textElement("span", "name", flag.name),
    " ",
    textElement("span", "about", flag.about),
  );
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

/** Sets up the panel inside `root` and returns what shows each message. */
export function createPanelList(
  root: HTMLElement,
  post: (message: FromPanel) => void,
): (message: ToPanel) => void {
  const heading = textElement("h2", "page", "");
  // Stays in the page from the start, so screen readers announce its changes.
  const status = textElement("p", "status", "");
  status.setAttribute("role", "status");
  const note = textElement("p", "note", "");
  let list: HTMLUListElement | undefined;
  let shown: Shown | undefined;
  root.append(status);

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

  function clear(): void {
    heading.remove();
    note.remove();
    list?.remove();
    list = undefined;
    shown = undefined;
  }

  function listItem(
    message: FlagList,
    buttons: HTMLButtonElement[],
    flag: PanelFlag,
  ): HTMLLIElement {
    const index = buttons.length;
    const button = flagButton(flag);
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
    const held = focusedIndex();
    const scrolled = samePage ? window.scrollY : 0;
    const { current } = message;
    const buttons: HTMLButtonElement[] = [];

    clear();
    heading.textContent = message.page;
    status.before(heading);
    setStatus(message.summary);
    if (message.note !== undefined) {
      note.textContent = message.note;
      root.append(note);
    }
    if (message.flags.length > 0) {
      list = document.createElement("ul");
      list.setAttribute("aria-label", "Flags");
      for (const flag of message.flags) {
        list.append(listItem(message, buttons, flag));
      }
      root.append(list);
    }
    shown = { list: message.list, page: message.page, buttons, current };

    const tabStop =
      held === -1 ? (current ?? 0) : Math.min(held, buttons.length - 1);
    markCurrent(buttons, current);
    setTabStop(buttons, tabStop);
    window.scrollTo(0, scrolled);
    if (held !== -1) {
      buttons[tabStop]?.focus({ preventScroll: samePage });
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
    if (current !== undefined && !held) {
      scrollIfHidden(shown.buttons[current]);
    }
  }

  return (message) => {
    switch (message.kind) {
      case "message":
        clear();
        setStatus(message.text);
        break;
      case "flags":
        showList(message);
        break;
      case "current":
        moveCurrent(message.list, message.current);
        break;
    }
  };
}
