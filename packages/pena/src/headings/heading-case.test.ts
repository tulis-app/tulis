import { describe, expect, it } from "vitest";
import type { Token } from "../language/tokens.js";
import { prepareDoc } from "../prepare/prepare-doc.js";
import {
  acronymNameKeys,
  headingCase,
  properNounKey,
  titleDecidingKeys,
  type HeadingCase,
} from "./heading-case.js";

function tokensOf(heading: string): readonly Token[] {
  const result = prepareDoc("## " + heading + "\n", "markdown");
  if (result.kind !== "prepared") throw new Error("not prepared");
  const sentence = result.blocks[0]?.sentences[0];
  if (sentence === undefined) throw new Error("no sentence");
  return sentence.tokens;
}

function caseOfHeading(heading: string): HeadingCase | undefined {
  return headingCase(tokensOf(heading));
}

const ACCEPTANCE: readonly (readonly [string, HeadingCase | undefined])[] = [
  ["Install the agent", "sentence"],
  ["Install the Agent", "title"],
  ["Overview", undefined],
  ["Getting started", "sentence"],
  ["Getting Started", "title"],
  ["Install API", undefined],
  ["API reference", undefined],
  ["Configure the API Server", "title"],
  ["Use `kubectl` to manage Pods", "sentence"],
  ["Using Secrets as files from a Pod", "sentence"],
  ["Working with Secrets", "title"],
  ["Tutorial: Deploy an app", "sentence"],
  ["Tutorial: Deploy", undefined],
  ["Step 3. Add the secondary site", "sentence"],
  ["Step 3: Add The Secondary Site", "title"],
  ["Option 2 - Use the `token` command line argument", "sentence"],
  ["Introduction (Beta)", undefined],
  ["Install the agent (optional)", "sentence"],
  ["What is a Pod?", "sentence"],
  ["Node.js and iOS support", undefined],
  ["Upgrade to v1.2 or later", "sentence"],
  ["Plan A for the Rollout", "title"],
  ["`kubectl` commands", undefined],
  ["Built-in Roles", "title"],
  ["Set-Up And Clean-Up", "title"],
  ["Don't use root", "sentence"],
  ["CI/CD variables", undefined],
  ["`kubectl`", undefined],
];

describe("headingCase acceptance table", () => {
  for (const [heading, expected] of ACCEPTANCE) {
    it(heading + " -> " + String(expected), () => {
      expect(caseOfHeading(heading)).toBe(expected);
    });
  }
});

describe("headingCase skip rules", () => {
  it("returns undefined for no tokens", () => {
    expect(headingCase([])).toBeUndefined();
  });

  it("skips a word with a digit", () => {
    expect(caseOfHeading("Plan Rollout2 Now")).toBe("title");
    expect(caseOfHeading("Plan rollout2 Now")).toBe("title");
    expect(caseOfHeading("Plan Now x2y")).toBe("title");
    expect(caseOfHeading("Plan v2go go")).toBe("sentence");
    expect(caseOfHeading("Plan abc1")).toBeUndefined();
  });

  it("skips single letters", () => {
    expect(caseOfHeading("Plan x")).toBeUndefined();
    expect(caseOfHeading("Plan X")).toBeUndefined();
  });

  it("skips words with a dot or underscore", () => {
    expect(caseOfHeading("Plan foo.bar")).toBeUndefined();
    expect(caseOfHeading("Plan foo_bar")).toBeUndefined();
    expect(caseOfHeading("Plan Foo.Bar")).toBeUndefined();
  });

  it("skips a word with an inner capital", () => {
    expect(caseOfHeading("Plan GitLab")).toBeUndefined();
    expect(caseOfHeading("Plan iOS")).toBeUndefined();
    expect(caseOfHeading("Plan API")).toBeUndefined();
    expect(caseOfHeading("Plan pre-fooBar")).toBeUndefined();
    expect(caseOfHeading("Plan Set-Up")).toBe("title");
  });

  it("skips a word whose first character has no case", () => {
    expect(caseOfHeading("Plan 日本語")).toBeUndefined();
    expect(caseOfHeading("Plan 日本語 later")).toBe("sentence");
  });

  it("skips minor words in any case", () => {
    expect(caseOfHeading("Plan of")).toBeUndefined();
    expect(caseOfHeading("Plan Of The")).toBeUndefined();
    expect(caseOfHeading("Plan VIA")).toBeUndefined();
    expect(caseOfHeading("Plan versus")).toBeUndefined();
  });

  it("ignores placeholders and numbers as start words", () => {
    expect(caseOfHeading("{CODE} commands")).toBeUndefined();
    expect(caseOfHeading("`a` Commands Tools")).toBe("title");
  });

  it("starts a new phrase after each separator", () => {
    // The word after the separator is a start word, so nothing decides.
    for (const sep of [":", ".", "?", "!", "(", " -", " \u2013", " \u2014"]) {
      expect(caseOfHeading("Plan" + sep + " Deploy")).toBeUndefined();
    }
    expect(caseOfHeading("Plan, Deploy")).toBe("title");
  });

  it("does not start a phrase after other punctuation", () => {
    expect(caseOfHeading("Plan, Deploy")).toBe("title");
    expect(caseOfHeading("Plan; deploy")).toBe("sentence");
  });

  it("a lowercase deciding word wins over capitals", () => {
    expect(caseOfHeading("Plan Deploy apps")).toBe("sentence");
  });

  it("counts words after an uncountable first word", () => {
    expect(caseOfHeading("API server settings")).toBe("sentence");
  });
});

const NAMES: ReadonlySet<string> = new Set([
  "datadog",
  "kubernetes",
  "praefect",
  "windows",
]);

