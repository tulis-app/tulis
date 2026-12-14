import { describe, expect, it } from "vitest";
import { expectLinearTime } from "@tulis/testkit";
import type { VariantGroup } from "../config/variants-types.js";
import { createExtractorRegistry } from "../extract/registry.js";
import { runExtractors } from "../extract/run-extractors.js";
import { preparedDoc } from "../test-support/prepared-doc.js";
import { createSynonymExtractor } from "./synonym-extractor.js";

function synonyms(id: string, ...variants: string[]): VariantGroup {
  return { id, kind: "synonym", variants, source: "team" };
}

const GROUPS: readonly VariantGroup[] = [
  synonyms("filename", "filename", "file name"),
  synonyms("username", "username", "user name"),
  synonyms("sign-in", "log in", "sign in"),
  synonyms("datasource", "datasource", "data source"),
];

/** What the real synonym extractor records on a prepared doc: "dimension=value". */
function found(text: string): string[] {
  const doc = preparedDoc(text);
  const result = runExtractors(
    createExtractorRegistry([createSynonymExtractor(GROUPS)]),
    doc,
  );
  expect(result.problems).toEqual([]);
  return result.observations.map((o) => o.dimension + "=" + o.value);
}

describe("verb endings on the last of several written words", () => {
  it("does not read 'file named' or 'user named' as one word", () => {
    expect(
      found("Put the following content in a file named `saml.yaml` now."),
    ).toEqual([]);
    expect(found("Meet a user named bob today.")).toEqual([]);
    expect(found("It is file naming and user naming.")).toEqual([]);
  });

  it("keeps the plural, the sign-in forms and one-token spellings", () => {
    expect(found("Set the file names here.")).toEqual([
      "term.filename=file name",
    ]);
    expect(found("They logged in and then logged-in again.")).toEqual([
      "term.sign-in=log in",
      "term.sign-in=log-in",
    ]);
    expect(found("The file-named x and the filenamed y.")).toEqual([
      "term.filename=file-name",
      "term.filename=filename",
    ]);
  });
});

describe("code-like text", () => {
  it("records nothing for code-like runs", () => {
    const shapes = [
      "Set the dataDatasource key.",
      "Set the datasource_name key.",
      "See the /datasource/proxy path.",
      "See the data\\datasource path.",
      "Pass datasource=main now.",
      "Mail datasource@example now.",
      "Use provisioners:datasource now.",
      "Use scheme://datasource now.",
      "Use datasourceID now.",
      "Use [dataSource](/docs/x.md) now.",
    ];
    for (const shape of shapes) {
      expect(found(shape), shape).toEqual([]);
    }
  });

  it("records nothing inside a shortcode too long to be masked", () => {
    const filler = "word ".repeat(300);
    const text = "Use {{< note " + filler + "datasource >}} now.";
    expect(found(text)).toEqual([]);
    const closed = "Use {{< note >}} then the " + filler + "datasource now.";
    expect(found(closed)).toEqual(["term.datasource=datasource"]);
  });

  it("still matches plain prose with punctuation around the word", () => {
    expect(found("This is the datasource.")).toEqual([
      "term.datasource=datasource",
    ]);
    expect(found("Pick (datasource) now.")).toEqual([
      "term.datasource=datasource",
    ]);
    expect(found("Pick datasource, then go.")).toEqual([
      "term.datasource=datasource",
    ]);
    expect(found("Note: datasource is here.")).toEqual([
      "term.datasource=datasource",
    ]);
    expect(found("Pick the _datasource_ now.")).toEqual([
      "term.datasource=datasource",
    ]);
    expect(found("Pick the Datasource now.")).toEqual([
      "term.datasource=datasource",
    ]);
  });

  it("looks at a bounded run, in linear time", { timeout: 30_000 }, () => {
    expectLinearTime({
      prepare: (size) => {
        const doc = preparedDoc(
          "a".repeat(size) + " datasource " + "b".repeat(size) + ".",
        );
        const registry = createExtractorRegistry([
          createSynonymExtractor(GROUPS),
        ]);
        return () => runExtractors(registry, doc);
      },
      probe: { size: 5_000, limitMs: 400 },
      sizes: [25_000, 50_000, 100_000],
      smallLimitMs: 400,
      largeLimitMs: 1000,
      slack: 3,
      floorMs: 300,
    });
    // Many matches in one long run: each looks at a bounded stretch only.
    expectLinearTime({
      prepare: (size) => {
        const doc = preparedDoc("datasource,".repeat(Math.ceil(size / 11)));
        const registry = createExtractorRegistry([
          createSynonymExtractor(GROUPS),
        ]);
        return () => runExtractors(registry, doc);
      },
      probe: { size: 5_000, limitMs: 400 },
      sizes: [10_000, 20_000, 40_000],
      smallLimitMs: 400,
      largeLimitMs: 1000,
      slack: 3,
      floorMs: 300,
    });
    // The word sits inside one 100,000-character run.
    const doc = preparedDoc(
      "a".repeat(100_000) + "datasource" + "b".repeat(100_000) + ".",
    );
    const started = performance.now();
    const result = runExtractors(
      createExtractorRegistry([createSynonymExtractor(GROUPS)]),
      doc,
    );
    expect(performance.now() - started).toBeLessThan(1000);
    expect(result.observations.length).toBeLessThanOrEqual(1);
  });

  it(
    "looks back a bounded way for a shortcode, however many matches",
    { timeout: 30_000 },
    () => {
      // Each match looks back at most 2,000 characters. Without that bound,
      // each one would copy everything before it (quadratic over the page).
      const doc = preparedDoc("datasource ".repeat(20_000));
      const registry = createExtractorRegistry([
        createSynonymExtractor(GROUPS),
      ]);
      const started = performance.now();
      const result = runExtractors(registry, doc);
      expect(performance.now() - started).toBeLessThan(800);
      expect(result.observations.length).toBeGreaterThan(0);
    },
  );
});
