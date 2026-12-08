import { describe, expect, it } from "vitest";
import type { DocType } from "../doc-types/resolve-doc-type.js";
import {
  countTemplates,
  settleTemplate,
  templateHash,
} from "./count-templates.js";
import {
  MAX_SAVED_TEMPLATES,
  MAX_SAVED_TEMPLATE_TYPE_ROWS,
  type StoredTemplate,
  type TemplateDoc,
} from "./template-types.js";

const GUIDES: DocType = { from: "folder", type: "guides" };
const NONE: DocType = { from: "none" };

/** A stored template whose names are the capitalised words (found by hand-free scan). */
function tpl(text: string, names: readonly string[]): StoredTemplate {
  const offsets: number[] = [];
  let from = 0;
  for (const name of names) {
    const start = text.indexOf(name, from);
    offsets.push(start, start + name.length);
    from = start + name.length;
  }
  return [text, 1, offsets, 0, text.length];
}

function doc(docType: DocType, ...templates: StoredTemplate[]): TemplateDoc {
  return { docType, templates };
}

function copies(n: number, make: () => TemplateDoc): TemplateDoc[] {
  return Array.from({ length: n }, make);
}

describe("settleTemplate", () => {
  const sap = new Set(["sap"]);

  it("masks a product word and keeps the rest", () => {
    const text = "To begin, {SIGN_IN} to the SAP portal.";
    expect(text.indexOf("SAP")).toBe(27);
    expect(settleTemplate([text, 1, [0, 2, 27, 30], 0, 38], sap)).toBe(
      "To begin, {SIGN_IN} to the {PRODUCT} portal.",
    );
  });

  it("returns the text unchanged with no product words", () => {
    const template = tpl("Open the Menu now.", ["Open", "Menu"]);
    expect(settleTemplate(template, sap)).toBe("Open the Menu now.");
    expect(settleTemplate(["open the menu", 1, [], 0, 13], sap)).toBe(
      "open the menu",
    );
  });

  it("accepts a Map as the product names", () => {
    const names = new Map([["sap", "SAP"]]);
    expect(settleTemplate(tpl("Use SAP now.", ["Use", "SAP"]), names)).toBe(
      "Use {PRODUCT} now.",
    );
  });

  it("merges product words with exactly one space between", () => {
    const template = tpl("Install GitLab Self-Managed today.", [
      "Install",
      "GitLab",
      "Self-Managed",
    ]);
    expect(settleTemplate(template, new Set(["gitlab", "self-managed"]))).toBe(
      "Install {PRODUCT} today.",
    );
    const three = tpl("A B C end", ["A", "B", "C"]);
    expect(settleTemplate(three, new Set(["a", "b", "c"]))).toBe(
      "{PRODUCT} end",
    );
  });

  it("masks only the product word of a partial match", () => {
    const template = tpl("Open Grafana Cloud now.", [
      "Open",
      "Grafana",
      "Cloud",
    ]);
    expect(settleTemplate(template, new Set(["grafana"]))).toBe(
      "Open {PRODUCT} Cloud now.",
    );
  });

  it("leaves a name that is not in the list", () => {
    const template = tpl("Open Jira now.", ["Open", "Jira"]);
    expect(settleTemplate(template, sap)).toBe("Open Jira now.");
  });

  it("masks a possessive by its key", () => {
    const template = tpl("Use GitLab's runner.", ["Use", "GitLab's"]);
    expect(settleTemplate(template, new Set(["gitlab"]))).toBe(
      "Use {PRODUCT} runner.",
    );
  });

  it("keeps two {PRODUCT}s when a comma or two spaces separate the words", () => {
    const names = new Set(["alpha", "beta"]);
    expect(
      settleTemplate(
        tpl("Use Alpha, Beta now.", ["Use", "Alpha", "Beta"]),
        names,
      ),
    ).toBe("Use {PRODUCT}, {PRODUCT} now.");
    expect(
      settleTemplate(
        tpl("Use Alpha  Beta now.", ["Use", "Alpha", "Beta"]),
        names,
      ),
    ).toBe("Use {PRODUCT}  {PRODUCT} now.");
  });

  it("does not merge across a non-product name word", () => {
    const names = new Set(["alpha", "gamma"]);
    expect(
      settleTemplate(
        tpl("Alpha Beta Gamma", ["Alpha", "Beta", "Gamma"]),
        names,
      ),
    ).toBe("{PRODUCT} Beta {PRODUCT}");
  });

  it("skips name pairs outside the text without throwing", () => {
    const names = new Set(["sap"]);
    const text = "Use SAP now.";
    expect(
      settleTemplate([text, 1, [-1, 3, 4, 7, 40, 50, 9, 3], 0, 12], names),
    ).toBe("Use {PRODUCT} now.");
    expect(settleTemplate([text, 1, [4, 7, 5, 6], 0, 12], names)).toBe(
      "Use {PRODUCT} now.",
    );
    expect(settleTemplate([text, 1, [4], 0, 12], names)).toBe(text);
  });
});

