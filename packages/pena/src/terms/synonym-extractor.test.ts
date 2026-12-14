import { readFileSync } from "node:fs";
import { expectLinearTime } from "@tulis/testkit";
import { describe, expect, it, vi } from "vitest";
import type { VariantGroup } from "../config/variants-types.js";
import { createExtractorRegistry } from "../extract/registry.js";
import { runExtractors } from "../extract/run-extractors.js";
import { preparedDoc } from "../test-support/prepared-doc.js";
import { createSynonymExtractor } from "./synonym-extractor.js";
import { parseSeedGroups } from "./seed-groups.js";

/** Token count of every call to the tagger. */
const tagCalls: number[] = [];

vi.mock("../language/tag-tokens.js", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../language/tag-tokens.js")>();
  return {
    ...original,
    tagSentence: (...args: Parameters<typeof original.tagSentence>) => {
      tagCalls.push(args[0].length);
      return original.tagSentence(...args);
    },
  };
});

const fixtureGroups = parseSeedGroups(
  readFileSync(new URL("./fixtures/test-seeds.yaml", import.meta.url), "utf8"),
);

function run(text: string, groups: readonly VariantGroup[] = fixtureGroups) {
  const doc = preparedDoc(text);
  const result = runExtractors(
    createExtractorRegistry([createSynonymExtractor(groups)]),
    doc,
  );
  return {
    problems: result.problems,
    pairs: result.observations.map((observation) => [
      observation.dimension,
      observation.value,
      doc.parsed.source.slice(observation.range.start, observation.range.end),
    ]),
    dimensions: result.observations.map((observation) => observation.dimension),
  };
}

describe("term.synonyms extractor", () => {
  it("finds every group's words in one doc", () => {
    const paragraphs = [
      "Log in to the console.",
      "Then sign-in again, or Sign In from the menu.",
      "Use the login page.",
      "After you logged in, click **Save**.",
      "She signed-in yesterday and chose a plan.",
      "Logging on takes a second.",
      "Pick a region, e.g. `us-east`, for example in the wizard.",
      "Create two API tokens and one access-token.",
      "Run `log in` and see [sign in](x.md).",
      "## Choosing a plan",
      "Selection is clicked often.",
      "Don't login-ify the log, then in.",
    ];
    const result = run(paragraphs.join("\n\n") + "\n");
    expect(result.problems).toEqual([]);
    expect(result.pairs).toEqual([
      ["term.sign-in", "log in", "Log in"],
      ["term.sign-in", "sign-in", "sign-in"],
      ["term.sign-in", "sign in", "Sign In"],
      ["term.sign-in", "login", "login"],
      ["term.sign-in", "log in", "logged in"],
      ["term.select", "click", "click"],
      ["term.sign-in", "sign-in", "signed-in"],
      ["term.select", "choose", "chose"],
      ["term.sign-in", "log on", "Logging on"],
      ["term.for-example", "e.g.", "e.g."],
      ["term.for-example", "for example", "for example"],
      ["term.access-token", "api token", "API tokens"],
      ["term.access-token", "access-token", "access-token"],
      ["term.sign-in", "sign in", "sign in"],
      ["term.select", "choose", "Choosing"],
      ["term.select", "click", "clicked"],
    ]);
  });

  it("ignores verb-noun groups", () => {
    const result = run("Use the login form to log in.\n");
    expect(result.dimensions).not.toContain("term.login-form");
  });

  it("reports a word in two groups for both", () => {
    const groups: VariantGroup[] = [
      ...fixtureGroups,
      {
        id: "enter",
        kind: "synonym",
        variants: ["log in", "enter"],
        source: "team",
      },
    ];
    const result = run("Log in now.\n", groups);
    expect([...result.dimensions].sort()).toEqual([
      "term.enter",
      "term.sign-in",
    ]);
  });

  it("has the id term.synonyms and runs on every block kind", () => {
    const extractor = createSynonymExtractor(fixtureGroups);
    expect(extractor.id).toBe("term.synonyms");
    expect(extractor.scope).toBe("sentence");
    expect(
      run("| a |\n| - |\n| log in |\n").pairs.map((pair) => pair[1]),
    ).toEqual(["log in"]);
  });

  it("finds nothing with no groups", () => {
    expect(run("Log in.\n", []).pairs).toEqual([]);
  });
});

const howTo: VariantGroup = {
  id: "howto",
  kind: "synonym",
  variants: ["how-to", "how to"],
  source: "seed",
};

describe("position groups", () => {
  it("records before-noun and elsewhere with the matcher's value and range", () => {
    const result = run(
      "See the how-to guides.\n\nLearn how to structure a thread.\n",
      [howTo],
    );
    expect(result.problems).toEqual([]);
    expect(result.pairs).toEqual([
      ["term.howto.before-noun", "how-to", "how-to"],
      ["term.howto.elsewhere", "how to", "how to"],
    ]);
  });

  it("records nothing for coordinated modifiers", () => {
    expect(run("Use more how-to and tutorial work.\n", [howTo]).pairs).toEqual(
      [],
    );
  });

  it("still records a group with no hyphen twin as term.<id>", () => {
    const group: VariantGroup = {
      id: "username",
      kind: "synonym",
      variants: ["username", "user name"],
      source: "seed",
    };
    expect(run("Enter the user name.\n", [group]).dimensions).toEqual([
      "term.username",
    ]);
  });

  it("splits groups of one list by their own rule", () => {
    const result = run("Pick a user name or see the how-to guides.\n", [
      howTo,
      {
        id: "username",
        kind: "synonym",
        variants: ["username", "user name"],
        source: "seed",
      },
    ]);
    expect(result.dimensions).toEqual([
      "term.username",
      "term.howto.before-noun",
    ]);
  });

  it("never tags a sentence with no position-group match", () => {
    tagCalls.length = 0;
    run("Log in to the console. Nothing else here.\n");
    run("Nothing to see.\n", [howTo]);
    expect(tagCalls).toHaveLength(0);
    run("See the how-to guides.\n", [howTo]);
    expect(tagCalls).toHaveLength(1);
  });

  it("tags at most 31 tokens per match", () => {
    tagCalls.length = 0;
    const filler = "word ".repeat(100);
    run(filler + "how-to guides " + filler + "\n", [howTo]);
    expect(tagCalls).toHaveLength(1);
    expect(tagCalls).toEqual([31]);
  });

  // Alone on a Mac, a paragraph of 2,000 words with a match every 10 words
  // takes about 40 ms. Re-tagging the whole sentence per match (a quadratic
  // mutant) tags 2,000 tokens 200 times and fails the probe.
  it(
    "stays linear for many position-group matches",
    { timeout: 30_000 },
    () => {
      expectLinearTime({
        prepare: (size) => {
          const doc = preparedDoc(
            "Read the how-to guides and some more plain words for you ".repeat(
              size,
            ) + "now.\n",
          );
          const extractor = createSynonymExtractor([howTo]);
          const registry = createExtractorRegistry([extractor]);
          return () => runExtractors(registry, doc);
        },
        probe: { size: 200, limitMs: 300 },
        sizes: [25, 50, 100, 200],
        smallLimitMs: 1000,
        largeLimitMs: 5000,
        slack: 4,
        floorMs: 500,
        attempts: 2,
      });
    },
  );
});
