import { afterEach, describe, expect, it, vi } from "vitest";

import {
  FakeDocument,
  FakeWindow,
  type FakeElement,
} from "./test-support/dom.js";

async function openPanel() {
  const page = new FakeDocument();
  const frame = new FakeWindow(page);
  const posted: unknown[] = [];
  vi.stubGlobal("document", page);
  vi.stubGlobal("window", frame);
  vi.stubGlobal("acquireVsCodeApi", () => ({
    postMessage: (message: unknown) => {
      posted.push(message);
    },
  }));
  vi.resetModules();
  await import("./panel.js");
  const all = () => page.main.all();
  const byTag = (tag: string) => all().filter((e) => e.tag === tag);
  const byClass = (name: string) => all().filter((e) => e.className === name);
  const items = () => byClass("pair-list")[0]?.children ?? [];
  return {
    page,
    byTag,
    byClass,
    items,
    send: (data: unknown) => {
      frame.send(data);
    },
    posts: () => posted.slice(1),
    question: () => byClass("question")[0],
    asked: () => byClass("question")[0]?.all().filter(isButton) ?? [],
    listed: (place: number) => items()[place]?.all().filter(isButton) ?? [],
    details: () => byTag("details")[0],
    summary: () => byTag("summary")[0],
    notes: [],
  };
}

const isButton = (element: FakeElement) => element.tag === "button";

function pair(words: string, change: object = {}) {
  return {
    words,
    about: "3 sentences, 10 pages",
    example: [`"One ${words}."`, `"Two ${words}."`],
    ...change,
  };
}

const NAMES = ["click, select", "log in, sign in", "remove, delete"];

function message(
  names: readonly string[] = NAMES,
  change: { set?: number; pair?: number | undefined; pairs?: unknown[] } = {},
) {
  return {
    kind: "pairs",
    pairs: {
      set: change.set ?? 1,
      question: {
        heading: "Do these mean the same?",
        pair: "pair" in change ? change.pair : names.length > 0 ? 0 : undefined,
      },
      heading: "Suggested word pairs",
      answers: { yes: "Yes", no: "No", later: "Not now" },
      pairs: change.pairs ?? names.map((name) => pair(name)),
    },
  };
}

const flagList = {
  kind: "flags",
  list: 1,
  page: "guide.md",
  summary: "1 flag",
  notes: [],
  flags: [{ name: "Flag", about: "line 1", rows: [{ label: "a", text: "b" }] }],
};

