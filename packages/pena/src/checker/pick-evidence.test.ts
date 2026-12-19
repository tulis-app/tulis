import { describe, expect, it } from "vitest";
import type { IndexedDoc } from "../indexer/build-index.js";
import type { CheckFlag, CheckOutcome, CountsScope } from "./check-model.js";
import {
  MAX_CHECK_EVIDENCE,
  storedLineKey,
  type CheckEvidenceRequest,
  type StoredLines,
} from "./evidence-model.js";
import {
  evidenceRequestsFor,
  orderEvidenceDocs,
  pickCheckEvidence,
} from "./pick-evidence.js";

const REPO: CountsScope = { kind: "repo", reason: "no-doc-type" };
const GUIDE: CountsScope = { kind: "doc-type", docType: "guide" };

function flag(
  dimension: string,
  winner: string,
  scope: CountsScope,
): CheckFlag {
  return {
    observation: {
      dimension,
      value: "other",
      range: { start: 0, end: 1 },
      line: 1,
      text: "x",
    },
    winner,
    confidence: { score: 0.5, level: "hint", inputs: [] },
    verdict: {
      dimension,
      scope,
      decision: {
        dimension,
        status: "convention",
        winner,
        totalObservations: 1,
        docs: 1,
        values: [],
        otherValues: 0,
        otherObservations: 0,
      },
    },
  };
}

function outcomeOf(flags: CheckFlag[]): CheckOutcome {
  return { flags, noClearConvention: [], tooFewDocs: [] };
}

function doc(
  path: string,
  extra: Partial<IndexedDoc> & { type?: string } = {},
): IndexedDoc {
  const { type, ...rest } = extra;
  return {
    path,
    blobId: "blob-" + path,
    syntax: "markdown",
    outcome: "analysed",
    docType: type === undefined ? undefined : { from: "frontmatter", type },
    weight: 1,
    ...rest,
  };
}

const paths = (docs: readonly IndexedDoc[]): string[] =>
  docs.map((d) => d.path);

describe("evidenceRequestsFor", () => {
  it("collapses duplicates and keeps first-flag order", () => {
    const requests = evidenceRequestsFor(
      outcomeOf([
        flag("b", "x", REPO),
        flag("a", "y", REPO),
        flag("b", "x", REPO),
        flag("a", "y", REPO),
      ]),
    );
    expect(requests).toEqual([
      { dimension: "b", value: "x", scope: REPO },
      { dimension: "a", value: "y", scope: REPO },
    ]);
  });

  it("keeps the same dimension and winner in two scopes as two requests", () => {
    const requests = evidenceRequestsFor(
      outcomeOf([flag("a", "x", REPO), flag("a", "x", GUIDE)]),
    );
    expect(requests.map((r) => r.scope)).toEqual([REPO, GUIDE]);
  });

  it("has no requests without flags", () => {
    expect(evidenceRequestsFor(outcomeOf([]))).toEqual([]);
  });
});

