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
    /** The part of the page that the flags are drawn in. */
    flagsArea: () => page.main.children[0],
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
    expect(panel.flagsArea()?.children.map((child) => child.tag)).toEqual([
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
    expect(panel.flagsArea()?.children.map((child) => child.tag)).toEqual([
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
    expect(panel.flagsArea()?.children).toEqual([status]);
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
      new Set(["main", "div", "h2", "p", "ul", "li", "button", "span"]),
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

  it("is scrolled to when it has the keyboard itself", async () => {
    const panel = await openPanel();
    panel.send(flags(2, { current: 0 }));
    const [, second] = panel.buttons();
    second?.focus();
    // The evidence that closes above it moves it out of sight.
    outsideScreen(second);
    panel.send({ kind: "current", list: 1, current: 1 });
    expect(second?.scrolls).toEqual([{ block: "nearest" }]);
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

function evidence(change: object = {}) {
  return {
    apply: "Apply",
    counts: {
      heading: "Your docs",
      rows: [
        { label: '"log in"', text: "5 docs" },
        { label: '"login"', text: "0 docs" },
      ],
    },
    examples: examples(2),
    ...change,
  };
}

function examples(count: number, extra: object = {}) {
  return {
    heading: "Examples",
    note: undefined,
    lines: Array.from({ length: count }, (_, i) => ({
      place: `page.md:${String(i + 1)}`,
      folder: i === 0 ? "docs/start" : "",
      text: `Line ${String(i)}`,
    })),
    ...extra,
  };
}

function about(index: number, change: object = {}, list = 1) {
  return { kind: "evidence", list, index, evidence: evidence(change) };
}

/** A panel with three flags and the second one open. */
async function openFlag(change: object = {}) {
  const panel = await openPanel();
  panel.send(flags(3, { current: 1 }));
  panel.send(about(1, change));
  const byClass = (name: string) =>
    panel.page.main.all().filter((element) => element.className === name);
  return {
    ...panel,
    byClass,
    part: () => byClass("evidence")[0],
    fix: () => byClass("fix")[0],
    examples: () => byClass("example"),
    flagButtons: () => byClass("flag"),
    note: () => byClass("examples-note")[0],
    posts: () => panel.posted.slice(1),
  };
}

function expanded(buttons: FakeElement[]): (string | undefined)[] {
  return buttons.map((button) => button.attributes.get("aria-expanded"));
}

function controls(buttons: FakeElement[]): (string | undefined)[] {
  return buttons.map((button) => button.attributes.get("aria-controls"));
}

describe("the open flag", () => {
  it("shows the fix, the counts and the examples below its button", async () => {
    const panel = await openFlag();
    const part = panel.part();
    expect(panel.all("li")[1]?.children).toEqual([
      panel.flagButtons()[1],
      part,
    ]);
    expect(part?.children.map((child) => child.className)).toEqual([
      "actions",
      "counts",
      "examples",
    ]);
    expect(panel.fix()?.textContent).toBe("Apply");
    expect(panel.fix()?.type).toBe("button");
    expect(panel.all("h3").map((h) => h.textContent)).toEqual([
      "Your docs",
      "Examples",
    ]);
    expect(
      panel
        .byClass("counts")[0]
        ?.children[1]?.children.map((line) => line.textContent),
    ).toEqual(['"log in" 5 docs', '"login" 0 docs']);
    expect(panel.examples().map((e) => e.textContent)).toEqual([
      "page.md:1 docs/start Line 0",
      "page.md:2  Line 1",
    ]);
    expect(panel.examples()[0]?.children.map((c) => c.className)).toEqual([
      "place",
      "folder",
      "snippet",
    ]);
    expect(panel.examples()[0]?.type).toBe("button");
  });

  it("leaves out what there is nothing for", async () => {
    const panel = await openFlag({
      apply: undefined,
      counts: { heading: "Your docs", rows: [] },
      examples: examples(0, { note: "Finding examples..." }),
    });
    expect(panel.fix()).toBeUndefined();
    expect(panel.byClass("counts")).toEqual([]);
    expect(panel.all("h3").map((h) => h.textContent)).toEqual(["Examples"]);
    expect(
      panel
        .part()
        ?.all()
        .filter((e) => e.tag === "ul"),
    ).toEqual([]);
    expect(panel.note()?.textContent).toBe("Finding examples...");
  });

  it("keeps the order when parts come and go", async () => {
    const panel = await openFlag({ apply: undefined });
    const order = () => panel.part()?.children.map((child) => child.className);
    expect(order()).toEqual(["counts", "examples"]);
    panel.send(about(1));
    expect(order()).toEqual(["actions", "counts", "examples"]);
    panel.send(about(1, { counts: { heading: "Your docs", rows: [] } }));
    expect(order()).toEqual(["actions", "examples"]);
    panel.send(about(1, { apply: undefined, examples: examples(0) }));
    expect(order()).toEqual(["counts", "examples"]);
  });

  it("announces the note only, and only when it changes", async () => {
    const panel = await openFlag({
      examples: examples(0, { note: "Finding examples..." }),
    });
    const note = panel.note();
    expect(note?.attributes.get("role")).toBe("status");
    // The element is in the page, still empty, before its first words.
    expect(note?.writesOutside).toBe(0);
    const writes = note?.writes ?? 0;
    panel.send(
      about(1, { examples: examples(0, { note: "Finding examples..." }) }),
    );
    expect(note?.writes).toBe(writes);
    panel.send(about(1));
    expect(panel.note()).toBe(note);
    expect(note?.textContent).toBe("");
    expect(
      panel
        .part()
        ?.all()
        .filter((e) => e.attributes.has("aria-live") || e === note),
    ).toEqual([note]);
    expect(panel.part()?.attributes.get("role")).toBe("group");
  });

  it("says which button is open, and names the part after the flag", async () => {
    const panel = await openFlag();
    const buttons = panel.flagButtons();
    expect(expanded(buttons)).toEqual(["false", "true", "false"]);
    const id = panel.part()?.attributes.get("id");
    expect(id).toBeDefined();
    expect(controls(buttons)).toEqual([undefined, id, undefined]);
    const label = panel.part()?.attributes.get("aria-labelledby");
    expect(
      panel.page.main.all().filter((e) => e.attributes.get("id") === label),
    ).toEqual([buttons[1]?.children[0]]);
    panel.send({ kind: "current", list: 1, current: 2 });
    expect(expanded(buttons)).toEqual(["false", "false", "true"]);
    expect(controls(buttons)).toEqual([undefined, undefined, undefined]);
    expect(panel.part()).toBeUndefined();
    panel.send(about(2));
    expect(controls(buttons)).toEqual([undefined, undefined, id]);
  });

  it("ignores evidence for another list or another flag", async () => {
    const panel = await openPanel();
    panel.send(about(0));
    panel.send(flags(3, { current: 1 }));
    panel.send(about(1, {}, 2));
    panel.send(about(0));
    panel.send(about(7));
    expect(panel.all("h3")).toEqual([]);
    panel.send({ kind: "current", list: 1 });
    panel.send(about(1));
    expect(panel.all("h3")).toEqual([]);
  });

  it("goes away with a message in place of the list", async () => {
    const panel = await openFlag();
    panel.send({ kind: "message", text: "Not checked." });
    expect(panel.part()).toBeUndefined();
    panel.send(flags(3, { list: 2, current: 1 }));
    expect(panel.part()).toBeUndefined();
  });

  it("posts the fix and the chosen example", async () => {
    const panel = await openFlag();
    panel.fix()?.fire("click");
    panel.examples()[1]?.fire("click");
    panel.send(about(1, { examples: examples(3) }));
    panel.examples()[2]?.fire("click");
    expect(panel.posts()).toEqual([
      { kind: "apply", list: 1, index: 1 },
      { kind: "open", list: 1, index: 1, example: 1 },
      { kind: "open", list: 1, index: 1, example: 2 },
    ]);
  });

  it("is not scrolled to when the examples arrive", async () => {
    const panel = await openFlag({ examples: examples(0) });
    outsideScreen(panel.flagButtons()[1]);
    panel.page.scrollY = 40;
    panel.send(about(1, { counts: { heading: "Your docs", rows: [] } }));
    panel.page.scrollY = 40;
    panel.send(
      about(1, {
        counts: { heading: "Your docs", rows: [] },
        examples: examples(5),
      }),
    );
    expect(panel.page.scrollY).toBe(40);
    expect(panel.flagButtons()[1]?.scrolls).toEqual([]);
    expect(panel.examples().flatMap((e) => e.scrolls)).toEqual([]);
  });

  it("shows hostile words as text and builds nothing from them", async () => {
    const override = String.fromCodePoint(0x202e);
    const words = `<img src=x onerror=alert(1)></script><b>x${override}abc`;
    const panel = await openFlag({
      apply: words,
      counts: { heading: words, rows: [{ label: words, text: words }] },
      examples: {
        heading: words,
        note: words,
        lines: [{ place: words, folder: words, text: words }],
      },
    });
    const inside = panel.part()?.all() ?? [];
    expect(new Set(inside.map((e) => e.tag))).toEqual(
      new Set(["div", "button", "h3", "ul", "li", "span", "p"]),
    );
    const texts = inside
      .filter((e) => e.nodes.length === 1 && typeof e.nodes[0] === "string")
      .map((e) => [e.className, e.textContent]);
    expect(texts).toEqual([
      ["fix", words],
      ["heading", words],
      ["value", words],
      ["count", words],
      ["heading", words],
      ["examples-note", words],
      ["place", words],
      ["folder", words],
      ["snippet", words],
    ]);
    expect(
      inside.flatMap((e) => [...e.attributes.values()]).join(),
    ).not.toContain("img");
  });
});

describe("the keyboard in the open flag", () => {
  it("leaves the fix and the examples as ordinary Tab stops", async () => {
    const panel = await openFlag();
    expect(tabStops(panel.flagButtons())).toEqual([-1, 0, -1]);
    for (const button of [panel.fix(), ...panel.examples()]) {
      // The stand-in's default; nothing may take a button out of the Tab order.
      expect(button?.tabIndex).toBe(-1);
      expect(press(button, { key: "ArrowDown" })).toBe(false);
      expect(press(button, { key: "Home" })).toBe(false);
    }
  });

  it("stays on the fix or the same example when the examples change", async () => {
    const panel = await openFlag();
    for (const chosen of [panel.fix(), panel.examples()[1]]) {
      chosen?.focus();
      panel.send(
        about(1, { examples: examples(4, { heading: "Other examples" }) }),
      );
      expect(panel.page.activeElement).toBe(chosen);
    }
  });

  it("goes to the flag's button when its button is gone", async () => {
    const panel = await openFlag();
    panel.examples()[1]?.focus();
    panel.send(about(1, { examples: examples(1) }));
    expect(panel.page.activeElement).toBe(panel.flagButtons()[1]);
    panel.fix()?.focus();
    panel.send(about(1, { apply: undefined }));
    expect(panel.page.activeElement).toBe(panel.flagButtons()[1]);
  });

  it("goes to the flag's button when the cursor moves to another flag", async () => {
    const panel = await openFlag();
    panel.examples()[0]?.focus();
    panel.send({ kind: "current", list: 1, current: 2 });
    expect(panel.page.activeElement).toBe(panel.flagButtons()[1]);
    expect(tabStops(panel.flagButtons())).toEqual([-1, 0, -1]);
  });

  it("is never taken into the panel", async () => {
    const panel = await openFlag();
    panel.fix()?.focus();
    panel.examples()[1]?.focus();
    // The keyboard has moved to the editor since.
    panel.page.focused = false;
    const fix = panel.fix();
    const [first] = panel.examples();
    const focuses = () => [fix?.focuses.length, first?.focuses.length];
    panel.send(about(1, { examples: examples(1) }));
    panel.send(flags(3, { list: 2, current: 1 }));
    expect(panel.flagButtons().flatMap((b) => b.focuses)).toEqual([]);
    panel.send(about(1, { apply: undefined }, 2));
    panel.send({ kind: "current", list: 2, current: 0 });
    expect(panel.flagButtons().flatMap((b) => b.focuses)).toEqual([]);
    expect(focuses()).toEqual([1, 0]);
  });
});

describe("a new list with the same flag open", () => {
  it("holds the old part in place, and its buttons post nothing", async () => {
    const panel = await openFlag();
    const part = panel.part();
    const fix = panel.fix();
    const [first] = panel.examples();
    panel.page.scrollY = 40;
    panel.send(flags(3, { list: 2, current: 1 }));
    expect(panel.part()).toBe(part);
    expect(panel.all("li")[1]?.children[1]).toBe(part);
    expect(panel.page.scrollY).toBe(40);
    expect(controls(panel.flagButtons())[1]).toBe(part?.attributes.get("id"));
    fix?.fire("click");
    first?.fire("click");
    panel.send(about(1));
    expect(panel.posts()).toEqual([]);
    panel.send(about(1, {}, 2));
    expect(panel.part()).toBe(part);
    fix?.fire("click");
    first?.fire("click");
    expect(panel.posts()).toEqual([
      { kind: "apply", list: 2, index: 1 },
      { kind: "open", list: 2, index: 1, example: 0 },
    ]);
  });

  it("follows the flag to its new place in the list", async () => {
    const panel = await openFlag();
    const part = panel.part();
    const moved = flags(3, { list: 2, current: 0 });
    panel.send({ ...moved, flags: [flag("Flag 1"), flag("Flag 2")] });
    expect(panel.all("li")[0]?.children[1]).toBe(part);
    expect(part?.attributes.get("aria-labelledby")).toBe(
      panel.flagButtons()[0]?.children[0]?.attributes.get("id"),
    );
    panel.send(about(0, {}, 2));
    panel.fix()?.fire("click");
    expect(panel.posts()).toEqual([{ kind: "apply", list: 2, index: 0 }]);
  });

  it("keeps the keyboard on the held button", async () => {
    const panel = await openFlag();
    const second = panel.examples()[1];
    second?.focus();
    panel.send(flags(3, { list: 2, current: 1 }));
    expect(panel.page.activeElement).toBe(second);
    expect(second?.focuses.at(-1)).toEqual({ preventScroll: true });
    expect(tabStops(panel.flagButtons())).toEqual([-1, 0, -1]);
    panel.send(flags(3, { list: 3, current: 1 }));
    expect(panel.page.activeElement).toBe(second);
  });

  it.each<[string, object]>([
    ["another page", { page: "other.md" }],
    ["no flag at the cursor", { current: undefined }],
    ["another flag at the cursor", { current: 2 }],
    [
      "a changed name",
      { flags: [flag("Flag 0"), flag("Changed"), flag("Flag 2")] },
    ],
    [
      "changed rows",
      {
        flags: [
          flag("Flag 0"),
          { ...flag("Flag 1"), rows: [{ label: "You wrote", text: "logon" }] },
          flag("Flag 2"),
        ],
      },
    ],
  ])("drops the old part for %s", async (_what, change) => {
    const panel = await openFlag();
    panel.fix()?.focus();
    panel.send(flags(3, { list: 2, current: 1, ...change }));
    expect(panel.part()).toBeUndefined();
    expect(controls(panel.flagButtons())).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    // The keyboard was in the part, so it goes to the flag's button.
    expect(panel.page.activeElement).toBe(panel.flagButtons()[1]);
  });

  it("gives the keyboard to the last flag when the open one is gone", async () => {
    const panel = await openFlag();
    panel.fix()?.focus();
    panel.send(flags(1, { list: 2 }));
    expect(panel.page.activeElement).toBe(panel.flagButtons()[0]);
    panel.send(flags(0, { list: 3 }));
    expect(panel.page.activeElement).toBeNull();
  });
});

describe("Apply and Dismiss", () => {
  const rowOf = (panel: Awaited<ReturnType<typeof openFlag>>) =>
    panel.byClass("actions")[0]?.children.map((button) => button.textContent);
  const dismissOf = (panel: Awaited<ReturnType<typeof openFlag>>) =>
    panel.byClass("dismiss")[0];

  afterEach(() => {
    vi.useRealTimers();
  });

  it("are side by side in one row, Apply first", async () => {
    const panel = await openFlag({ dismiss: "Dismiss" });
    expect(rowOf(panel)).toEqual(["Apply", "Dismiss"]);
    expect(dismissOf(panel)?.type).toBe("button");
  });

  it("can each be missing, and the row goes when both are", async () => {
    const panel = await openFlag({ apply: undefined, dismiss: "Dismiss" });
    expect(rowOf(panel)).toEqual(["Dismiss"]);
    const dismiss = dismissOf(panel);
    panel.send(about(1, { dismiss: "Dismiss" }));
    expect(rowOf(panel)).toEqual(["Apply", "Dismiss"]);
    expect(dismissOf(panel)).toBe(dismiss);
    panel.send(about(1));
    expect(rowOf(panel)).toEqual(["Apply"]);
    panel.send(about(1, { apply: undefined }));
    expect(panel.byClass("actions")).toEqual([]);
    panel.send(about(1, { dismiss: "Dismiss" }));
    expect(panel.part()?.children.map((child) => child.className)).toEqual([
      "actions",
      "counts",
      "examples",
    ]);
  });

  it("posts one dismissal for two clicks", async () => {
    const panel = await openFlag({ dismiss: "Dismiss" });
    dismissOf(panel)?.fire("click");
    dismissOf(panel)?.fire("click");
    expect(panel.posts()).toEqual([{ kind: "dismiss", list: 1, index: 1 }]);
  });

  it("lets Dismiss work again after 2 seconds", async () => {
    vi.useFakeTimers();
    const panel = await openFlag({ dismiss: "Dismiss" });
    dismissOf(panel)?.fire("click");
    vi.advanceTimersByTime(1_999);
    dismissOf(panel)?.fire("click");
    expect(panel.posts()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    dismissOf(panel)?.fire("click");
    expect(panel.posts()).toHaveLength(2);
  });

  it("lets Dismiss work again when the flag is shown again", async () => {
    vi.useFakeTimers();
    const panel = await openFlag({ dismiss: "Dismiss" });
    dismissOf(panel)?.fire("click");
    vi.advanceTimersByTime(1_500);
    panel.send(about(1, { dismiss: "Dismiss" }));
    dismissOf(panel)?.fire("click");
    expect(panel.posts()).toHaveLength(2);
    // The first click's wait must not end the second one's early.
    vi.advanceTimersByTime(600);
    dismissOf(panel)?.fire("click");
    expect(panel.posts()).toHaveLength(2);
  });

  it("posts nothing while the part is held for a new list", async () => {
    const panel = await openFlag({ dismiss: "Dismiss" });
    const dismiss = dismissOf(panel);
    panel.send(flags(3, { list: 2, current: 1 }));
    dismiss?.fire("click");
    expect(panel.posts()).toEqual([]);
  });

  it("keeps the keyboard on Dismiss, or gives it to the flag", async () => {
    const panel = await openFlag({ dismiss: "Dismiss" });
    const dismiss = dismissOf(panel);
    dismiss?.focus();
    panel.send(about(1, { apply: undefined, dismiss: "Dismiss" }));
    expect(panel.page.activeElement).toBe(dismiss);
    panel.send(about(1));
    expect(panel.page.activeElement).toBe(panel.flagButtons()[1]);
  });
});