const words = (elements: FakeElement[]) => elements.map((e) => e.textContent);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the word pairs", () => {
  it("shows the question and then the list, closed", async () => {
    const panel = await openPanel();
    panel.send(flagList);
    panel.send(message());
    const [flagsArea, pairsArea] = panel.page.main.children;
    expect(flagsArea?.contains(panel.byClass("flags")[0] ?? flagsArea)).toBe(
      true,
    );
    const part = pairsArea?.children[0];
    expect(part?.className).toBe("pairs");
    expect(part?.children.map((child) => child.tag)).toEqual([
      "div",
      "details",
    ]);
    expect(
      panel.question()?.children.map((e) => [e.tag, e.textContent]),
    ).toEqual([
      ["h2", "Do these mean the same?"],
      ["p", "click, select"],
      ["p", "3 sentences, 10 pages"],
      ["p", '"One click, select."'],
      ["p", '"Two click, select."'],
      ["div", "YesNoNot now"],
    ]);
    expect(panel.details()?.open).toBe(false);
    expect(panel.summary()?.textContent).toBe("Suggested word pairs");
    expect(panel.details()?.children[0]).toBe(panel.summary());
    expect(panel.items()).toHaveLength(3);
    expect(panel.items()[1]?.textContent).toBe(
      "log in, sign in3 sentences, 10 pagesYesNo",
    );
    for (const button of panel.byTag("button")) {
      if (button.className === "answer") {
        expect(button.type).toBe("button");
      }
    }
  });

  it("names the question's group and the list's buttons", async () => {
    const panel = await openPanel();
    panel.send(message());
    const group = panel.question();
    expect(group?.attributes.get("role")).toBe("group");
    const ids = group?.attributes.get("aria-labelledby")?.split(" ");
    expect(
      ids?.map(
        (id) =>
          panel.page.main.all().find((e) => e.attributes.get("id") === id)
            ?.textContent,
      ),
    ).toEqual(["Do these mean the same?", "click, select"]);
    expect(panel.listed(0).map((b) => b.attributes.get("aria-label"))).toEqual([
      "Yes: click, select",
      "No: click, select",
    ]);
    expect(panel.asked().map((b) => b.attributes.get("aria-label"))).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("shows nothing when there are no pairs", async () => {
    const panel = await openPanel();
    panel.send(message([]));
    expect(panel.byClass("pairs")).toEqual([]);
    panel.send(message());
    expect(panel.byClass("pairs")).toHaveLength(1);
    panel.send(message([]));
    expect(panel.byClass("pairs")).toEqual([]);
  });

  it("asks nothing without a question, and draws no empty lines", async () => {
    const panel = await openPanel();
    panel.send(message(NAMES, { pair: undefined }));
    expect(panel.question()).toBeUndefined();
    expect(panel.items()).toHaveLength(3);
    panel.send(
      message(["a"], {
        pairs: [pair("a, b", { about: "", example: ["", ""] })],
      }),
    );
    expect(panel.question()?.children.map((e) => e.tag)).toEqual([
      "h2",
      "p",
      "div",
    ]);
    expect(panel.items()[0]?.children.map((e) => e.tag)).toEqual(["p", "div"]);
  });

  it("stays when a message takes the place of the flags", async () => {
    const panel = await openPanel();
    panel.send(flagList);
    panel.send(message());
    const [button] = panel.listed(0);
    button?.focus();
    panel.send({ kind: "message", text: "Not checked." });
    panel.send(flagList);
    expect(panel.listed(0)[0]).toBe(button);
    expect(panel.page.activeElement).toBe(button);
  });

  it("stays open or closed as the writer left it", async () => {
    const panel = await openPanel();
    panel.send(message());
    const details = panel.details();
    if (details !== undefined) {
      details.open = true;
    }
    panel.send(message(NAMES.slice(1), { set: 2 }));
    expect(panel.details()).toBe(details);
    expect(details?.open).toBe(true);
    if (details !== undefined) {
      details.open = false;
    }
    panel.send(message(NAMES, { set: 3 }));
    expect(panel.details()?.open).toBe(false);
  });

  it("posts the answer with the set and the pair's place", async () => {
    const panel = await openPanel();
    const answers: [number, () => FakeElement | undefined][] = [
      [1, () => panel.asked()[0]],
      [2, () => panel.asked()[1]],
      [3, () => panel.asked()[2]],
      [4, () => panel.listed(2)[1]],
    ];
    for (const [set, button] of answers) {
      panel.send(message(NAMES, { set, pair: 1 }));
      button()?.fire("click");
    }
    expect(panel.posts()).toEqual([
      { kind: "answer", set: 1, pair: 1, answer: "yes" },
      { kind: "answer", set: 2, pair: 1, answer: "no" },
      { kind: "answer", set: 3, pair: 1, answer: "later" },
      { kind: "answer", set: 4, pair: 2, answer: "no" },
    ]);
  });

  it("posts once until the next message", async () => {
    const panel = await openPanel();
    panel.send(message());
    panel.listed(0)[0]?.fire("click");
    panel.listed(0)[0]?.fire("click");
    panel.listed(1)[1]?.fire("click");
    panel.asked()[0]?.fire("click");
    expect(panel.posts()).toHaveLength(1);
    panel.send(message(NAMES, { set: 2 }));
    panel.listed(0)[0]?.fire("click");
    expect(panel.posts()[1]).toEqual({
      kind: "answer",
      set: 2,
      pair: 0,
      answer: "yes",
    });
  });

  it("shows hostile words as text and builds nothing from them", async () => {
    const hostile = `<img src=x onerror=alert(1)>[a](command:x)${"w".repeat(900)}`;
    const panel = await openPanel();
    panel.send({
      kind: "pairs",
      pairs: {
        set: 1,
        question: { heading: hostile, pair: 0 },
        heading: hostile,
        answers: { yes: hostile, no: hostile, later: hostile },
        pairs: [{ words: hostile, about: hostile, example: [hostile] }],
      },
    });
    const inside = panel.byClass("pairs")[0]?.all() ?? [];
    expect(new Set(inside.map((e) => e.tag))).toEqual(
      new Set(["div", "details", "summary", "h2", "p", "ul", "li", "button"]),
    );
    const texts = inside.filter((e) => typeof e.nodes[0] === "string");
    expect(new Set(words(texts))).toEqual(new Set([hostile]));
    const attributes = inside.flatMap((e) =>
      [...e.attributes].filter(([name]) => name !== "aria-label"),
    );
    expect(attributes.join()).not.toContain("img");
  });

  it("draws 500 pairs quickly, twice", async () => {
    const panel = await openPanel();
    const names = Array.from({ length: 500 }, (_, i) => `word ${String(i)}, x`);
    const start = performance.now();
    panel.send(message(names));
    panel.send(message(names.slice(1), { set: 2 }));
    expect(performance.now() - start).toBeLessThan(1_000);
    expect(panel.items()).toHaveLength(499);
  });
});

