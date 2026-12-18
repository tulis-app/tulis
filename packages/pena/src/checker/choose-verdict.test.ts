import { describe, expect, it } from "vitest";
import type {
  DocTypeCounts,
  IndexCounts,
  ScopeCounts,
  ValueCount,
} from "../indexer/aggregate.js";
import { chooseVerdict } from "./choose-verdict.js";

const SETTINGS = { threshold: 0.8, minDocs: 5 };
const DIM = "heading.case";

type Spec = readonly [value: string, observations: number, docs: number];

/** A scope whose one dimension has these values and this many docs with it. */
function scope(
  docs: number,
  dimensionDocs: number,
  values: readonly Spec[],
): ScopeCounts {
  const byValue = new Map<string, ValueCount>();
  for (const [value, observations, valueDocs] of values) {
    byValue.set(value, {
      observations,
      docs: valueDocs,
      weight: observations,
    });
  }
  return {
    docs,
    dimensions: values.length === 0 ? new Map() : new Map([[DIM, byValue]]),
    dimensionDocs:
      values.length === 0 ? new Map() : new Map([[DIM, dimensionDocs]]),
  };
}

function typeScope(base: ScopeCounts): DocTypeCounts {
  return {
    ...base,
    assignedBy: { frontmatter: 0, folder: 0, rules: new Map() },
  };
}

function counts(
  repo: ScopeCounts,
  types: Readonly<Record<string, ScopeCounts>> = {},
): IndexCounts {
  return {
    repo,
    docTypes: new Map(
      Object.entries(types).map(([name, base]) => [name, typeScope(base)]),
    ),
    untypedDocs: 0,
  };
}

const REPO_SENTENCE = scope(40, 30, [
  ["sentence", 90, 28],
  ["title", 10, 2],
]);
const TUTORIAL_TITLE = scope(10, 10, [
  ["title", 20, 10],
  ["sentence", 0, 0],
]);

describe("chooseVerdict", () => {
  it("uses the doc type when it has a clear winner", () => {
    const verdict = chooseVerdict(
      DIM,
      counts(REPO_SENTENCE, { tutorial: TUTORIAL_TITLE }),
      "tutorial",
      SETTINGS,
    );
    expect(verdict.dimension).toBe(DIM);
    expect(verdict.scope).toEqual({ kind: "doc-type", docType: "tutorial" });
    expect(verdict.decision.status).toBe("convention");
    expect(verdict.decision.winner).toBe("title");
  });

  it("uses the doc type's winner when repo and doc type disagree", () => {
    const verdict = chooseVerdict(
      DIM,
      counts(REPO_SENTENCE, { tutorial: TUTORIAL_TITLE }),
      "tutorial",
      SETTINGS,
    );
    const repoVerdict = chooseVerdict(
      DIM,
      counts(REPO_SENTENCE),
      undefined,
      SETTINGS,
    );
    expect(repoVerdict.decision.winner).toBe("sentence");
    expect(verdict.decision.winner).toBe("title");
  });

  it("falls back to repo when the dimension is absent from the doc type", () => {
    const verdict = chooseVerdict(
      DIM,
      counts(REPO_SENTENCE, { tutorial: scope(10, 0, []) }),
      "tutorial",
      SETTINGS,
    );
    expect(verdict.scope).toEqual({
      kind: "repo",
      reason: "too-few-docs-in-doc-type",
    });
    expect(verdict.decision.winner).toBe("sentence");
  });

  it("falls back when the doc type has too few docs with the check", () => {
    const verdict = chooseVerdict(
      DIM,
      counts(REPO_SENTENCE, { tutorial: scope(10, 4, [["title", 4, 4]]) }),
      "tutorial",
      SETTINGS,
    );
    expect(verdict.scope).toEqual({
      kind: "repo",
      reason: "too-few-docs-in-doc-type",
    });
    expect(verdict.decision.status).toBe("convention");
  });

  it("falls back when a clear top value is in fewer than minDocs docs", () => {
    const verdict = chooseVerdict(
      DIM,
      counts(REPO_SENTENCE, {
        tutorial: scope(10, 8, [
          ["title", 40, 4],
          ["sentence", 0, 0],
        ]),
      }),
      "tutorial",
      SETTINGS,
    );
    expect(verdict.scope).toEqual({
      kind: "repo",
      reason: "too-few-docs-in-doc-type",
    });
    expect(verdict.decision.winner).toBe("sentence");
  });

  it("falls back when the doc type is too small overall", () => {
    const verdict = chooseVerdict(
      DIM,
      counts(REPO_SENTENCE, { tutorial: scope(2, 2, [["title", 2, 2]]) }),
      "tutorial",
      SETTINGS,
    );
    expect(verdict.scope).toEqual({
      kind: "repo",
      reason: "too-few-docs-in-doc-type",
    });
  });

  it("uses repo with no-doc-type when the page has no doc type", () => {
    const verdict = chooseVerdict(
      DIM,
      counts(REPO_SENTENCE, { tutorial: TUTORIAL_TITLE }),
      undefined,
      SETTINGS,
    );
    expect(verdict.scope).toEqual({ kind: "repo", reason: "no-doc-type" });
    expect(verdict.decision.winner).toBe("sentence");
  });

  it("uses repo with doc-type-not-in-prod for an unknown doc type", () => {
    const verdict = chooseVerdict(
      DIM,
      counts(REPO_SENTENCE, { tutorial: TUTORIAL_TITLE }),
      "how-to",
      SETTINGS,
    );
    expect(verdict.scope).toEqual({
      kind: "repo",
      reason: "doc-type-not-in-prod",
    });
    expect(verdict.decision.winner).toBe("sentence");
  });

  it("keeps too-few-docs when repo itself has too few, with a repo scope", () => {
    const verdict = chooseVerdict(
      DIM,
      counts(scope(3, 3, [["sentence", 3, 3]]), {
        tutorial: scope(2, 2, [["title", 2, 2]]),
      }),
      "tutorial",
      SETTINGS,
    );
    expect(verdict.scope).toEqual({
      kind: "repo",
      reason: "too-few-docs-in-doc-type",
    });
    expect(verdict.decision.status).toBe("too-few-docs");
    expect(verdict.decision.winner).toBeUndefined();
  });

  it("treats a dimension missing from repo as too-few-docs", () => {
    const verdict = chooseVerdict(
      DIM,
      counts(scope(40, 0, [])),
      undefined,
      SETTINGS,
    );
    expect(verdict.scope).toEqual({ kind: "repo", reason: "no-doc-type" });
    expect(verdict.decision.status).toBe("too-few-docs");
  });

  it("does not fall back when the doc type has no clear convention", () => {
    const verdict = chooseVerdict(
      DIM,
      counts(REPO_SENTENCE, {
        tutorial: scope(10, 10, [
          ["title", 12, 8],
          ["sentence", 8, 7],
        ]),
      }),
      "tutorial",
      SETTINGS,
    );
    expect(verdict.scope).toEqual({ kind: "doc-type", docType: "tutorial" });
    expect(verdict.decision.status).toBe("no-clear-convention");
  });
});
