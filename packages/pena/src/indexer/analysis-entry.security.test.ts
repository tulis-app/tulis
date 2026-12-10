import { expectFasterThan } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import { MAX_OBSERVATIONS_PER_EXTRACTOR } from "../extract/observation.js";
import {
  MAX_TEMPLATES_PER_DOC,
  MAX_TEMPLATE_LENGTH,
} from "../templates/template-types.js";
import { MAX_STORED_OBSERVATIONS, parseDocAnalysis } from "./analysis-entry.js";

type Json = Record<string, unknown>;

function observation(index: number): Json {
  return {
    dimension: "term.sign-in",
    value: "log-in",
    range: { start: index, end: index + 1 },
    line: 1,
    text: "Use log-in.",
  };
}

function doc(extra: Json = {}): Json {
  return {
    kind: "analysed",
    syntax: "markdown",
    observations: [],
    titleHeadings: [],
    wordCase: [],
    wordForms: [],
    problems: [],
    templates: [],
    ...extra,
  };
}

function sortedKeys(count: number): string[] {
  return Array.from(
    { length: count },
    (_, i) => "k" + String(i).padStart(6, "0"),
  );
}

describe("count limits", () => {
  it("derives the observation limit from the built-in extractors", () => {
    expect(MAX_STORED_OBSERVATIONS % MAX_OBSERVATIONS_PER_EXTRACTOR).toBe(0);
    expect(MAX_STORED_OBSERVATIONS).toBeGreaterThan(
      MAX_OBSERVATIONS_PER_EXTRACTOR,
    );
  });

  it("accepts observations at the limit and refuses one more", () => {
    const item = observation(0);
    const list = new Array<Json>(MAX_STORED_OBSERVATIONS).fill(item);
    expect(parseDocAnalysis(doc({ observations: list }))).toBeDefined();
    const over = [...list, item];
    expect(parseDocAnalysis(doc({ observations: over }))).toBeUndefined();
  });

  it("accepts 10,000 word-case entries and refuses one more", () => {
    const entries = sortedKeys(10_001).map((key) => [key, 1, 1]);
    const atLimit = entries.slice(0, 10_000);
    expect(parseDocAnalysis(doc({ wordCase: atLimit }))).toBeDefined();
    expect(parseDocAnalysis(doc({ wordCase: entries }))).toBeUndefined();
  });

  it("accepts 10,000 word-form entries and refuses one more", () => {
    const keys = sortedKeys(10_001);
    const wordCase = keys.map((key) => [key, 1, 0]);
    const forms = keys.map((key) => [key, key, 1, 0, 0]);
    expect(
      parseDocAnalysis(
        doc({
          wordCase: wordCase.slice(0, 10_000),
          wordForms: forms.slice(0, 10_000),
        }),
      ),
    ).toBeDefined();
    // Word case stays at its own limit, so only the form limit can refuse this.
    expect(
      parseDocAnalysis(
        doc({ wordCase: wordCase.slice(0, 10_000), wordForms: forms }),
      ),
    ).toBeUndefined();
  });

  it("accepts 200 frontmatter fields and refuses one more", () => {
    const fields = sortedKeys(201).map((key) => [key, "v"]);
    const make = (list: unknown[]): Json =>
      doc({ frontmatter: { format: "toml", fields: list } });
    expect(parseDocAnalysis(make(fields.slice(0, 200)))).toBeDefined();
    expect(parseDocAnalysis(make(fields))).toBeUndefined();
  });

  it("accepts 50 title keys and refuses one more", () => {
    const keys = sortedKeys(51);
    const make = (list: string[]): Json =>
      doc({
        observations: [
          { ...observation(0), dimension: "heading.case.h1", value: "title" },
        ],
        titleHeadings: [{ observation: 0, keys: list }],
      });
    expect(parseDocAnalysis(make(keys.slice(0, 50)))).toBeDefined();
    expect(parseDocAnalysis(make(keys))).toBeUndefined();
  });

  it("refuses more problems than extractors and kinds allow", () => {
    const problems = Array.from({ length: 1000 }, (_, i) => ({
      extractorId: "term.n" + String(i),
      kind: "threw",
      count: 1,
    }));
    expect(parseDocAnalysis(doc({ problems }))).toBeUndefined();
  });

  it("refuses more title headings than observations", () => {
    const titleHeadings = [
      { observation: 0, keys: ["a"] },
      { observation: 1, keys: ["a"] },
    ];
    expect(parseDocAnalysis(doc({ titleHeadings }))).toBeUndefined();
  });
});

