import { describe, expect, it } from "vitest";
import { isCheckId } from "../check-id.js";
import type { VariantGroup } from "../config/variants-types.js";
import { prepareDoc } from "../prepare/prepare-doc.js";
import { TEMPLATE_REWRITE_CHECK } from "../templates/template-types.js";
import { loadSeedGroups } from "../terms/seed-groups.js";
import { createBuiltInExtractors } from "./built-in-extractors.js";
import { knownCheckNames } from "./known-check-names.js";
import { createExtractorRegistry } from "./registry.js";
import { runExtractors } from "./run-extractors.js";

const SYNONYM: VariantGroup = {
  id: "sign-in",
  kind: "synonym",
  variants: ["log in", "sign in"],
  source: "team",
};
const VERB_NOUN: VariantGroup = {
  id: "log-in",
  kind: "verb-noun",
  noun: "login",
  verb: "log in",
  source: "team",
};
const POSITION: VariantGroup = {
  id: "how-to",
  kind: "synonym",
  variants: ["how-to", "how to"],
  source: "team",
};

describe("knownCheckNames", () => {
  it("holds the fixed names with no groups", () => {
    const names = knownCheckNames([]);
    for (const name of [
      "heading.end-punct",
      "heading.case.h1",
      "heading.case.h2plus",
      "code.lang-tag",
      "code.fence",
      "code.lang-name.shell",
      "code.lang-name.yaml",
      "ui.format",
      "shape.sections",
      TEMPLATE_REWRITE_CHECK,
    ]) {
      expect(names.has(name)).toBe(true);
    }
    expect(TEMPLATE_REWRITE_CHECK).toBe("template.rewrite");
  });

  it("gives term.<id> for a synonym group and nothing for a group not passed", () => {
    const names = knownCheckNames([SYNONYM]);
    expect(names.has("term.sign-in")).toBe(true);
    expect(names.has("term.log-in.verb")).toBe(false);
    expect(names.has("term.log-in.noun")).toBe(false);
    expect(names.has("term.sign-on")).toBe(false);
    expect(knownCheckNames([]).has("term.sign-in")).toBe(false);
  });

  it("gives both roles for a verb-noun group", () => {
    const names = knownCheckNames([VERB_NOUN]);
    expect(names.has("term.log-in.verb")).toBe(true);
    expect(names.has("term.log-in.noun")).toBe(true);
    expect(names.has("term.log-in")).toBe(false);
  });

  it("adds the two positions for a group with a hyphen and a space spelling", () => {
    const names = knownCheckNames([POSITION]);
    expect(names.has("term.how-to.before-noun")).toBe(true);
    expect(names.has("term.how-to.elsewhere")).toBe(true);
    // The plain name is never emitted for such a group, so it is not listed.
    expect(names.has("term.how-to")).toBe(false);
    const plain = knownCheckNames([SYNONYM]);
    expect(plain.has("term.sign-in.before-noun")).toBe(false);
  });

  it("holds only valid check IDs", () => {
    const names = knownCheckNames([SYNONYM, VERB_NOUN, POSITION]);
    for (const name of names) {
      expect(isCheckId(name)).toBe(true);
    }
  });

  it("returns the same names each call", () => {
    expect([...knownCheckNames([SYNONYM])]).toEqual([
      ...knownCheckNames([SYNONYM]),
    ]);
  });
});

const FIXTURES: readonly string[] = [
  [
    "---",
    "title: Set Up The Agent",
    "---",
    "",
    "# Set up the agent",
    "",
    "Use the agent to log in. Then login again, or sign in how-to style.",
    "This is a how to guide. A how-to guide helps you.",
    "",
    "## Install Steps.",
    "",
    "To install the agent, run these steps:",
    "",
    "1. Click **Save**.",
    "2. open the menu",
    "3. Run `agent start`.",
    "",
    "- first item",
    "- Second item.",
    "",
    "> **Note:** Back up first.",
    "",
    ":::warning",
    "Careful.",
    ":::",
    "",
    "```bash",
    "$ agent start",
    "```",
    "",
    "~~~yml",
    "key: value",
    "~~~",
    "",
    "```",
    "plain",
    "```",
    "",
    "```JS",
    "run()",
    "```",
    "",
    "### Skipped level",
    "",
    "Select the **Save** button. Click the Save button. Press [Save].",
  ].join("\n"),
  [
    "# Reference",
    "",
    "Use this so that you can log in. In order to log in, sign in.",
    "",
    "Steps:",
    "",
    "- Do this",
    "- Do that",
    "",
    "!!! note",
    "    Remember this.",
    "",
    "#### Deep heading",
    "",
    "```sh",
    "# comment",
    "agent run",
    "```",
    "",
    "```python",
    "print(1)",
    "```",
  ].join("\n"),
  "No heading here. Just a log in sentence! And a login noun.\n",
];

describe("knownCheckNames: every built-in extractor name is listed", () => {
  it("lists every dimension the extractors emit over the fixtures", async () => {
    const groups = [...(await loadSeedGroups()), SYNONYM, VERB_NOUN, POSITION];
    const known = knownCheckNames(groups);
    const registry = createExtractorRegistry(
      createBuiltInExtractors({ groups }),
    );
    const emitted = new Set<string>();
    for (const text of FIXTURES) {
      const doc = prepareDoc(text, "markdown");
      if (doc.kind !== "prepared") throw new Error("not prepared");
      const result = runExtractors(registry, doc);
      for (const observation of result.observations) {
        emitted.add(observation.dimension);
      }
    }
    // The fixtures must reach many different checks, or this proves little.
    expect(emitted.size).toBeGreaterThanOrEqual(15);
    const missing = [...emitted].filter((name) => !known.has(name));
    expect(missing).toEqual([]);
  });

  it("lists no fixed name that the extractors never emit over the fixtures", async () => {
    const groups = [...(await loadSeedGroups()), SYNONYM, VERB_NOUN, POSITION];
    const registry = createExtractorRegistry(
      createBuiltInExtractors({ groups }),
    );
    const emitted = new Set<string>();
    for (const text of FIXTURES) {
      const doc = prepareDoc(text, "markdown");
      if (doc.kind !== "prepared") throw new Error("not prepared");
      for (const observation of runExtractors(registry, doc).observations) {
        emitted.add(observation.dimension);
      }
    }
    // Word and language names depend on the groups; the sentence pattern
    // rewrite is not an extractor.
    const fixed = [...knownCheckNames([])].filter(
      (name) =>
        !name.startsWith("code.lang-name.") && name !== TEMPLATE_REWRITE_CHECK,
    );
    expect(fixed.filter((name) => !emitted.has(name))).toEqual([]);
  });
});
