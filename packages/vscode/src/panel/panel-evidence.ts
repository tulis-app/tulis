// The part below the open flag: the buttons that fix or dismiss it, how many
// docs write it each way, and example lines from the docs.

import type { FromPanel, PanelEvidence } from "./panel-messages.js";

/** A button of the part: fix, dismiss, or an example by its number. */
export type PartPlace = "fix" | "dismiss" | number;

export interface EvidencePart {
  readonly element: HTMLDivElement;
  /** Fills the part, and has its buttons post for this list and flag. */
  show(evidence: PanelEvidence, flag: { list: number; index: number }): void;
  /** Stops the buttons posting until the part is filled again. */
  hold(): void;
  /** The button that has the keyboard. */
  focused(): PartPlace | undefined;
  /** Gives the keyboard to a button. False when it is not there. */
  focus(place: PartPlace): boolean;
}

interface ExampleButton {
  readonly item: HTMLLIElement;
  readonly button: HTMLButtonElement;
  readonly place: HTMLSpanElement;
  readonly folder: HTMLSpanElement;
  readonly snippet: HTMLSpanElement;
}

// How long a clicked Dismiss button waits for the panel to change. A save that
// fails changes nothing, and then the button has to work again.
const DISMISS_HOLD_MS = 2_000;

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

function countsElement({
  heading,
  rows,
}: PanelEvidence["counts"]): HTMLDivElement {
  const lines = element("ul", "");
  for (const row of rows) {
    const line = element("li", "");
    line.append(
      element("span", "value", row.label),
      " ",
      element("span", "count", row.text),
    );
    lines.append(line);
  }
  const counts = element("div", "counts");
  counts.append(element("h3", "heading", heading), lines);
  return counts;
}

export function createEvidencePart(
  post: (message: FromPanel) => void,
): EvidencePart {
  const part = element("div", "evidence");
  part.setAttribute("role", "group");
  const examples = element("div", "examples");
  const heading = element("h3", "heading");
  // Stays in place when the part is filled again, so a new note is announced.
  const note = element("p", "examples-note");
  note.setAttribute("role", "status");
  const lines = element("ul", "");
  examples.append(heading, note);
  part.append(examples);

  let target: { list: number; index: number } | undefined;
  let actions: HTMLDivElement | undefined;
  let fix: HTMLButtonElement | undefined;
  let dismiss: HTMLButtonElement | undefined;
  // Set from a click on Dismiss, so that a second click does not count twice.
  let dismissing: ReturnType<typeof setTimeout> | undefined;
  let counts: HTMLDivElement | undefined;
  // Kept by number, so the keyboard stays on an example that changes.
  const buttons: ExampleButton[] = [];

  function fixButton(): HTMLButtonElement {
    const button = element("button", "fix");
    button.type = "button";
    button.addEventListener("click", () => {
      if (target !== undefined) {
        post({ kind: "apply", ...target });
      }
    });
    return button;
  }

  function dismissButton(): HTMLButtonElement {
    const button = element("button", "dismiss");
    button.type = "button";
    button.addEventListener("click", () => {
      if (target !== undefined && dismissing === undefined) {
        dismissing = setTimeout(releaseDismiss, DISMISS_HOLD_MS);
        post({ kind: "dismiss", ...target });
      }
    });
    return button;
  }

  function releaseDismiss(): void {
    clearTimeout(dismissing);
    dismissing = undefined;
  }

  function exampleButton(example: number): ExampleButton {
    const button = element("button", "example");
    button.type = "button";
    const place = element("span", "place");
    const folder = element("span", "folder");
    const snippet = element("span", "snippet");
    button.append(place, " ", folder, " ", snippet);
    button.addEventListener("click", () => {
      if (target !== undefined) {
        post({ kind: "open", ...target, example });
      }
    });
    const item = element("li", "");
    item.append(button);
    return { item, button, place, folder, snippet };
  }

  /** Apply and Dismiss, side by side. A button that stays is not remade. */
  function showActions(
    fixWords: string | undefined,
    dismissWords: string | undefined,
  ): void {
    if (fixWords === undefined) {
      fix?.remove();
      fix = undefined;
    }
    if (dismissWords === undefined) {
      dismiss?.remove();
      dismiss = undefined;
    }
    if (fixWords === undefined && dismissWords === undefined) {
      actions?.remove();
      actions = undefined;
      return;
    }
    if (actions === undefined) {
      actions = element("div", "actions");
      // The counts are put back after this, so they end up below it.
      examples.before(actions);
    }
    if (dismissWords !== undefined) {
      if (dismiss === undefined) {
        dismiss = dismissButton();
        actions.append(dismiss);
      }
      dismiss.textContent = dismissWords;
    }
    if (fixWords !== undefined) {
      if (fix === undefined) {
        fix = fixButton();
        if (dismiss === undefined) {
          actions.append(fix);
        } else {
          dismiss.before(fix);
        }
      }
      fix.textContent = fixWords;
    }
  }

  function showLines(shownLines: PanelEvidence["examples"]["lines"]): void {
    for (const extra of buttons.splice(shownLines.length)) {
      extra.item.remove();
    }
    shownLines.forEach((line, number) => {
      let entry = buttons[number];
      if (entry === undefined) {
        entry = exampleButton(number);
        buttons.push(entry);
        lines.append(entry.item);
      }
      entry.place.textContent = line.place;
      entry.folder.textContent = line.folder;
      entry.snippet.textContent = line.text;
    });
    // An empty list would still be read out as a list.
    if (buttons.length === 0) {
      lines.remove();
    } else if (!examples.contains(lines)) {
      examples.append(lines);
    }
  }

  function buttonAt(place: PartPlace): HTMLButtonElement | undefined {
    if (place === "fix") {
      return fix;
    }
    return place === "dismiss" ? dismiss : buttons[place]?.button;
  }

  return {
    element: part,
    show(evidence, flag) {
      target = flag;
      releaseDismiss();
      showActions(evidence.apply, evidence.dismiss);
      counts?.remove();
      counts = undefined;
      if (evidence.counts.rows.length > 0) {
        counts = countsElement(evidence.counts);
        examples.before(counts);
      }
      heading.textContent = evidence.examples.heading;
      const words = evidence.examples.note ?? "";
      // Writing the same words again would have them announced again.
      if (note.textContent !== words) {
        note.textContent = words;
      }
      showLines(evidence.examples.lines);
    },
    hold() {
      target = undefined;
    },
    focused() {
      if (!document.hasFocus()) {
        return undefined;
      }
      const active = document.activeElement;
      if (fix !== undefined && active === fix) {
        return "fix";
      }
      if (dismiss !== undefined && active === dismiss) {
        return "dismiss";
      }
      const number = buttons.findIndex((entry) => entry.button === active);
      return number === -1 ? undefined : number;
    },
    focus(place) {
      const button = buttonAt(place);
      button?.focus({ preventScroll: true });
      return button !== undefined;
    },
  };
}
