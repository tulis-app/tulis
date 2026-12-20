import { describe, expect, it } from "vitest";
import { createExtractorRegistry } from "../extract/registry.js";
import { runExtractors } from "../extract/run-extractors.js";
import { prepareDoc } from "../prepare/prepare-doc.js";
import {
  createHeadingCaseExtractor,
  namesForHeading,
} from "./heading-case-extractor.js";
import { headingUnits } from "./heading-units.js";

function run(text: string) {
  const doc = prepareDoc(text, "markdown");
  if (doc.kind !== "prepared") throw new Error("not prepared");
  return runExtractors(
    createExtractorRegistry([createHeadingCaseExtractor()]),
    doc,
  );
}

describe("createHeadingCaseExtractor", () => {
  it("has the id heading.case and document scope", () => {
    const extractor = createHeadingCaseExtractor();
    expect(extractor.id).toBe("heading.case");
    expect(extractor.scope).toBe("document");
  });

  it("splits h1 from lower headings", () => {
    const result = run("# Install the Agent\n\n## Before you begin\n");
    expect(result.problems).toEqual([]);
    expect(result.observations.map((o) => [o.dimension, o.value])).toEqual([
      ["heading.case.h1", "title"],
      ["heading.case.h2plus", "sentence"],
    ]);
  });

  it("gives nothing when the rule is undecided", () => {
    expect(run("## Overview\n").observations).toEqual([]);
  });
});

describe("createHeadingCaseExtractor with proper nouns", () => {
  function runWith(text: string, properNouns?: ReadonlySet<string>) {
    const doc = prepareDoc(text, "markdown");
    if (doc.kind !== "prepared") throw new Error("not prepared");
    const extractor =
      properNouns === undefined
        ? createHeadingCaseExtractor()
        : createHeadingCaseExtractor({ properNouns });
    return runExtractors(createExtractorRegistry([extractor]), doc);
  }

  it("records title for an H1 with a name when no set is given", () => {
    const result = runWith("# Disable Datadog\n");
    expect(result.observations.map((o) => [o.dimension, o.value])).toEqual([
      ["heading.case.h1", "title"],
    ]);
  });

  it("records nothing for that H1 when the name is learned", () => {
    const result = runWith("# Disable Datadog\n", new Set(["datadog"]));
    expect(result.problems).toEqual([]);
    expect(result.observations).toEqual([]);
  });

  it("applies the set to a frontmatter title", () => {
    const text = "---\ntitle: Extending Kubernetes\n---\n\nBody text.\n";
    expect(
      runWith(text).observations.map((o) => [o.dimension, o.value]),
    ).toEqual([["heading.case.h1", "title"]]);
    expect(runWith(text, new Set(["kubernetes"])).observations).toEqual([]);
  });
});

describe("createHeadingCaseExtractor with names", () => {
  const values = (text: string) => {
    const result = run(text);
    expect(result.problems).toEqual([]);
    return result.observations.map((o) => [o.dimension, o.value]);
  };

  it("ignores names the page capitalises mid-sentence", () => {
    const text =
      "## Upgrade with Docker Engine\n\nInstall Docker Engine first. Then start Docker Engine.\n";
    expect(values(text)).toEqual([]);
  });

  it("calls the same heading title on a page that never mentions the name", () => {
    expect(values("## Upgrade with Docker Engine\n\nNothing here.\n")).toEqual([
      ["heading.case.h2plus", "title"],
    ]);
  });

  it("does not trust a name written once or also in lower case", () => {
    const once =
      "## Upgrade with Docker Engine\n\nInstall Docker Engine now.\n";
    expect(values(once)).toEqual([["heading.case.h2plus", "title"]]);
    const mixed =
      "## Upgrade with Docker Engine\n\nInstall Docker Engine now. Start Docker Engine. Then the docker engine.\n";
    expect(values(mixed)).toEqual([["heading.case.h2plus", "title"]]);
  });

  it("ignores the words an acronym spells out", () => {
    expect(values("### Role Based Access Control (RBAC)\n")).toEqual([]);
  });

  it("ignores a hyphenated word an acronym spells out", () => {
    expect(values("### Role-Based Access Control (RBAC)\n")).toEqual([]);
    expect(values("### Set Up Role-Based Access Control (RBAC)\n")).toEqual([]);
  });

  it("keeps title for a heading with other capitalised words", () => {
    expect(
      values("## Manual Operations for Replacing the Default Service\n"),
    ).toEqual([["heading.case.h2plus", "title"]]);
  });

  it("keeps sentence for a sentence case heading", () => {
    expect(values("## Upgrade with the new engine\n")).toEqual([
      ["heading.case.h2plus", "sentence"],
    ]);
  });

  it("combines the learned names with the page names and acronyms", () => {
    const doc = prepareDoc(
      "## Install Docker Engine on Datadog\n\nUse Docker Engine. Run Docker Engine.\n",
      "markdown",
    );
    if (doc.kind !== "prepared") throw new Error("not prepared");
    const unit = headingUnits(doc)[0];
    if (unit === undefined) throw new Error("no heading");
    expect([...namesForHeading(doc, unit.tokens)].sort()).toEqual([
      "docker",
      "engine",
    ]);
    expect(
      [...namesForHeading(doc, unit.tokens, new Set(["datadog"]))].sort(),
    ).toEqual(["datadog", "docker", "engine"]);
    const original = new Set(["datadog"]);
    namesForHeading(doc, unit.tokens, original);
    expect([...original]).toEqual(["datadog"]);
    const bare = prepareDoc("## Plain heading\n", "markdown");
    if (bare.kind !== "prepared") throw new Error("not prepared");
    const learned = new Set(["datadog"]);
    expect(namesForHeading(bare, unit.tokens, learned)).toBe(learned);
  });
});
