import { describe, expect, it } from "vitest";
import type {
  AnalysedDoc,
  DocAnalysis,
  SkippedAnalysis,
} from "./doc-analysis.js";
import { parseDocAnalysis } from "./analysis-entry.js";

type Json = Record<string, unknown>;

function analysed(): AnalysedDoc {
  return {
    kind: "analysed",
    syntax: "markdown",
    frontmatter: {
      format: "yaml",
      fields: [
        ["title", "Set up the app"],
        ["type", "guide"],
      ],
    },
    observations: [
      {
        dimension: "term.sign-in",
        value: "log-in",
        range: { start: 10, end: 16 },
        line: 2,
        text: "Use log-in to start.",
      },
      {
        dimension: "heading.case.h1",
        value: "title",
        range: { start: 0, end: 9 },
        line: 1,
        text: "Set Up The App",
      },
      {
        dimension: "heading.case.h2plus",
        value: "title",
        range: { start: 30, end: 44 },
        line: 5,
        text: "Install Docker Now",
      },
      {
        dimension: "heading.case.h2plus",
        value: "sentence",
        range: { start: 50, end: 60 },
        line: 7,
        text: "Next steps",
      },
    ],
    titleHeadings: [
      { observation: 1, keys: ["app", "set"] },
      { observation: 2, keys: ["docker"] },
    ],
    wordCase: [
      ["docker", 3, 1],
      ["tulis", 0, 7],
    ],
    wordForms: [["docker", "Docker", 3, 0, 0]],
    problems: [{ extractorId: "term.synonym", kind: "bad-finding", count: 2 }],
    templates: [],
  };
}

function viaJson(value: unknown): DocAnalysis | undefined {
  return parseDocAnalysis(JSON.parse(JSON.stringify(value)) as unknown);
}

/** A JSON copy of the analysed doc, changed by `edit`, then parsed. */
function parseEdited(edit: (json: Json) => void): DocAnalysis | undefined {
  const json = JSON.parse(JSON.stringify(analysed())) as Json;
  edit(json);
  return parseDocAnalysis(json);
}

function obs(json: Json, index = 0): Json {
  return (json["observations"] as Json[])[index] as Json;
}

function skipped(extra: Json = {}): unknown {
  return { kind: "skipped", syntax: "mdx", reason: "invalid-mdx", ...extra };
}

describe("round trip", () => {
  it("keeps a full analysed doc", () => {
    expect(viaJson(analysed())).toEqual(analysed());
  });

  it("parses a missing frontmatter key as undefined", () => {
    const doc: AnalysedDoc = { ...analysed(), frontmatter: undefined };
    const json = JSON.parse(JSON.stringify(doc)) as Json;
    expect(Object.hasOwn(json, "frontmatter")).toBe(false);
    const result = parseDocAnalysis(json);
    expect(result).toEqual(doc);
    expect(result?.kind === "analysed" && result.frontmatter).toBeUndefined();
  });

  it.each([
    "invalid-mdx",
    "too-deep",
    "non-english",
    "preparation-error",
  ] as const)("keeps a skipped doc (%s)", (reason) => {
    const doc: SkippedAnalysis = {
      kind: "skipped",
      syntax: "mdx",
      reason,
      message: "Unexpected end",
      line: 3,
      column: 9,
    };
    expect(viaJson(doc)).toEqual(doc);
  });

  it("keeps a skipped doc with no message, line or column", () => {
    const doc: SkippedAnalysis = {
      kind: "skipped",
      syntax: "markdown",
      reason: "non-english",
      message: undefined,
      line: undefined,
      column: undefined,
    };
    expect(viaJson(doc)).toEqual(doc);
  });

  it("returns a fresh copy without extra keys", () => {
    const json = JSON.parse(JSON.stringify(analysed())) as Json;
    const result = parseDocAnalysis(json);
    expect(result).not.toBe(json);
    if (result?.kind !== "analysed") {
      throw new Error("expected analysed");
    }
    expect(result.observations).not.toBe(json["observations"]);
    expect(result.observations[0]).not.toBe(obs(json));
    expect(Object.keys(result).sort()).toEqual([
      "frontmatter",
      "kind",
      "observations",
      "problems",
      "syntax",
      "templates",
      "titleHeadings",
      "wordCase",
      "wordForms",
    ]);
    expect(Object.keys(result.observations[0] ?? {}).sort()).toEqual([
      "dimension",
      "line",
      "range",
      "text",
      "value",
    ]);
  });

  it("returns a fresh copy of a skipped doc", () => {
    const json = skipped({ message: "x" }) as Json;
    const result = parseDocAnalysis(json);
    expect(result).not.toBe(json);
    expect(Object.keys(result ?? {}).sort()).toEqual([
      "column",
      "kind",
      "line",
      "message",
      "reason",
      "syntax",
    ]);
  });
});