describe("templateHash", () => {
  it("is the SHA-256 of the text", () => {
    expect(templateHash("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(templateHash(String.fromCodePoint(0xe9))).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("countTemplates", () => {
  const sap = new Set(["sap"]);

  it("counts the worked example in the repo and the doc type", () => {
    const stored: StoredTemplate = [
      "To begin, {SIGN_IN} to the SAP portal.",
      1,
      [0, 2, 27, 30],
      0,
      38,
    ];
    const settled = "To begin, {SIGN_IN} to the {PRODUCT} portal.";
    const result = countTemplates(
      copies(40, () => doc(GUIDES, stored)),
      sap,
    );
    const expected = new Map([
      [templateHash(settled), { text: settled, uses: 40, docs: 40 }],
    ]);
    expect(result.repo).toEqual(expected);
    expect(result.docTypes).toEqual(new Map([["guides", expected]]));
  });

  it("counts the same template twice in one doc as 2 uses, 1 doc", () => {
    const a = tpl("Open the Menu now.", ["Open", "Menu"]);
    const result = countTemplates([doc(GUIDES, a, a), doc(GUIDES, a)], sap);
    const hash = templateHash("Open the Menu now.");
    expect(result.repo.get(hash)).toEqual({
      text: "Open the Menu now.",
      uses: 3,
      docs: 2,
    });
    const single = countTemplates([doc(GUIDES, a, a), doc(GUIDES)], sap);
    expect(single.repo.size).toBe(0);
  });

  it("drops a template used in one doc only", () => {
    const a = tpl("Open the Menu now.", ["Open", "Menu"]);
    const b = tpl("Close the Menu now.", ["Close", "Menu"]);
    const result = countTemplates([doc(GUIDES, a, b), doc(GUIDES, a)], sap);
    expect([...result.repo.values()].map((c) => c.text)).toEqual([
      "Open the Menu now.",
    ]);
  });

  it("keeps a template in the repo and in both types when two types share it", () => {
    const a = tpl("Open the Menu now.", ["Open", "Menu"]);
    const result = countTemplates(
      [doc(GUIDES, a), doc({ from: "frontmatter", type: "howto" }, a)],
      sap,
    );
    const hash = templateHash("Open the Menu now.");
    const one = { text: "Open the Menu now.", uses: 1, docs: 1 };
    expect(result.repo.get(hash)).toEqual({ ...one, uses: 2, docs: 2 });
    expect(result.docTypes.get("guides")?.get(hash)).toEqual(one);
    expect(result.docTypes.get("howto")?.get(hash)).toEqual(one);
    expect([...result.docTypes.keys()]).toEqual(["guides", "howto"]);
  });

  it("counts a type-none doc in the repo only", () => {
    const a = tpl("Open the Menu now.", ["Open", "Menu"]);
    const result = countTemplates([doc(NONE, a), doc(NONE, a)], sap);
    expect(result.repo.size).toBe(1);
    expect(result.docTypes.size).toBe(0);
  });

  it("drops a doc type that keeps nothing", () => {
    const a = tpl("Open the Menu now.", ["Open", "Menu"]);
    const b = tpl("Close the Menu now.", ["Close", "Menu"]);
    const result = countTemplates(
      [doc(NONE, a), doc(NONE, a), doc(GUIDES, b)],
      sap,
    );
    expect(result.repo.size).toBe(1);
    expect(result.docTypes.size).toBe(0);
  });

  it("counts a doc with no templates as nothing", () => {
    const a = tpl("Open the Menu now.", ["Open", "Menu"]);
    const result = countTemplates(
      [doc(GUIDES), doc(GUIDES, a), doc(NONE)],
      sap,
    );
    expect(result.repo.size).toBe(0);
    expect(countTemplates([], sap).repo.size).toBe(0);
  });

  it("counts two stored texts that settle to the same text as one template", () => {
    const a = tpl("Use SAP now.", ["Use", "SAP"]);
    const b = tpl("Use Sap now.", ["Use", "Sap"]);
    const result = countTemplates([doc(GUIDES, a), doc(GUIDES, b)], sap);
    expect(result.repo.size).toBe(1);
    expect(result.repo.get(templateHash("Use {PRODUCT} now."))).toEqual({
      text: "Use {PRODUCT} now.",
      uses: 2,
      docs: 2,
    });
  });

  it("sorts every map by key and ignores doc order", () => {
    const texts = ["Open the A now.", "Open the B now.", "Open the C now."];
    const stored = texts.map((text) => tpl(text, ["Open"]));
    const docs: TemplateDoc[] = [];
    for (const type of ["zeta", "alpha", "mid"]) {
      docs.push(
        doc({ from: "folder", type }, ...stored),
        doc({ from: "folder", type }, ...stored),
      );
    }
    const forward = countTemplates(docs, sap);
    const backward = countTemplates([...docs].reverse(), sap);
    const keys = [...forward.repo.keys()];
    expect(keys).toEqual([...keys].sort());
    expect([...forward.docTypes.keys()]).toEqual(["alpha", "mid", "zeta"]);
    for (const scope of forward.docTypes.values()) {
      const scopeKeys = [...scope.keys()];
      expect(scopeKeys).toEqual([...scopeKeys].sort());
    }
    expect(forward).toEqual(backward);
    expect([...backward.repo.keys()]).toEqual(keys);
    expect([...backward.docTypes.keys()]).toEqual(["alpha", "mid", "zeta"]);
  });
});

describe("countTemplates caps", () => {
  const textOf = (index: number): string =>
    "Open item " + String(index) + " now.";
  const hashOf = (index: number): string => templateHash(textOf(index));
  const stored = (from: number, to: number): StoredTemplate[] =>
    Array.from({ length: to - from }, (_, i) => [
      textOf(from + i),
      1,
      [],
      0,
      1,
    ]);
  const sorted = (hashes: string[]): string[] => [...hashes].sort();

  // About 0.5 to 0.8 s here; Ubuntu CI runs several times slower than the 5 s default allows.
  it(
    "keeps the most used templates, then the lowest hashes",
    { timeout: 30_000 },
    () => {
      const types = ["t0", "t1", "t2", "t3", "t4", "t5"];
      const docs: TemplateDoc[] = types.map((type, index) => ({
        docType: { from: "folder", type },
        // Ten more templates, used in two docs only, rank below the rest.
        templates: stored(0, MAX_SAVED_TEMPLATES + (index < 2 ? 10 : 0)),
      }));
      const result = countTemplates(docs, new Set());
      const expected = sorted(
        Array.from({ length: MAX_SAVED_TEMPLATES }, (_, i) => hashOf(i)),
      );
      expect([...result.repo.keys()]).toEqual(expected);
      expect(result.repo.get(hashOf(0))?.docs).toBe(6);

      // The row budget stops at a template boundary: 16,666 templates of 6 rows.
      const perTemplate = types.length;
      const withRows = Math.floor(MAX_SAVED_TEMPLATE_TYPE_ROWS / perTemplate);
      const firstRows = expected.slice(0, withRows);
      let rows = 0;
      for (const scope of result.docTypes.values()) {
        expect([...scope.keys()]).toEqual(firstRows);
        rows += scope.size;
      }
      expect(rows).toBe(withRows * perTemplate);
      expect(rows + perTemplate).toBeGreaterThan(MAX_SAVED_TEMPLATE_TYPE_ROWS);
    },
  );

  // About 0.5 to 0.8 s here; Ubuntu CI runs several times slower than the 5 s default allows.
  it("breaks a tie in the number of docs by hash", { timeout: 30_000 }, () => {
    const docs: TemplateDoc[] = ["a", "b"].map((type) => ({
      docType: { from: "folder", type },
      templates: stored(0, MAX_SAVED_TEMPLATES + 10),
    }));
    const result = countTemplates(docs, new Set());
    const all = sorted(
      Array.from({ length: MAX_SAVED_TEMPLATES + 10 }, (_, i) => hashOf(i)),
    );
    expect([...result.repo.keys()]).toEqual(all.slice(0, MAX_SAVED_TEMPLATES));
    expect([...(result.docTypes.get("a")?.keys() ?? [])]).toEqual(
      all.slice(0, MAX_SAVED_TEMPLATES),
    );
  });
});
