import { expectLinearTime } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import type { IndexedDoc } from "../indexer/build-index.js";
import type { CheckFlag, CountsScope } from "./check-model.js";
import {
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

function doc(path: string): IndexedDoc {
  return {
    path,
    blobId: "blob:" + path,
    syntax: "markdown",
    outcome: "analysed",
    docType: undefined,
    weight: 1,
  };
}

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

const NAMES = ["__proto__", "constructor", "toString", "hasOwnProperty"];

describe("names that exist on every object", () => {
  it("orders docs in folders and files with such names", () => {
    const docs = NAMES.flatMap((name) => [
      doc(name + "/" + name + ".md"),
      doc(name + "/other.md"),
    ]);
    docs.push(doc("__proto__.md"));
    const dates = new Map<string, number>();
    const ordered = orderEvidenceDocs(docs, "toString/page.md", dates);
    expect(ordered.map((d) => d.path).toSorted()).toEqual(
      docs.map((d) => d.path).toSorted(),
    );
    // Same folder as the page first, then the spread across folders.
    expect(ordered.slice(0, 2).map((d) => d.path)).toEqual([
      "toString/other.md",
      "toString/toString.md",
    ]);
    expect(ordered[2]?.path).toBe("__proto__.md");
    // One folder per name plus the root: the spread must reach each doc once.
    expect(new Set(ordered.map((d) => d.path)).size).toBe(docs.length);
  });

  it("picks evidence for dimensions and values with such names", async () => {
    const docs = [doc("a.md"), doc("b.md")];
    const requests = NAMES.map((name): CheckEvidenceRequest => ({
      dimension: name,
      value: name,
      scope: REPO,
    }));
    const store = new Map<string, StoredLines>(
      docs.map((d) => [
        d.blobId,
        {
          syntax: "markdown",
          lines: new Map([
            [storedLineKey("__proto__", "__proto__"), { line: 3, text: "t" }],
          ]),
        },
      ]),
    );
    const evidence = await pickCheckEvidence({
      docs,
      requests,
      readLines: (blobId) => Promise.resolve(store.get(blobId)),
    });
    for (const request of requests) {
      expect(evidence.get(request)).toHaveLength(
        request.dimension === "__proto__" ? 2 : 0,
      );
    }
    // Inherited names must not look like known requests.
    const unknown: CheckEvidenceRequest = {
      dimension: "valueOf",
      value: "constructor",
      scope: REPO,
    };
    expect(evidence.get(unknown)).toEqual([]);
  });
});

describe("keys never collide", () => {
  const first: CheckEvidenceRequest = {
    dimension: 'a","b',
    value: "c",
    scope: REPO,
  };
  const second: CheckEvidenceRequest = {
    dimension: "a",
    value: 'b","c',
    scope: REPO,
  };
  const commaFirst: CheckEvidenceRequest = {
    dimension: "a,b",
    value: "c",
    scope: REPO,
  };
  const commaSecond: CheckEvidenceRequest = {
    dimension: "a",
    value: "b,c",
    scope: REPO,
  };

  it("keeps requests whose joined keys would be equal apart", () => {
    for (const [one, two] of [
      [first, second],
      [commaFirst, commaSecond],
    ] as const) {
      const requests = evidenceRequestsFor({
        flags: [
          flag(one.dimension, one.value, one.scope),
          flag(two.dimension, two.value, two.scope),
        ],
        noClearConvention: [],
        tooFewDocs: [],
      });
      expect(requests).toEqual([one, two]);
    }
  });

  it("keeps the scope's text apart from the dimension and winner", () => {
    // Joined with commas, both read "a,b,doc-type,doc-type,c".
    const requests = evidenceRequestsFor({
      flags: [
        flag("a", "b,doc-type", { kind: "doc-type", docType: "c" }),
        flag("a", "b", { kind: "doc-type", docType: "doc-type,c" }),
      ],
      noClearConvention: [],
      tooFewDocs: [],
    });
    expect(requests).toHaveLength(2);
  });

  it("gives a request only its own stored line", async () => {
    const docs = [doc("a.md")];
    for (const [asked, stored] of [
      [first, second],
      [commaFirst, commaSecond],
      [second, first],
      [commaSecond, commaFirst],
    ] as const) {
      const entry: StoredLines = {
        syntax: "markdown",
        lines: new Map([
          [
            storedLineKey(stored.dimension, stored.value),
            { line: 7, text: "t" },
          ],
        ]),
      };
      const evidence = await pickCheckEvidence({
        docs,
        requests: [first, second, commaFirst, commaSecond],
        readLines: () => Promise.resolve(entry),
      });
      expect(evidence.get(stored)).toHaveLength(1);
      expect(evidence.get(asked)).toHaveLength(asked === stored ? 1 : 0);
    }
  });
});

describe("ordering many docs stays linear", () => {
  function buildDocs(
    count: number,
    folderCount: number,
    folderOf: (index: number, folders: number) => number,
  ): IndexedDoc[] {
    return Array.from({ length: count }, (_, i) =>
      doc("f" + String(folderOf(i, folderCount)) + "/d" + String(i) + ".md"),
    );
  }

  function run(
    folderOf: (index: number, folders: number) => number,
    dateOf: (index: number) => number | undefined,
  ): (size: number) => () => unknown {
    return (size) => {
      const docs = buildDocs(size, Math.max(1, size / 10), folderOf);
      const dates = new Map<string, number>();
      docs.forEach((d, i) => {
        const time = dateOf(i);
        if (time !== undefined) dates.set(d.path, time);
      });
      return () => orderEvidenceDocs(docs, "page.md", dates);
    };
  }

  const check = {
    probe: { size: 20_000, limitMs: 400 },
    sizes: [2_500, 5_000, 20_000] as [number, ...number[], number],
    smallLimitMs: 150,
    largeLimitMs: 400,
    slack: 4,
  };

  it("20,000 docs across 2,000 folders at one time", () => {
    expectLinearTime({
      ...check,
      // Alone this takes 13 to 18 ms at 20,000 docs, so the floor is over 20 times that.
      // Guard: catches a blow-up, not a cheap quadratic; the cheapest quadratic mutant (about 50 to 100 ms at 20,000 docs) is too small to catch under a load-safe floor.
      floorMs: 400,
      prepare: run(
        (i, folders) => i % folders,
        () => 1,
      ),
    });
  });

  it("one huge folder next to many one-doc folders", () => {
    expectLinearTime({
      ...check,
      // Alone this takes 13 to 18 ms at 20,000 docs, so the floor is over 20 times that.
      // Guard: catches a blow-up, not a cheap quadratic; the cheapest quadratic mutant (about 50 to 100 ms at 20,000 docs) is too small to catch under a load-safe floor.
      floorMs: 400,
      prepare: run(
        (i, folders) => (i % 2 === 0 ? 0 : i % folders),
        () => undefined,
      ),
    });
  });

  it("every doc at its own time", () => {
    expectLinearTime({
      ...check,
      // Alone this takes 15 to 25 ms at 10,000 docs, so the floor is over 20 times that.
      probe: { size: 7_000, limitMs: 300 },
      sizes: [1_250, 2_500, 10_000],
      smallLimitMs: 150,
      largeLimitMs: 500,
      floorMs: 500,
      prepare: run(
        (i, folders) => i % folders,
        (i) => i,
      ),
    });
  });
});