describe("orderEvidenceDocs", () => {
  it("puts the page's folder first even when older, then newest first, undated last", () => {
    const docs = [
      doc("z/old.md"),
      doc("a/new.md"),
      doc("docs/mine-old.md"),
      doc("docs/mine-new.md"),
      doc("m/mid.md"),
    ];
    const dates = new Map([
      ["z/old.md", 10],
      ["a/new.md", 300],
      ["docs/mine-old.md", 1],
      ["docs/mine-new.md", 2],
      ["m/mid.md", 200],
    ]);
    expect(paths(orderEvidenceDocs(docs, "docs/page.md", dates))).toEqual([
      "docs/mine-new.md",
      "docs/mine-old.md",
      "a/new.md",
      "m/mid.md",
      "z/old.md",
    ]);
    const undated = orderEvidenceDocs(
      [doc("a/u.md"), doc("b/d.md")],
      "docs/page.md",
      new Map([["b/d.md", 5]]),
    );
    expect(paths(undated)).toEqual(["b/d.md", "a/u.md"]);
  });

  it("spreads across folders inside equal times", () => {
    const docs = [
      doc("c/1.md"),
      doc("a/2.md"),
      doc("a/1.md"),
      doc("b/1.md"),
      doc("a/3.md"),
      doc("c/2.md"),
      doc("a/4.md"),
    ];
    const dates = new Map(docs.map((d) => [d.path, 50]));
    expect(paths(orderEvidenceDocs(docs, "page.md", dates))).toEqual([
      "a/1.md",
      "b/1.md",
      "c/1.md",
      "a/2.md",
      "c/2.md",
      "a/3.md",
      "a/4.md",
    ]);
  });

  it("spreads the undated run and keeps runs of other times apart", () => {
    const docs = [
      doc("a/2.md"),
      doc("a/1.md"),
      doc("b/1.md"),
      doc("a/dated.md"),
    ];
    const dates = new Map([["a/dated.md", 9]]);
    expect(paths(orderEvidenceDocs(docs, "page.md", dates))).toEqual([
      "a/dated.md",
      "a/1.md",
      "b/1.md",
      "a/2.md",
    ]);
  });

  it("orders two docs by their folders, as larger runs do", () => {
    // "a-b/x.md" sorts before "a/y.md" by path, but folder "a" before "a-b".
    const docs = [doc("a-b/x.md"), doc("a/y.md")];
    const dates = new Map(docs.map((d) => [d.path, 5]));
    expect(paths(orderEvidenceDocs(docs, "page.md", dates))).toEqual([
      "a/y.md",
      "a-b/x.md",
    ]);
  });

  it("orders the page's folder by time, then path", () => {
    const docs = [doc("d/b.md"), doc("d/a.md"), doc("d/c.md")];
    const dates = new Map([["d/c.md", 7]]);
    expect(paths(orderEvidenceDocs(docs, "d/page.md", dates))).toEqual([
      "d/c.md",
      "d/a.md",
      "d/b.md",
    ]);
  });

  it("leaves out the page itself and non-analysed docs", () => {
    const docs = [
      doc("docs/page.md"),
      doc("docs/skipped.md", { outcome: "skipped" }),
      doc("docs/big.md", { outcome: "too-large" }),
      doc("docs/gone.md", { outcome: "missing" }),
      doc("other/page.md"),
    ];
    expect(paths(orderEvidenceDocs(docs, "docs/page.md", new Map()))).toEqual([
      "other/page.md",
    ]);
  });

  it("keeps another path with the same blob as the page", () => {
    const docs = [
      doc("docs/page.md", { blobId: "same" }),
      doc("docs/copy.md", { blobId: "same" }),
    ];
    expect(paths(orderEvidenceDocs(docs, "docs/page.md", new Map()))).toEqual([
      "docs/copy.md",
    ]);
  });

  it("treats the root as the folder of a root-level page", () => {
    const docs = [doc("a/new.md"), doc("root.md"), doc("sub/x.md")];
    const dates = new Map([
      ["a/new.md", 100],
      ["root.md", 1],
    ]);
    expect(paths(orderEvidenceDocs(docs, "page.md", dates))).toEqual([
      "root.md",
      "a/new.md",
      "sub/x.md",
    ]);
  });
});

const DIM = "heading.case.h1";

function lines(
  entries: readonly [dimension: string, value: string, line: number][],
  syntax = "markdown",
): StoredLines {
  return {
    syntax,
    lines: new Map(
      entries.map(([d, v, line]) => [
        storedLineKey(d, v),
        { line, text: "text " + String(line) },
      ]),
    ),
  };
}

function fakeReader(
  store: ReadonlyMap<string, StoredLines>,
  delayFor: (blobId: string) => number = () => 0,
): {
  calls: string[];
  read: (blobId: string) => Promise<StoredLines | undefined>;
} {
  const calls: string[] = [];
  return {
    calls,
    read: async (blobId) => {
      calls.push(blobId);
      await new Promise<void>((resolve) => {
        setTimeout(resolve, delayFor(blobId));
      });
      return store.get(blobId);
    },
  };
}

const sentence: CheckEvidenceRequest = {
  dimension: DIM,
  value: "sentence",
  scope: REPO,
};

function manyDocs(count: number): IndexedDoc[] {
  return Array.from({ length: count }, (_, i) => doc("d/" + String(i) + ".md"));
}

function storeFor(
  docs: readonly IndexedDoc[],
  value = "sentence",
): Map<string, StoredLines> {
  return new Map(docs.map((d, i) => [d.blobId, lines([[DIM, value, i + 1]])]));
}

