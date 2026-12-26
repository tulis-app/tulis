// Draws the report the extension sends. Every word goes into the page as text,
// never as markup.

import type {
  FromReport,
  PageBlock,
  PagePart,
  ToReport,
} from "./page-messages.js";

const HEADINGS = { 1: "h1", 2: "h2", 3: "h3" } as const;

/** The columns that hold numbers, by the name over them. */
const NUMBERS = new Set(["Share", "Uses", "Docs"]);

/** The column of examples. */
const EXAMPLES = "Examples";

/** What stands between two examples, which stand under each other instead. */
function isSeparator(parts: readonly PagePart[], at: number): boolean {
  const part = parts[at];
  const before = parts[at - 1];
  const after = parts[at + 1];
  return (
    part !== undefined &&
    "text" in part &&
    part.text === ", " &&
    before !== undefined &&
    "example" in before &&
    after !== undefined &&
    "example" in after
  );
}

function plain(parts: readonly PagePart[]): string {
  return parts.map((part) => ("text" in part ? part.text : "")).join("");
}

/** A button on show, and which example it is of. */
interface ExampleButton {
  readonly button: HTMLButtonElement;
  readonly of: string;
}

/** Sets up the page inside `root` and returns what shows each message. */
export function createReportView(
  root: HTMLElement,
  post: (message: FromReport) => void,
): (message: ToReport) => void {
  let shown: HTMLElement | undefined;
  /** The number of the report on show. */
  let number = 0;
  /** The words on show in place of a report. */
  let notice: HTMLElement | undefined;
  /** The buttons of the report on show. */
  let buttons: ExampleButton[] = [];

  // A key held down would click again and again.
  root.addEventListener("keydown", (event) => {
    if (event.repeat && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
    }
  });

  function exampleButton(
    part: Extract<PagePart, { example: unknown }>,
  ): HTMLButtonElement {
    const { index, label, path } = part.example;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "example";
    button.textContent = label;
    button.setAttribute("title", path);
    button.setAttribute("aria-description", path);
    button.addEventListener("click", (event) => {
      // The second click of a double click asks for nothing more.
      if (event.detail > 1) return;
      post({ kind: "example", report: number, example: index });
    });
    buttons.push({ button, of: `${path} ${label}` });
    return button;
  }

  function fill(element: HTMLElement, parts: readonly PagePart[]): void {
    parts.forEach((part, at) => {
      if ("example" in part) {
        element.append(exampleButton(part));
      } else if ("code" in part) {
        const code = document.createElement("code");
        code.textContent = part.code;
        element.append(code);
      } else if (!isSeparator(parts, at)) {
        element.append(part.text);
      }
    });
  }

  function element<Tag extends keyof HTMLElementTagNameMap>(
    tag: Tag,
    parts: readonly PagePart[] = [],
  ): HTMLElementTagNameMap[Tag] {
    const made = document.createElement(tag);
    fill(made, parts);
    return made;
  }

  function table(
    block: Extract<PageBlock, { kind: "table" }>,
    heading: string | undefined,
  ): HTMLElement {
    const numbers = block.header.map((cell) => NUMBERS.has(plain(cell)));
    const examples = block.header.map((cell) => plain(cell) === EXAMPLES);
    /** A cell of this column. A table cell has no smallest width of its own. */
    const cellOf = (
      tag: "th" | "td",
      parts: readonly PagePart[],
      column: number,
    ): HTMLTableCellElement => {
      if (numbers[column] === true) {
        const made = element(tag, parts);
        made.className = "number";
        return made;
      }
      if (examples[column] !== true) return element(tag, parts);
      const inner = element("div", parts);
      inner.className = "examples";
      const made = element(tag);
      made.append(inner);
      return made;
    };
    const made = document.createElement("table");
    if (heading !== undefined) {
      made.setAttribute("aria-labelledby", heading);
    }
    const headings = element("tr");
    block.header.forEach((cell, column) => {
      const th = cellOf("th", cell, column);
      th.setAttribute("scope", "col");
      headings.append(th);
    });
    const head = element("thead");
    head.append(headings);
    const body = element("tbody");
    for (const row of block.rows) {
      const tr = element("tr");
      row.forEach((cell, column) => {
        tr.append(cellOf("td", cell, column));
      });
      body.append(tr);
    }
    made.append(head, body);
    // The table scrolls inside this when the page is narrow.
    const box = element("div");
    box.className = "table";
    box.append(made);
    return box;
  }

  function draw(blocks: readonly PageBlock[]): HTMLElement {
    const all = element("div");
    let headings = 0;
    let heading: string | undefined;
    for (const block of blocks) {
      switch (block.kind) {
        case "heading": {
          const made = element(HEADINGS[block.level], block.parts);
          headings += 1;
          heading = `heading-${String(headings)}`;
          made.setAttribute("id", heading);
          all.append(made);
          break;
        }
        case "paragraph":
          all.append(element("p", block.parts));
          break;
        case "list": {
          const list = element("ul");
          for (const item of block.items) list.append(element("li", item));
          all.append(list);
          break;
        }
        case "table":
          all.append(table(block, heading));
          break;
      }
    }
    return all;
  }

  /**
   * The button that takes the place of `old`, which had the keyboard: the same
   * example, the nearest one when it is listed more than once.
   */
  function sameButton(
    old: ExampleButton,
    place: number,
  ): HTMLButtonElement | undefined {
    let best: HTMLButtonElement | undefined;
    let least = Infinity;
    buttons.forEach(({ button, of }, at) => {
      const distance = Math.abs(at - place);
      if (distance < least && of === old.of) {
        best = button;
        least = distance;
      }
    });
    return best;
  }

  return (message) => {
    // The same element, so that a screen reader reads out the new words.
    if (message.kind === "message" && notice !== undefined) {
      notice.textContent = message.text;
      return;
    }
    const scrolled = window.scrollY;
    const wasReport = number !== 0;
    const place = buttons.findIndex(
      ({ button }) => button === document.activeElement,
    );
    const held = buttons[place];
    buttons = [];
    let next: HTMLElement;
    if (message.kind === "message") {
      number = 0;
      next = element("p", [{ text: message.text }]);
      next.setAttribute("role", "status");
      notice = next;
    } else {
      number = message.report;
      next = draw(message.blocks);
      notice = undefined;
    }
    shown?.remove();
    shown = next;
    root.append(next);
    if (held !== undefined) {
      sameButton(held, place)?.focus({ preventScroll: true });
    }
    if (message.kind === "report") {
      post({ kind: "shown", report: message.report });
    }
    // A report that is read again stays where the writer was.
    if (wasReport && message.kind === "report") window.scrollTo(0, scrolled);
  };
}
