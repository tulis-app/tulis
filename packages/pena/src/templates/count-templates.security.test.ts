import { expectLinearTime } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import { countTemplates, templateHash } from "./count-templates.js";
import type { StoredTemplate, TemplateDoc } from "./template-types.js";

const NAMES = new Set(["sap"]);

/** Docs with 5 templates each: 2 shared by all, 3 unique to the doc. */
function manyDocs(count: number): TemplateDoc[] {
  const docs: TemplateDoc[] = [];
  for (let index = 0; index < count; index += 1) {
    const templates: StoredTemplate[] = [];
    for (let slot = 0; slot < 5; slot += 1) {
      const id = slot < 2 ? String(slot) : String(index) + "-" + String(slot);
      templates.push(["Open SAP item " + id + " now.", 1, [0, 4, 5, 8], 0, 1]);
    }
    docs.push({
      docType: { from: "folder", type: "type" + String(index % 20) },
      templates,
    });
  }
  return docs;
}

describe("countTemplates security", () => {
  it("is linear over many docs and templates", () => {
    expectLinearTime({
      prepare: (size) => {
        const docs = manyDocs(size);
        return () => countTemplates(docs, NAMES);
      },
      probe: { size: 4_000, limitMs: 500 },
      sizes: [1_000, 4_000, 8_000],
      smallLimitMs: 300,
      largeLimitMs: 1_500,
      slack: 3,
      floorMs: 50,
    });
  });

  it("is linear for one template with many name pairs", () => {
    expectLinearTime({
      prepare: (size) => {
        const text = "Aa ".repeat(size).trim();
        const names: number[] = [];
        for (let index = 0; index < size; index += 1) {
          names.push(index * 3, index * 3 + 2);
        }
        const docs: TemplateDoc[] = [0, 1].map(() => ({
          docType: { from: "folder", type: "guides" },
          templates: [[text, 1, names, 0, 1]],
        }));
        const products = new Set(["aa"]);
        return () => countTemplates(docs, products);
      },
      probe: { size: 20_000, limitMs: 200 },
      sizes: [20_000, 80_000, 160_000],
      smallLimitMs: 300,
      largeLimitMs: 800,
      slack: 3,
      floorMs: 50,
    });
  });

  it("counts special names like any other", () => {
    const special = ["__proto__", "constructor", "toString", "hasOwnProperty"];
    const docs: TemplateDoc[] = [];
    for (const name of special) {
      for (let copy = 0; copy < 2; copy += 1) {
        docs.push({
          docType: { from: "folder", type: name },
          templates: [[name, 1, [], 0, 1]],
        });
      }
    }
    const result = countTemplates(docs, NAMES);
    expect([...result.repo.values()].map((c) => c.text).sort()).toEqual(
      [...special].sort(),
    );
    expect([...result.docTypes.keys()]).toEqual([...special].sort());
    for (const name of special) {
      expect(result.docTypes.get(name)?.get(templateHash(name))).toEqual({
        text: name,
        uses: 2,
        docs: 2,
      });
    }
    expect(Object.keys(result)).toEqual(["repo", "docTypes"]);
  });
});