describe("pickCheckEvidence", () => {
  it("picks the first five in order with line and text from the stored line", async () => {
    const docs = manyDocs(8);
    const reader = fakeReader(storeFor(docs));
    const evidence = await pickCheckEvidence({
      docs,
      requests: [sentence],
      readLines: reader.read,
    });
    expect(evidence.get(sentence)).toEqual(
      docs.slice(0, MAX_CHECK_EVIDENCE).map((d, i) => ({
        file: d.path,
        line: i + 1,
        text: "text " + String(i + 1),
      })),
    );
    expect(evidence.unavailableDocs).toBe(0);
  });

  it("stops reading once every request is full", async () => {
    const docs = manyDocs(40);
    const reader = fakeReader(storeFor(docs));
    await pickCheckEvidence({
      docs,
      requests: [sentence],
      readLines: reader.read,
      maxReadsInFlight: 1,
    });
    expect(reader.calls).toHaveLength(MAX_CHECK_EVIDENCE);
    const wide = fakeReader(storeFor(docs));
    await pickCheckEvidence({
      docs,
      requests: [sentence],
      readLines: wide.read,
      maxReadsInFlight: 3,
    });
    expect(wide.calls).toHaveLength(6);
  });

  it("makes no reads without requests", async () => {
    const docs = manyDocs(3);
    const reader = fakeReader(storeFor(docs));
    const evidence = await pickCheckEvidence({
      docs,
      requests: [],
      readLines: reader.read,
    });
    expect(reader.calls).toEqual([]);
    expect(evidence.get(sentence)).toEqual([]);
    expect(evidence.unavailableDocs).toBe(0);
  });

  it("answers an unknown request with nothing", async () => {
    const docs = manyDocs(2);
    const evidence = await pickCheckEvidence({
      docs,
      requests: [sentence],
      readLines: fakeReader(storeFor(docs)).read,
    });
    expect(evidence.get({ ...sentence, value: "title" })).toEqual([]);
    expect(evidence.get({ ...sentence, scope: GUIDE })).toEqual([]);
  });

  it("answers by value, not by object identity", async () => {
    const docs = manyDocs(2);
    const request: CheckEvidenceRequest = {
      dimension: DIM,
      value: "sentence",
      scope: { kind: "doc-type", docType: "guide" },
    };
    const guides = docs.map((d) => ({
      ...d,
      docType: { from: "rule", type: "guide", rule: 0 } as const,
    }));
    const evidence = await pickCheckEvidence({
      docs: guides,
      requests: [request],
      readLines: fakeReader(storeFor(guides)).read,
    });
    const copy: CheckEvidenceRequest = {
      dimension: DIM,
      value: "sentence",
      scope: { kind: "doc-type", docType: "guide" },
    };
    expect(evidence.get(copy)).toHaveLength(2);
  });

  it("gives a doc-type request only docs of that type", async () => {
    const docs = [
      doc("a.md", { type: "ref" }),
      doc("b.md", { type: "guide" }),
      doc("c.md"),
      doc("d.md", { type: "guide" }),
    ];
    const request: CheckEvidenceRequest = { ...sentence, scope: GUIDE };
    const reader = fakeReader(storeFor(docs));
    const evidence = await pickCheckEvidence({
      docs,
      requests: [request, sentence],
      readLines: reader.read,
    });
    expect(evidence.get(request).map((e) => e.file)).toEqual(["b.md", "d.md"]);
    expect(evidence.get(sentence).map((e) => e.file)).toEqual([
      "a.md",
      "b.md",
      "c.md",
      "d.md",
    ]);
  });

  it("never matches a doc with no doc type to a doc-type request", async () => {
    const none: IndexedDoc = { ...doc("a.md"), docType: { from: "none" } };
    const request: CheckEvidenceRequest = { ...sentence, scope: GUIDE };
    const reader = fakeReader(storeFor([none]));
    const evidence = await pickCheckEvidence({
      docs: [none, doc("b.md")],
      requests: [request],
      readLines: reader.read,
    });
    expect(evidence.get(request)).toEqual([]);
    expect(reader.calls).toEqual([]);
  });

  it("skips and counts a missing entry and a syntax mismatch", async () => {
    const docs = [doc("a.md"), doc("b.md"), doc("c.md"), doc("d.md")];
    const store = new Map<string, StoredLines>([
      [docs[1]?.blobId ?? "", lines([[DIM, "sentence", 4]], "mdx")],
      [docs[2]?.blobId ?? "", lines([[DIM, "sentence", 9]])],
      [docs[3]?.blobId ?? "", lines([[DIM, "title", 1]])],
    ]);
    const evidence = await pickCheckEvidence({
      docs,
      requests: [sentence],
      readLines: fakeReader(store).read,
    });
    expect(evidence.get(sentence)).toEqual([
      { file: "c.md", line: 9, text: "text 9" },
    ]);
    expect(evidence.unavailableDocs).toBe(2);
  });

  it("reads each blob once and shares it between paths", async () => {
    const docs = [
      doc("a.md", { blobId: "same" }),
      doc("b.md", { blobId: "same" }),
      doc("c.md", { blobId: "other" }),
    ];
    const store = new Map<string, StoredLines>([
      ["same", lines([[DIM, "sentence", 2]])],
    ]);
    for (const maxReadsInFlight of [1, 16]) {
      const reader = fakeReader(store);
      const evidence = await pickCheckEvidence({
        docs,
        requests: [sentence],
        readLines: reader.read,
        maxReadsInFlight,
      });
      expect(reader.calls.toSorted()).toEqual(["other", "same"]);
      expect(evidence.get(sentence).map((e) => e.file)).toEqual([
        "a.md",
        "b.md",
      ]);
      expect(evidence.unavailableDocs).toBe(1);
    }
  });

  it("gives the same result for any window size and read timing", async () => {
    const docs = manyDocs(30);
    const store = storeFor(docs);
    for (let i = 3; i < 30; i += 4) store.delete(docs[i]?.blobId ?? "");
    const other: CheckEvidenceRequest = {
      dimension: DIM,
      value: "sentence",
      scope: GUIDE,
    };
    const results: unknown[] = [];
    for (const maxReadsInFlight of [1, 3, 16]) {
      for (const reverse of [false, true]) {
        const delay = (blob: string): number =>
          reverse ? 30 - Number(/\d+/.exec(blob)?.[0] ?? 0) : 0;
        const evidence = await pickCheckEvidence({
          docs,
          requests: [sentence, other],
          readLines: fakeReader(store, delay).read,
          maxReadsInFlight,
        });
        results.push({
          lines: evidence.get(sentence),
          other: evidence.get(other),
          unavailable: evidence.unavailableDocs,
        });
      }
    }
    for (const result of results) expect(result).toEqual(results[0]);
    expect(results[0]).toMatchObject({ unavailable: 1 });
  });

  it("does not count an unusable doc it would not have read alone", async () => {
    // With a window of 16 the missing last doc is read with the five that
    // fill the request, but a window of 1 never reads it.
    const docs = [...manyDocs(MAX_CHECK_EVIDENCE), doc("z/missing.md")];
    const store = storeFor(docs.slice(0, MAX_CHECK_EVIDENCE));
    for (const maxReadsInFlight of [1, 16]) {
      const evidence = await pickCheckEvidence({
        docs,
        requests: [sentence],
        readLines: fakeReader(store).read,
        maxReadsInFlight,
      });
      expect(evidence.get(sentence)).toHaveLength(MAX_CHECK_EVIDENCE);
      expect(evidence.unavailableDocs).toBe(0);
    }
  });

  it("rejects when the reader rejects", async () => {
    await expect(
      pickCheckEvidence({
        docs: manyDocs(1),
        requests: [sentence],
        readLines: () => Promise.reject(new Error("bug")),
      }),
    ).rejects.toThrow("bug");
  });

  it("refuses a bad window size", async () => {
    for (const maxReadsInFlight of [0, -1, 1.5, Number.NaN]) {
      await expect(
        pickCheckEvidence({
          docs: [],
          requests: [],
          readLines: () => Promise.resolve(undefined),
          maxReadsInFlight,
        }),
      ).rejects.toThrow(RangeError);
    }
  });
});