describe("hostile data", () => {
  it("refuses deep nesting in a field value, fast", () => {
    let nested: unknown[] = [];
    const root = nested;
    for (let i = 0; i < 100_000; i++) {
      const next: unknown[] = [];
      nested.push(next);
      nested = next;
    }
    const refuseAll = (): unknown[] => [
      parseDocAnalysis(
        doc({ frontmatter: { format: "yaml", fields: [["a", root]] } }),
      ),
      parseDocAnalysis(
        doc({ observations: [{ ...observation(0), text: root }] }),
      ),
      parseDocAnalysis(doc({ extra: root })),
    ];
    expect(refuseAll()).toEqual([undefined, undefined, undefined]);
    // Guard: alone on a quiet Mac this takes 0.02 ms, and a walk of the 100,000
    // levels would still be quick, so the limit only catches a gross blow-up.
    expectFasterThan(refuseAll, 50, { label: "deep nesting", runs: 3 });
  });

  it.each(["__proto__", "constructor", "prototype"])(
    "refuses %s as an extra own key at every level",
    (name) => {
      const withName = (text: string): unknown =>
        JSON.parse(text.replace("NAME", name));
      const top = withName(
        '{"kind":"skipped","syntax":"mdx","reason":"too-deep","NAME":{"x":1}}',
      );
      expect(parseDocAnalysis(top)).toBeUndefined();
      const inner = withName(
        '{"kind":"analysed","syntax":"mdx","observations":[{"dimension":"term.a","value":"v","range":{"start":0,"end":1,"NAME":1},"line":1,"text":""}],"titleHeadings":[],"wordCase":[],"problems":[]}',
      );
      expect(parseDocAnalysis(inner)).toBeUndefined();
    },
  );

  it.each(["__proto__", "constructor", "prototype"])(
    "keeps %s as plain data in a frontmatter key",
    (name) => {
      const fields = JSON.parse(`[["${name}","v"]]`) as unknown;
      const result = parseDocAnalysis(
        doc({ frontmatter: { format: "yaml", fields } }),
      );
      expect(result?.kind === "analysed" && result.frontmatter?.fields).toEqual(
        [[name, "v"]],
      );
      expect(Object.getPrototypeOf({}) as unknown).toBe(Object.prototype);
      expect(({} as Json)["polluted"]).toBeUndefined();
    },
  );

  it("does not read inherited keys", () => {
    const inherited = Object.create({
      kind: "skipped",
      syntax: "mdx",
      reason: "too-deep",
    }) as unknown;
    expect(parseDocAnalysis(inherited)).toBeUndefined();
  });

  it("accepts an object without a prototype", () => {
    const json = Object.assign(Object.create(null) as Json, doc());
    expect(parseDocAnalysis(json)).toBeDefined();
  });

  it("parses a large valid entry quickly", () => {
    const observations = Array.from({ length: 50_000 }, (_, i) =>
      observation(i),
    );
    const input = JSON.parse(JSON.stringify(doc({ observations }))) as unknown;
    const result = parseDocAnalysis(input);
    expect(result?.kind === "analysed" && result.observations.length).toBe(
      50_000,
    );
    // Alone on a quiet Mac: about 26 ms. The limit is at least 20 times that.
    expectFasterThan(() => parseDocAnalysis(input), 600, {
      label: "50,000 observations",
      runs: 3,
    });
  });
});

