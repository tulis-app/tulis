import { afterEach, describe, expect, it, vi } from "vitest";

import {
  FakeDocument,
  FakeWindow,
  type FakeElement,
  type KeyPress,
} from "./test-support/dom.js";

async function openPanel() {
  const page = new FakeDocument();
  const frame = new FakeWindow(page);
  const posted: unknown[] = [];
  const listeningAtPost: boolean[] = [];
  const acquire = vi.fn(() => ({
    postMessage: (message: unknown) => {
      posted.push(message);
      listeningAtPost.push(frame.isListening);
    },
  }));
  vi.stubGlobal("document", page);
  vi.stubGlobal("window", frame);
  vi.stubGlobal("acquireVsCodeApi", acquire);
  vi.resetModules();
  await import("./panel.js");
  const all = (tag: string): FakeElement[] =>
    page.main.all().filter((element) => element.tag === tag);
  return {
    page,
    frame,
    posted,
    listeningAtPost,
    acquire,
    all,
    buttons: () => all("button"),
    status: () => all("p").find((p) => p.attributes.get("role") === "status"),
    send: (data: unknown) => {
      frame.send(data);
    },
  };
}

function flag(name: string) {
  return {
    name,
    about: "Strong · line 8",
    rows: [{ label: "You wrote", text: "login" }],
  };
}

function flags(count: number, extra: object = {}) {
  return {
    kind: "flags",
    list: 1,
    page: "guide.md",
    summary: `${String(count)} flags`,
    note: undefined,
    flags: Array.from({ length: count }, (_, i) => flag(`Flag ${String(i)}`)),
    current: undefined,
    ...extra,
  };
}

function press(button: FakeElement | undefined, key: KeyPress): boolean {
  return button?.fire("keydown", key) ?? false;
}

function tabStops(buttons: FakeElement[]): number[] {
  return buttons.map((button) => button.tabIndex);
}

function currents(buttons: FakeElement[]): (string | undefined)[] {
  return buttons.map((button) => button.attributes.get("aria-current"));
}

function outsideScreen(button: FakeElement | undefined): void {
  if (button !== undefined) {
    button.box = { top: 200, bottom: 210 };
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the panel's script", () => {
  it("takes the VS Code functions once and says it is ready", async () => {
    const panel = await openPanel();
    expect(panel.acquire).toHaveBeenCalledTimes(1);
    expect(panel.posted).toEqual([{ kind: "ready" }]);
    // Said any earlier, the first message could be missed.
    expect(panel.listeningAtPost).toEqual([true]);
    panel.send(flags(1));
    expect(panel.acquire).toHaveBeenCalledTimes(1);
  });

  it("ignores a damaged message", async () => {
    const panel = await openPanel();
    panel.send(flags(2));
    const before = panel.page.main.textContent;
    for (const bad of [undefined, null, "flags", flags(2, { list: -1 })]) {
      panel.send(bad);
    }
    expect(panel.page.main.textContent).toBe(before);
    expect(panel.buttons()).toHaveLength(2);
  });
});

describe("the list", () => {
  it("shows the page, summary, note and flags", async () => {
    const panel = await openPanel();
    panel.send(flags(2, { note: "Only the first 2 are listed." }));
    expect(panel.page.main.children.map((child) => child.tag)).toEqual([
      "h2",
      "p",
      "p",
      "ul",
    ]);
    expect(panel.all("h2")[0]?.textContent).toBe("guide.md");
    expect(panel.status()?.textContent).toBe("2 flags");
    expect(panel.all("p")[1]?.textContent).toBe("Only the first 2 are listed.");
    expect(panel.all("ul")[0]?.attributes.get("aria-label")).toBe("Flags");
    expect(panel.all("li")).toHaveLength(2);
    expect(panel.buttons()[0]?.type).toBe("button");
    expect(panel.buttons()[0]?.textContent).toBe(
      "Flag 0 Strong · line 8 You wrote: login",
    );
  });

  it("has no note and no list when there is nothing for them", async () => {
    const panel = await openPanel();
    panel.send(flags(0));
    expect(panel.page.main.children.map((child) => child.tag)).toEqual([
      "h2",
      "p",
    ]);
  });

  it("keeps one status element and writes it only when it changes", async () => {
    const panel = await openPanel();
    const status = panel.status();
    panel.send(flags(1));
    panel.send(flags(1, { list: 2 }));
    expect(status?.writes).toBe(2);
    panel.send({ kind: "message", text: "Not checked." });
    expect(panel.status()).toBe(status);
    expect(panel.page.main.children).toEqual([status]);
    expect(panel.page.main.textContent).toBe("Not checked.");
    panel.send({ kind: "message", text: "Not checked." });
    expect(status?.writes).toBe(3);
  });

  it("shows hostile words as text and builds nothing from them", async () => {
    const override = String.fromCodePoint(0x202e);
    const words = `<img src=x onerror=alert(1)><script>x</script>${override}abc`;
    const panel = await openPanel();
    panel.send({
      ...flags(0),
      page: words,
      summary: words,
      note: words,
      flags: [
        { name: words, about: words, rows: [{ label: words, text: words }] },
      ],
    });
    expect(new Set(panel.page.main.all().map((e) => e.tag))).toEqual(
      new Set(["main", "h2", "p", "ul", "li", "button", "span"]),
    );
    expect(panel.all("h2")[0]?.textContent).toBe(words);
    expect(panel.status()?.textContent).toBe(words);
    expect(panel.all("p")[1]?.textContent).toBe(words);
    expect(
      panel
        .all("span")
        .filter((span) => span.className !== "row")
        .map((span) => span.textContent),
    ).toEqual([words, words, words, words]);
  });
});