describe("pickCheckEvidence templates", () => {
  const hash = "h".repeat(64);

  function withTemplates(
    docs: readonly IndexedDoc[],
  ): Map<string, StoredLines> {
    return new Map(
      docs.map((d, i) => [
        d.blobId,
        {
          syntax: "markdown",
          lines: new Map(),
          templates: new Map([[hash, { line: i + 1, start: i, end: i + 9 }]]),
        },
      ]),
    );
  }

  it("picks five example sentences in doc order, from picked docs only", async () => {
    const docs = manyDocs(12);
    const reader = fakeReader(withTemplates(docs));
    const texts: string[] = [];
    const evidence = await pickCheckEvidence({
      docs,
      requests: [],
      readLines: reader.read,
      maxReadsInFlight: 2,
      templateHashes: [hash, hash],
      readTemplateText: (picked, found) => {
        texts.push(picked.path);
        return Promise.resolve(`sentence ${String(found.line)}`);
      },
    });
    expect(evidence.getTemplate(hash)).toEqual(
      docs.slice(0, MAX_CHECK_EVIDENCE).map((d, i) => ({
        file: d.path,
        line: i + 1,
        text: `sentence ${String(i + 1)}`,
      })),
    );
    expect(texts).toEqual(docs.slice(0, MAX_CHECK_EVIDENCE).map((d) => d.path));
    expect(evidence.getTemplate("other")).toEqual([]);
  });

  it("counts a doc whose text cannot be read once and moves on", async () => {
    const docs = manyDocs(7);
    const reader = fakeReader(withTemplates(docs));
    const evidence = await pickCheckEvidence({
      docs,
      requests: [],
      readLines: reader.read,
      templateHashes: [hash],
      readTemplateText: (picked) =>
        Promise.resolve(picked.path === "d/1.md" ? undefined : "ok"),
    });
    expect(evidence.getTemplate(hash).map((l) => l.file)).toEqual([
      "d/0.md",
      "d/2.md",
      "d/3.md",
      "d/4.md",
      "d/5.md",
    ]);
    expect(evidence.unavailableDocs).toBe(1);
  });

  it("gives nothing and reads nothing when no hash is asked for", async () => {
    const docs = manyDocs(3);
    const reader = fakeReader(withTemplates(docs));
    const evidence = await pickCheckEvidence({
      docs,
      requests: [],
      readLines: reader.read,
    });
    expect(evidence.getTemplate(hash)).toEqual([]);
    expect(reader.calls).toEqual([]);
  });
});