describe("templates", () => {
  const TEXT = "Open the portal and sign in.";
  const refusedTemplate = (template: unknown): void => {
    expect(parseDocAnalysis(doc({ templates: [template] }))).toBeUndefined();
  };

  it("accepts good templates, frozen", () => {
    const result = parseDocAnalysis(
      doc({
        templates: [
          [TEXT, 1, [], 0, 10],
          [TEXT, 7, [0, 4, 9, 15], 3, 40],
          [TEXT, 2, [0, 4, 4, 8], 5, 6],
        ],
      }),
    );
    if (result?.kind !== "analysed") throw new Error("expected analysed");
    expect(result.templates).toEqual([
      [TEXT, 1, [], 0, 10],
      [TEXT, 7, [0, 4, 9, 15], 3, 40],
      [TEXT, 2, [0, 4, 4, 8], 5, 6],
    ]);
    expect(Object.isFrozen(result.templates)).toBe(true);
    expect(Object.isFrozen(result.templates[1])).toBe(true);
    expect(Object.isFrozen(result.templates[1]?.[2])).toBe(true);
  });

  it("accepts text of any characters and exactly the longest length", () => {
    const odd = "\ttab \u0001 \ud83d\ude00 \u0645";
    expect(
      parseDocAnalysis(doc({ templates: [[odd, 1, [], 0, 10]] })),
    ).toBeDefined();
    const longest = "x".repeat(MAX_TEMPLATE_LENGTH);
    expect(
      parseDocAnalysis(doc({ templates: [[longest, 1, [0, 500], 0, 600]] })),
    ).toBeDefined();
  });

  it("refuses a missing templates field and a non-list", () => {
    const data = doc();
    delete data["templates"];
    expect(parseDocAnalysis(data)).toBeUndefined();
    for (const value of [null, {}, "x", 1]) {
      expect(parseDocAnalysis(doc({ templates: value }))).toBeUndefined();
    }
  });

  it("refuses a tuple of the wrong length or kind", () => {
    refusedTemplate([TEXT, 1]);
    refusedTemplate([TEXT, 1, [], 0]);
    refusedTemplate([TEXT, 1, [], 0, 10, 11]);
    refusedTemplate([TEXT, 1, []]);
    refusedTemplate([]);
    refusedTemplate({ 0: TEXT, 1: 1, 2: [], 3: 0, 4: 10, length: 5 });
    refusedTemplate(TEXT);
  });

  it("refuses empty or too long text, or text that is not a string", () => {
    refusedTemplate(["", 1, [], 0, 10]);
    refusedTemplate(["x".repeat(MAX_TEMPLATE_LENGTH + 1), 1, [], 0, 10]);
    refusedTemplate([5, 1, [], 0, 10]);
    refusedTemplate([null, 1, [], 0, 10]);
  });

  it("refuses a line that is not a positive safe integer", () => {
    for (const line of [0, 1.5, -1, "1", null, Number.MAX_SAFE_INTEGER + 1]) {
      refusedTemplate([TEXT, line, [], 0, 10]);
    }
  });

  it("refuses an odd number of name offsets", () => {
    refusedTemplate([TEXT, 1, [0], 0, 10]);
    refusedTemplate([TEXT, 1, [0, 4, 6], 0, 10]);
    refusedTemplate([TEXT, 1, "0,4", 0, 10]);
    refusedTemplate([TEXT, 1, null, 0, 10]);
  });

  it("refuses a pair with start at or after end", () => {
    refusedTemplate([TEXT, 1, [4, 4], 0, 10]);
    refusedTemplate([TEXT, 1, [5, 4], 0, 10]);
  });

  it("refuses an end beyond the text", () => {
    refusedTemplate([TEXT, 1, [0, TEXT.length + 1], 0, 10]);
    refusedTemplate([TEXT, 1, [TEXT.length, TEXT.length + 1], 0, 10]);
    expect(
      parseDocAnalysis(
        doc({ templates: [[TEXT, 1, [0, TEXT.length], 0, 10]] }),
      ),
    ).toBeDefined();
  });

  it("refuses overlapping or unsorted pairs", () => {
    refusedTemplate([TEXT, 1, [0, 5, 4, 8], 0, 10]);
    refusedTemplate([TEXT, 1, [5, 8, 0, 4], 0, 10]);
    refusedTemplate([TEXT, 1, [0, 4, 0, 4], 0, 10]);
  });

  it("refuses offsets that are not whole, safe, non-negative numbers", () => {
    for (const bad of [1.5, -1, "1", null, Number.MAX_SAFE_INTEGER + 1]) {
      refusedTemplate([TEXT, 1, [bad, 4], 0, 10]);
      refusedTemplate([TEXT, 1, [0, bad], 0, 10]);
    }
  });

  it("accepts the most templates and refuses one more", () => {
    const item = [TEXT, 1, [], 0, 10];
    const atLimit = new Array<unknown>(MAX_TEMPLATES_PER_DOC).fill(item);
    expect(parseDocAnalysis(doc({ templates: atLimit }))).toBeDefined();
    expect(
      parseDocAnalysis(doc({ templates: [...atLimit, item] })),
    ).toBeUndefined();
  });
});

describe("template source offsets", () => {
  const TEXT = "Open the portal and sign in.";
  const withOffsets = (start: unknown, end: unknown): Json =>
    doc({ templates: [[TEXT, 1, [], start, end]] });

  it("accepts a start before the end", () => {
    expect(parseDocAnalysis(withOffsets(0, 1))).toBeDefined();
    expect(parseDocAnalysis(withOffsets(40, 90))).toBeDefined();
  });

  it("refuses a negative start or end", () => {
    expect(parseDocAnalysis(withOffsets(-1, 5))).toBeUndefined();
    expect(parseDocAnalysis(withOffsets(0, -5))).toBeUndefined();
  });

  it("refuses offsets that are not whole safe numbers", () => {
    for (const bad of [1.5, "1", null, Number.MAX_SAFE_INTEGER + 1, NaN]) {
      expect(parseDocAnalysis(withOffsets(bad, 90))).toBeUndefined();
      expect(parseDocAnalysis(withOffsets(0, bad))).toBeUndefined();
    }
  });

  it("refuses a start at or after the end", () => {
    expect(parseDocAnalysis(withOffsets(5, 5))).toBeUndefined();
    expect(parseDocAnalysis(withOffsets(6, 5))).toBeUndefined();
  });
});