describe("the flag at the cursor", () => {
  it("is marked, and follows the cursor", async () => {
    const panel = await openPanel();
    panel.send(flags(3, { current: 1 }));
    expect(currents(panel.buttons())).toEqual([undefined, "true", undefined]);
    panel.send({ kind: "current", list: 1, current: 2 });
    expect(currents(panel.buttons())).toEqual([undefined, undefined, "true"]);
    panel.send({ kind: "current", list: 1 });
    expect(currents(panel.buttons())).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    panel.send({ kind: "current", list: 1, current: 7 });
    expect(currents(panel.buttons())).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("ignores a cursor move for another list", async () => {
    const panel = await openPanel();
    panel.send(flags(2, { current: 0 }));
    panel.send({ kind: "current", list: 2, current: 1 });
    expect(currents(panel.buttons())).toEqual(["true", undefined]);
    panel.send({ kind: "message", text: "Not checked." });
    panel.send({ kind: "current", list: 1, current: 1 });
    expect(panel.buttons()).toEqual([]);
  });

  it("is scrolled to only when it is out of sight", async () => {
    const panel = await openPanel();
    panel.send(flags(3));
    const [, seen, hidden] = panel.buttons();
    outsideScreen(hidden);
    panel.send({ kind: "current", list: 1, current: 1 });
    expect(seen?.scrolls).toEqual([]);
    panel.send({ kind: "current", list: 1, current: 2 });
    panel.send({ kind: "current", list: 1, current: 2 });
    expect(hidden?.scrolls).toEqual([{ block: "nearest" }]);
    const [above] = panel.buttons();
    if (above !== undefined) {
      above.box = { top: -20, bottom: -10 };
    }
    panel.send({ kind: "current", list: 1, current: 0 });
    expect(above?.scrolls).toEqual([{ block: "nearest" }]);
  });

  it("is not scrolled to while the list has the keyboard", async () => {
    const panel = await openPanel();
    panel.send(flags(2));
    const [first, second] = panel.buttons();
    outsideScreen(second);
    first?.focus();
    panel.send({ kind: "current", list: 1, current: 1 });
    expect(second?.scrolls).toEqual([]);
    panel.page.focused = false;
    panel.send({ kind: "current", list: 1, current: 0 });
    panel.send({ kind: "current", list: 1, current: 1 });
    expect(second?.scrolls).toHaveLength(1);
  });

  it("is scrolled to in a new list only when it has changed", async () => {
    const panel = await openPanel();
    // Every button made from now on is below the screen.
    panel.frame.innerHeight = 5;
    const scrolls = () => panel.buttons().flatMap((button) => button.scrolls);
    panel.send(flags(3, { current: 1 }));
    expect(scrolls()).toHaveLength(1);
    panel.send(flags(3, { list: 2, current: 1 }));
    expect(scrolls()).toHaveLength(0);
    panel.send(flags(3, { list: 3, current: 2 }));
    expect(scrolls()).toHaveLength(1);
    panel.send(flags(3, { list: 4, current: 2, page: "other.md" }));
    expect(scrolls()).toHaveLength(1);
  });
});

describe("the keyboard", () => {
  it("has one Tab stop, at the current flag or else the first", async () => {
    const panel = await openPanel();
    panel.send(flags(3));
    expect(tabStops(panel.buttons())).toEqual([0, -1, -1]);
    panel.send(flags(3, { list: 2, current: 2 }));
    expect(tabStops(panel.buttons())).toEqual([-1, -1, 0]);
  });

  it("has its Tab stop follow the cursor while the keyboard is elsewhere", async () => {
    const panel = await openPanel();
    const move = (current?: number) => {
      panel.send({ kind: "current", list: 1, current });
      return tabStops(panel.buttons());
    };
    panel.send(flags(3));
    expect(move(2)).toEqual([-1, -1, 0]);
    expect(move()).toEqual([-1, -1, 0]);
    expect(move(7)).toEqual([-1, -1, 0]);
    panel.buttons()[0]?.focus();
    expect(move(1)).toEqual([0, -1, -1]);
    // The keyboard goes to the editor, and the cursor is still at that flag.
    panel.page.focused = false;
    expect(move(1)).toEqual([-1, 0, -1]);
  });

  it("moves with Up, Down, Home and End without choosing", async () => {
    const panel = await openPanel();
    panel.send(flags(3));
    const buttons = panel.buttons();
    const at = () =>
      buttons.indexOf(panel.page.activeElement ?? panel.page.main);
    buttons[0]?.focus();
    const moves: [string, number][] = [
      ["ArrowUp", 0],
      ["ArrowDown", 1],
      ["End", 2],
      ["ArrowDown", 2],
      ["ArrowUp", 1],
      ["Home", 0],
    ];
    for (const [key, place] of moves) {
      expect(press(panel.page.activeElement ?? undefined, { key })).toBe(true);
      expect(at()).toBe(place);
      expect(tabStops(buttons)[place]).toBe(0);
      expect(tabStops(buttons).filter((stop) => stop === 0)).toHaveLength(1);
    }
    expect(panel.posted).toEqual([{ kind: "ready" }]);
  });

  it.each(["altKey", "ctrlKey", "metaKey", "shiftKey"])(
    "leaves arrows alone with %s",
    async (modifier) => {
      const panel = await openPanel();
      panel.send(flags(2));
      const [first] = panel.buttons();
      first?.focus();
      expect(press(first, { key: "ArrowDown", [modifier]: true })).toBe(false);
      expect(panel.page.activeElement).toBe(first);
    },
  );

  it("leaves Enter and Space to the button, and a click chooses", async () => {
    const panel = await openPanel();
    panel.send(flags(2, { list: 9 }));
    const [, second] = panel.buttons();
    expect(press(second, { key: "Enter" })).toBe(false);
    expect(press(second, { key: " " })).toBe(false);
    second?.fire("click");
    expect(panel.posted).toEqual([
      { kind: "ready" },
      { kind: "go", list: 9, index: 1 },
    ]);
  });
});

describe("a new list", () => {
  it("keeps the keyboard at the same place, or the last flag", async () => {
    const panel = await openPanel();
    panel.send(flags(4));
    panel.buttons()[2]?.focus();
    panel.send(flags(4, { list: 2, current: 0 }));
    expect(panel.page.activeElement).toBe(panel.buttons()[2]);
    expect(tabStops(panel.buttons())).toEqual([-1, -1, 0, -1]);
    expect(panel.buttons()[2]?.focuses).toEqual([{ preventScroll: true }]);
    panel.send(flags(2, { list: 3 }));
    expect(panel.page.activeElement).toBe(panel.buttons()[1]);
  });

  it("does not take the keyboard when the list did not have it", async () => {
    const panel = await openPanel();
    panel.send(flags(2));
    panel.send(flags(2, { list: 2 }));
    expect(panel.page.activeElement).toBeNull();
    panel.buttons()[1]?.focus();
    // The keyboard has moved to the editor since.
    panel.page.focused = false;
    panel.send(flags(2, { list: 3 }));
    expect(panel.buttons().flatMap((button) => button.focuses)).toEqual([]);
  });

  it("keeps the scroll place for the same page only", async () => {
    const panel = await openPanel();
    panel.send(flags(3));
    panel.page.scrollY = 40;
    panel.send(flags(3, { list: 2 }));
    expect(panel.page.scrollY).toBe(40);
    panel.send(flags(3, { list: 3, page: "other.md" }));
    expect(panel.page.scrollY).toBe(0);
  });
});