describe("refuses", () => {
  it.each([null, undefined, 5, "text", true, [], [analysed()]])(
    "a non-object (%j)",
    (value) => {
      expect(parseDocAnalysis(value)).toBeUndefined();
    },
  );

  it("a wrong kind", () => {
    expect(parseEdited((j) => (j["kind"] = "other"))).toBeUndefined();
  });

  it("a wrong syntax", () => {
    expect(parseEdited((j) => (j["syntax"] = "rst"))).toBeUndefined();
  });

  it("an object with a non-plain prototype", () => {
    class Fake {
      kind = "skipped";
      syntax = "mdx";
      reason = "invalid-mdx";
    }
    expect(parseDocAnalysis(new Fake())).toBeUndefined();
  });

  describe("an extra key", () => {
    it("at the top", () => {
      expect(parseEdited((j) => (j["extra"] = 1))).toBeUndefined();
    });
    it("in an observation", () => {
      expect(parseEdited((j) => (obs(j)["extra"] = 1))).toBeUndefined();
    });
    it("in a range", () => {
      expect(
        parseEdited((j) => ((obs(j)["range"] as Json)["extra"] = 1)),
      ).toBeUndefined();
    });
    it("in a title heading", () => {
      expect(
        parseEdited(
          (j) => (((j["titleHeadings"] as Json[])[0] as Json)["extra"] = 1),
        ),
      ).toBeUndefined();
    });
    it("in frontmatter", () => {
      expect(
        parseEdited((j) => ((j["frontmatter"] as Json)["extra"] = 1)),
      ).toBeUndefined();
    });
    it("in a problem", () => {
      expect(
        parseEdited(
          (j) => (((j["problems"] as Json[])[0] as Json)["extra"] = 1),
        ),
      ).toBeUndefined();
    });
    it("in a skipped doc", () => {
      expect(parseDocAnalysis(skipped({ extra: 1 }))).toBeUndefined();
    });
    it("in a skipped doc that holds analysed fields", () => {
      expect(parseDocAnalysis(skipped({ observations: [] }))).toBeUndefined();
    });
  });

  describe("a missing key", () => {
    it("observations", () => {
      expect(parseEdited((j) => delete j["observations"])).toBeUndefined();
    });
    it("text in an observation", () => {
      expect(parseEdited((j) => delete obs(j)["text"])).toBeUndefined();
    });
    it("reason in a skipped doc", () => {
      expect(
        parseDocAnalysis({ kind: "skipped", syntax: "mdx" }),
      ).toBeUndefined();
    });
  });

  describe("a wrong type", () => {
    it("frontmatter null", () => {
      expect(parseEdited((j) => (j["frontmatter"] = null))).toBeUndefined();
    });
    it("frontmatter format", () => {
      expect(
        parseEdited((j) => ((j["frontmatter"] as Json)["format"] = "json")),
      ).toBeUndefined();
    });
    it("frontmatter fields as an object", () => {
      expect(
        parseEdited((j) => ((j["frontmatter"] as Json)["fields"] = {})),
      ).toBeUndefined();
    });
    it("a frontmatter pair of three", () => {
      expect(
        parseEdited(
          (j) => ((j["frontmatter"] as Json)["fields"] = [["a", "b", "c"]]),
        ),
      ).toBeUndefined();
    });
    it("a frontmatter value that is a number", () => {
      expect(
        parseEdited((j) => ((j["frontmatter"] as Json)["fields"] = [["a", 1]])),
      ).toBeUndefined();
    });
    it("a frontmatter value over 1000 characters", () => {
      const fields = (value: string): unknown => [["a", value]];
      expect(
        parseEdited(
          (j) =>
            ((j["frontmatter"] as Json)["fields"] = fields("v".repeat(1000))),
        ),
      ).toBeDefined();
      expect(
        parseEdited(
          (j) =>
            ((j["frontmatter"] as Json)["fields"] = fields("v".repeat(1001))),
        ),
      ).toBeUndefined();
    });
    it("a frontmatter key over 1000 characters", () => {
      expect(
        parseEdited(
          (j) =>
            ((j["frontmatter"] as Json)["fields"] = [["k".repeat(1001), "v"]]),
        ),
      ).toBeUndefined();
    });
    it("duplicate frontmatter keys", () => {
      expect(
        parseEdited(
          (j) =>
            ((j["frontmatter"] as Json)["fields"] = [
              ["a", "1"],
              ["a", "2"],
            ]),
        ),
      ).toBeUndefined();
    });
    it("observations as an object", () => {
      expect(parseEdited((j) => (j["observations"] = {}))).toBeUndefined();
    });
    it("an observation that is an array", () => {
      expect(parseEdited((j) => (j["observations"] = [[]]))).toBeUndefined();
    });
    it("a range that is an array", () => {
      expect(parseEdited((j) => (obs(j)["range"] = [1, 2]))).toBeUndefined();
    });
    it("a numeric value", () => {
      expect(parseEdited((j) => (obs(j)["value"] = 5))).toBeUndefined();
    });
    it("a numeric text", () => {
      expect(parseEdited((j) => (obs(j)["text"] = 5))).toBeUndefined();
    });
    it("a string line", () => {
      expect(parseEdited((j) => (obs(j)["line"] = "1"))).toBeUndefined();
    });
    it("a string range start", () => {
      expect(
        parseEdited((j) => ((obs(j)["range"] as Json)["start"] = "1")),
      ).toBeUndefined();
    });
    it("a problem count that is a string", () => {
      expect(
        parseEdited(
          (j) => (((j["problems"] as Json[])[0] as Json)["count"] = "2"),
        ),
      ).toBeUndefined();
    });
    it("a problem extractor id that is a number", () => {
      expect(
        parseEdited(
          (j) => (((j["problems"] as Json[])[0] as Json)["extractorId"] = 2),
        ),
      ).toBeUndefined();
    });
    it("a word case entry that is an object", () => {
      expect(parseEdited((j) => (j["wordCase"] = [{}]))).toBeUndefined();
    });
    it("a skip message that is a number", () => {
      expect(parseDocAnalysis(skipped({ message: 5 }))).toBeUndefined();
    });
    it("a skip line that is null", () => {
      expect(parseDocAnalysis(skipped({ line: null }))).toBeUndefined();
    });
  });

  describe("an observation", () => {
    it("whose dimension is not a check ID", () => {
      expect(
        parseEdited((j) => (obs(j)["dimension"] = "Not A Check")),
      ).toBeUndefined();
    });
    it("with an empty value", () => {
      expect(parseEdited((j) => (obs(j)["value"] = ""))).toBeUndefined();
    });
    it("with a value over the limit", () => {
      expect(
        parseEdited((j) => (obs(j)["value"] = "a".repeat(201))),
      ).toBeUndefined();
    });
    it("with a value at the limit", () => {
      expect(
        parseEdited((j) => (obs(j)["value"] = "a".repeat(200))),
      ).toBeDefined();
    });
    it("with text over the limit", () => {
      expect(
        parseEdited((j) => (obs(j)["text"] = "a".repeat(301))),
      ).toBeUndefined();
    });
    it("with text at the limit", () => {
      expect(
        parseEdited((j) => (obs(j)["text"] = "a".repeat(300))),
      ).toBeDefined();
    });
    it.each([0, 0x1f, 0x7f])(
      "with control character %i in the value",
      (code) => {
        const value = "a" + String.fromCodePoint(code) + "b";
        expect(parseEdited((j) => (obs(j)["value"] = value))).toBeUndefined();
      },
    );
    it("with start after end", () => {
      expect(
        parseEdited((j) => (obs(j)["range"] = { start: 5, end: 4 })),
      ).toBeUndefined();
    });
    it("with a negative start", () => {
      expect(
        parseEdited((j) => (obs(j)["range"] = { start: -1, end: 4 })),
      ).toBeUndefined();
    });
    it("with line 0", () => {
      expect(parseEdited((j) => (obs(j)["line"] = 0))).toBeUndefined();
    });
    it("with a fractional line", () => {
      expect(parseEdited((j) => (obs(j)["line"] = 1.5))).toBeUndefined();
    });
    it("with an unsafe integer line", () => {
      expect(
        parseEdited((j) => (obs(j)["line"] = Number.MAX_SAFE_INTEGER + 1)),
      ).toBeUndefined();
    });
    it("with a NaN end", () => {
      expect(
        parseEdited((j) => (obs(j)["range"] = { start: 0, end: Number.NaN })),
      ).toBeUndefined();
    });
    it("with an infinite end", () => {
      expect(
        parseEdited((j) => (obs(j)["range"] = { start: 0, end: Infinity })),
      ).toBeUndefined();
    });
  });

  describe("a problem", () => {
    it("with an unknown kind", () => {
      expect(
        parseEdited(
          (j) => (((j["problems"] as Json[])[0] as Json)["kind"] = "boom"),
        ),
      ).toBeUndefined();
    });
    it("with count 0", () => {
      expect(
        parseEdited(
          (j) => (((j["problems"] as Json[])[0] as Json)["count"] = 0),
        ),
      ).toBeUndefined();
    });
    it("with a negative count", () => {
      expect(
        parseEdited(
          (j) => (((j["problems"] as Json[])[0] as Json)["count"] = -1),
        ),
      ).toBeUndefined();
    });
    it("with an extractor id that is not a check ID", () => {
      expect(
        parseEdited(
          (j) => (((j["problems"] as Json[])[0] as Json)["extractorId"] = "X"),
        ),
      ).toBeUndefined();
    });
    it("repeated for one extractor and kind", () => {
      const problem = { extractorId: "term.synonym", kind: "threw", count: 1 };
      expect(
        parseEdited((j) => (j["problems"] = [problem, { ...problem }])),
      ).toBeUndefined();
    });
  });

  describe("a title heading", () => {
    function heading(j: Json, value: Json): void {
      j["titleHeadings"] = [value];
    }
    it("with an index out of range", () => {
      expect(
        parseEdited((j) => {
          heading(j, { observation: 4, keys: ["a"] });
        }),
      ).toBeUndefined();
    });
    it("with a negative index", () => {
      expect(
        parseEdited((j) => {
          heading(j, { observation: -1, keys: ["a"] });
        }),
      ).toBeUndefined();
    });
    it("pointing at a non-heading observation", () => {
      expect(
        parseEdited((j) => {
          heading(j, { observation: 0, keys: ["a"] });
        }),
      ).toBeUndefined();
    });
    it("pointing at a sentence-case heading", () => {
      expect(
        parseEdited((j) => {
          heading(j, { observation: 3, keys: ["a"] });
        }),
      ).toBeUndefined();
    });
    it("with indexes that repeat", () => {
      expect(
        parseEdited(
          (j) =>
            (j["titleHeadings"] = [
              { observation: 1, keys: ["a"] },
              { observation: 1, keys: ["a"] },
            ]),
        ),
      ).toBeUndefined();
    });
    it("with indexes that decrease", () => {
      expect(
        parseEdited(
          (j) =>
            (j["titleHeadings"] = [
              { observation: 2, keys: ["a"] },
              { observation: 1, keys: ["a"] },
            ]),
        ),
      ).toBeUndefined();
    });
    it("with unsorted keys", () => {
      expect(
        parseEdited((j) => {
          heading(j, { observation: 1, keys: ["b", "a"] });
        }),
      ).toBeUndefined();
    });
    it("with repeated keys", () => {
      expect(
        parseEdited((j) => {
          heading(j, { observation: 1, keys: ["a", "a"] });
        }),
      ).toBeUndefined();
    });
    it("with no keys", () => {
      expect(
        parseEdited((j) => {
          heading(j, { observation: 1, keys: [] });
        }),
      ).toBeUndefined();
    });
    it("with too many keys", () => {
      const keys = Array.from(
        { length: 51 },
        (_, i) => "k" + String(i).padStart(3, "0"),
      );
      expect(
        parseEdited((j) => {
          heading(j, { observation: 1, keys });
        }),
      ).toBeUndefined();
    });
    it("with an over-long key", () => {
      expect(
        parseEdited((j) => {
          heading(j, { observation: 1, keys: ["a".repeat(101)] });
        }),
      ).toBeUndefined();
    });
    it("with an empty key", () => {
      expect(
        parseEdited((j) => {
          heading(j, { observation: 1, keys: [""] });
        }),
      ).toBeUndefined();
    });
    it("with a non-string key", () => {
      expect(
        parseEdited((j) => {
          heading(j, { observation: 1, keys: [1] });
        }),
      ).toBeUndefined();
    });
  });

  describe("word case", () => {
    it("with unsorted keys", () => {
      expect(
        parseEdited(
          (j) =>
            (j["wordCase"] = [
              ["b", 1, 1],
              ["a", 1, 1],
            ]),
        ),
      ).toBeUndefined();
    });
    it("with a repeated key", () => {
      expect(
        parseEdited(
          (j) =>
            (j["wordCase"] = [
              ["a", 1, 1],
              ["a", 1, 1],
            ]),
        ),
      ).toBeUndefined();
    });
    it("with an empty key", () => {
      expect(
        parseEdited((j) => (j["wordCase"] = [["", 1, 1]])),
      ).toBeUndefined();
    });
    it("with an over-long key", () => {
      expect(
        parseEdited((j) => (j["wordCase"] = [["a".repeat(101), 1, 1]])),
      ).toBeUndefined();
    });
    it("with a negative count", () => {
      expect(
        parseEdited((j) => (j["wordCase"] = [["a", -1, 1]])),
      ).toBeUndefined();
    });
    it("with a fractional count", () => {
      expect(
        parseEdited((j) => (j["wordCase"] = [["a", 1, 0.5]])),
      ).toBeUndefined();
    });
    it("with two items in an entry", () => {
      expect(parseEdited((j) => (j["wordCase"] = [["a", 1]]))).toBeUndefined();
    });
  });

  describe("word forms", () => {
    const withForms = (j: Json, forms: unknown): void => {
      j["wordForms"] = forms;
    };
    const refused = (forms: unknown): void => {
      expect(
        parseEdited((j) => {
          withForms(j, forms);
        }),
      ).toBeUndefined();
    };
    it("accepts valid forms, marked and capitalised", () => {
      expect(
        parseEdited((j) => {
          withForms(j, [
            ["docker", "Docker", 3, 0, 0],
            ["gitlab", "GitLab", 4, 5, 9],
            ["self-managed", "Self-Managed", 3, 0, 0],
            ["ssh", "SSH", 2, 2, 0],
          ]);
        }),
      ).toBeDefined();
    });
    it("with a missing field", () => {
      expect(
        parseEdited((j) => {
          delete j["wordForms"];
        }),
      ).toBeUndefined();
    });
    it("with a form of the wrong type", () => {
      refused([["docker", 5, 3, 0, 0]]);
    });
    it("with a form that is too long", () => {
      const long = "D" + "o".repeat(100);
      refused([[long.toLowerCase(), long, 3, 0, 0]]);
    });
    it("with an empty form or key", () => {
      refused([["docker", "", 3, 0, 0]]);
      refused([["", "", 3, 0, 0]]);
    });
    it("with a form that does not match its key", () => {
      refused([["docker", "Podman", 3, 0, 0]]);
    });
    it("with a zero, fractional or negative count", () => {
      for (const count of [0, 0.5, -1, "1"]) {
        refused([["docker", "Docker", count, 0, 0]]);
      }
    });
    it("with a bad marked count", () => {
      for (const marked of [-1, 0.5, "1", null]) {
        refused([["docker", "Docker", 3, marked, 0]]);
      }
    });
    it("with a marked form used more often than the marked count", () => {
      refused([["gitlab", "GitLab", 4, 3, 0]]);
    });
    it("with a bad lower-case count", () => {
      for (const lower of [-1, 0.5, "1", null]) {
        refused([["gitlab", "GitLab", 4, 4, lower]]);
      }
    });
    it("with unsorted or repeated keys", () => {
      refused([
        ["gitlab", "GitLab", 4, 4, 0],
        ["docker", "Docker", 3, 0, 0],
      ]);
      refused([
        ["docker", "Docker", 3, 0, 0],
        ["docker", "Docker", 3, 0, 0],
      ]);
    });
    it("with a control character in the form", () => {
      refused([["docker", "Docker\n", 3, 0, 0]]);
      // The key matches the form, so only the control character check refuses it.
      refused([["docker\n", "Docker\n", 3, 0, 0]]);
    });
    it("with a bad entry shape", () => {
      refused([["docker", "Docker", 3, 0]]);
      refused([["docker", "Docker", 3, 0, 0, 1]]);
      refused([{}]);
      refused({});
    });
  });

  describe("a skipped doc", () => {
    it("with the time-limit reason", () => {
      expect(
        parseDocAnalysis(skipped({ reason: "time-limit" })),
      ).toBeUndefined();
    });
    it("with an unknown reason", () => {
      expect(parseDocAnalysis(skipped({ reason: "sad" }))).toBeUndefined();
    });
    it("with a message over 500 characters", () => {
      expect(
        parseDocAnalysis(skipped({ message: "m".repeat(501) })),
      ).toBeUndefined();
    });
    it("with a message of 500 characters", () => {
      expect(
        parseDocAnalysis(skipped({ message: "m".repeat(500) })),
      ).toBeDefined();
    });
    it("with line 0", () => {
      expect(parseDocAnalysis(skipped({ line: 0 }))).toBeUndefined();
    });
    it("with a fractional column", () => {
      expect(parseDocAnalysis(skipped({ column: 1.5 }))).toBeUndefined();
    });
  });
});