const PROPER_NOUN_TABLE: readonly (readonly [
  string,
  HeadingCase | undefined,
  HeadingCase | undefined,
])[] = [
  ["Disable Datadog", "title", undefined],
  ["Extending Kubernetes", "title", undefined],
  ["Configure Datadog Monitoring", "title", "title"],
  ["Praefect migrations", "sentence", "sentence"],
  ["Use datadog", "sentence", "sentence"],
  ["Windows Support For Datadog", "title", "title"],
  ["Disable Datadog’s Agent", "title", "title"],
  ["Disable Datadog’s", "title", undefined],
  ["Install Datadog: Quick Start", "title", "title"],
];

describe("headingCase with proper nouns", () => {
  for (const [heading, without, withSet] of PROPER_NOUN_TABLE) {
    it(heading + " without the set", () => {
      expect(headingCase(tokensOf(heading))).toBe(without);
    });
    it(heading + " with the set", () => {
      expect(headingCase(tokensOf(heading), NAMES)).toBe(withSet);
    });
    it(heading + " with an empty set", () => {
      expect(headingCase(tokensOf(heading), new Set())).toBe(without);
    });
  }
});

describe("titleDecidingKeys", () => {
  it("keeps capitalised words that are not at a phrase start", () => {
    expect(titleDecidingKeys(tokensOf("Install the Agent"))).toEqual(["agent"]);
    expect(titleDecidingKeys(tokensOf("Working With Secrets"))).toEqual([
      "secrets",
    ]);
  });

  it("leaves out start words and words after a phrase separator", () => {
    expect(titleDecidingKeys(tokensOf("Tutorial: Deploy Apps"))).toEqual([
      "apps",
    ]);
    expect(titleDecidingKeys(tokensOf("Plan - Deploy Apps Now"))).toEqual([
      "apps",
      "now",
    ]);
  });

  it("leaves out lowercase words", () => {
    expect(titleDecidingKeys(tokensOf("Using Secrets as files"))).toEqual([
      "secrets",
    ]);
  });

  it("removes repeats, strips 's and sorts", () => {
    expect(
      titleDecidingKeys(tokensOf("Intro To Zebra And Apple And Zebra's Tail")),
    ).toEqual(["apple", "tail", "zebra"]);
  });

  it("agrees with headingCase", () => {
    for (const heading of [
      "Install the Agent",
      "Working with Secrets",
      "Step 3: Add The Secondary Site",
      "Plan A for the Rollout",
    ]) {
      const tokens = tokensOf(heading);
      const keys = titleDecidingKeys(tokens);
      expect(headingCase(tokens)).toBe("title");
      expect(keys.length).toBeGreaterThan(0);
      expect(headingCase(tokens, new Set(keys))).toBeUndefined();
      // One key left out is enough to keep the heading title case.
      expect(headingCase(tokens, new Set(keys.slice(1)))).toBe("title");
      for (const key of keys) expect(properNounKey(key)).toBe(key);
    }
  });
});

describe("acronymNameKeys", () => {
  const names = (heading: string): string[] =>
    [...acronymNameKeys(tokensOf(heading))].sort();

  it("takes the words an acronym in brackets spells out", () => {
    expect(names("Role Based Access Control (RBAC)")).toEqual([
      "access",
      "based",
      "control",
      "role",
    ]);
    expect(names("Direct Server Return (DSR)")).toEqual([
      "direct",
      "return",
      "server",
    ]);
    expect(names("Google Analytics (GA)")).toEqual(["analytics", "google"]);
    expect(names("Bring Your Own Key (BYOK)")).toEqual([
      "bring",
      "key",
      "own",
      "your",
    ]);
  });

  it("gives nothing for a word with one capital", () => {
    expect(names("Candlestick Panel (Beta)")).toEqual([]);
  });

  it("gives nothing when the letters do not match", () => {
    expect(names("Set Up (SU)")).toEqual([]);
    expect(names("Role Based Access Control (RBAX)")).toEqual([]);
  });

  it("gives nothing when there are too few words", () => {
    expect(names("Access Control (RBAC)")).toEqual([]);
    expect(names("(RBAC)")).toEqual([]);
  });

  it("skips hyphens and minor words", () => {
    expect(names("Role-Based Access Control (RBAC)")).toEqual([
      "access",
      "based",
      "control",
      "role",
      "role-based",
    ]);
    expect(names("Identity and Access Management (IAM)")).toEqual([
      "access",
      "identity",
      "management",
    ]);
  });

  it("finds an acronym later in a longer heading", () => {
    expect(
      names("Configure Multi Factor Authentication (MFA) for the Console"),
    ).toEqual(["authentication", "factor", "multi"]);
    expect(names("Set up the Role Based Access Control (RBAC)")).toEqual([
      "access",
      "based",
      "control",
      "role",
    ]);
  });

  it("needs a word of 2 to 8 ASCII letters in brackets", () => {
    expect(names("Role Based Access Control (rbac)")).toEqual([]);
    expect(names("Role Based Access Control (RB4C)")).toEqual([]);
    expect(names("Role Based (RB) Access (RBAC")).toEqual(["based", "role"]);
  });
});

describe("titleDecidingKeys with names", () => {
  it("leaves out the keys in names", () => {
    const tokens = tokensOf("Upgrade with Docker Engine");
    expect(titleDecidingKeys(tokens)).toEqual(["docker", "engine"]);
    expect(titleDecidingKeys(tokens, new Set(["docker"]))).toEqual(["engine"]);
    expect(titleDecidingKeys(tokens, new Set())).toEqual(["docker", "engine"]);
  });
});