describe("the keyboard in the word pairs", () => {
  async function shown(change: { pair?: number | undefined } = {}) {
    const panel = await openPanel();
    panel.send(message(NAMES, change));
    return panel;
  }

  it("goes to the same button of the pair now in that place", async () => {
    const panel = await openPanel();
    // Two pairs follow, so the next one is not also the last one.
    panel.send(message([...NAMES, "show, display"]));
    panel.listed(1)[1]?.focus();
    panel.page.scrollY = 40;
    panel.send(
      message(["click, select", "remove, delete", "show, display"], { set: 2 }),
    );
    const next = panel.listed(1)[1];
    expect(panel.page.activeElement).toBe(next);
    expect(next?.focuses).toEqual([{ preventScroll: true }]);
    expect(panel.page.scrollY).toBe(40);
  });

  it("goes to the last pair when the last one was answered", async () => {
    const panel = await shown();
    panel.listed(2)[0]?.focus();
    panel.send(message(NAMES.slice(0, 2), { set: 2 }));
    expect(panel.page.activeElement).toBe(panel.listed(1)[0]);
  });

  it("stays with a pair that still waits when the order changes", async () => {
    const panel = await shown();
    panel.listed(2)[1]?.focus();
    panel.send(message([...NAMES].reverse(), { set: 2 }));
    expect(panel.page.activeElement).toBe(panel.listed(0)[1]);
  });

  it("goes to the new question's first button", async () => {
    const panel = await shown();
    panel.asked()[1]?.focus();
    panel.send(message(NAMES.slice(1), { set: 2 }));
    expect(panel.page.activeElement).toBe(panel.asked()[0]);
  });

  it("stays on the button when the question is the same", async () => {
    const panel = await shown();
    panel.asked()[2]?.focus();
    panel.send(message(NAMES, { set: 2 }));
    expect(panel.page.activeElement).toBe(panel.asked()[2]);
  });

  it("goes to the summary when no question is left", async () => {
    const panel = await shown();
    panel.asked()[0]?.focus();
    panel.send(message(NAMES, { set: 2, pair: undefined }));
    expect(panel.page.activeElement).toBe(panel.summary());
  });

  type Panel = Awaited<ReturnType<typeof shown>>;

  it.each<[string, (panel: Panel) => FakeElement | undefined]>([
    ["the question", (panel) => panel.asked()[0]],
    ["the list", (panel) => panel.listed(0)[0]],
  ])(
    "goes to the flags from %s when no pair is left",
    async (_where, button) => {
      const panel = await shown();
      panel.send(flagList);
      button(panel)?.focus();
      panel.send(message([]));
      expect(panel.page.activeElement).toBe(panel.byClass("flag")[0]);
    },
  );

  it("goes to the status from the summary when nothing else is left", async () => {
    const panel = await openPanel();
    panel.send(message());
    panel.summary()?.focus();
    panel.send(message([]));
    expect(panel.byClass("status")).toEqual([panel.page.activeElement]);
  });

  it("names the list by the summary's words", async () => {
    const panel = await shown();
    const id = panel.summary()?.attributes.get("id");
    const list = panel.byClass("pair-list")[0];
    expect(id).toBeDefined();
    expect(list?.attributes.get("aria-labelledby")).toBe(id);
  });

  it("stays on the summary", async () => {
    const panel = await shown();
    const summary = panel.summary();
    summary?.focus();
    panel.send(message(NAMES.slice(1), { set: 2 }));
    expect(panel.page.activeElement).toBe(summary);
  });

  it("is never taken into the panel", async () => {
    const panel = await shown();
    panel.listed(0)[0]?.focus();
    // The keyboard has moved to the editor since.
    panel.page.focused = false;
    panel.send(message(NAMES.slice(1), { set: 2 }));
    expect(panel.byTag("button").flatMap((b) => b.focuses)).toEqual([]);
  });
});
