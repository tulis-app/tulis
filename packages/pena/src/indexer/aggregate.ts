import type { DocType } from "../doc-types/resolve-doc-type.js";
import type { ExtractionProblem } from "../extract/run-extractors.js";
import type { WordCaseCount, WordForm } from "../headings/proper-nouns.js";
import type { AnalysedDoc, StoredFrontmatter } from "./doc-analysis.js";
import type { StoredTemplate } from "../templates/template-types.js";
import { isStillTitle } from "./settle-heading-case.js";

export interface ValueCount {
  readonly observations: number;
  readonly docs: number;
  /** Observations times each doc's recency weight, summed. */
  readonly weight: number;
}
/** Dimension to value to count, both sorted. */
export type DimensionCounts = ReadonlyMap<
  string,
  ReadonlyMap<string, ValueCount>
>;
export interface ScopeCounts {
  readonly docs: number;
  readonly dimensions: DimensionCounts;
  /** Dimension to the number of docs with at least one observation in it, sorted. */
  readonly dimensionDocs: ReadonlyMap<string, number>;
}
export interface DocTypeAssignment {
  readonly frontmatter: number;
  readonly folder: number;
  /** Rule index (0-based, as in config) to docs. */
  readonly rules: ReadonlyMap<number, number>;
}
export interface DocTypeCounts extends ScopeCounts {
  readonly assignedBy: DocTypeAssignment;
}
export interface IndexCounts {
  readonly repo: ScopeCounts;
  readonly docTypes: ReadonlyMap<string, DocTypeCounts>;
  /** Analysed docs whose type is none; they count in repo only. */
  readonly untypedDocs: number;
}

/** Observations per dimension and value. */
export type ObservationCounts = ReadonlyMap<
  string,
  ReadonlyMap<string, number>
>;

/** A title heading that learned proper nouns could still drop. */
export interface PendingTitle {
  readonly dimension: string;
  readonly keys: readonly string[];
}

/** What is kept of an analysed blob once its observations are counted. */
export interface AnalysedSummary {
  /** Everything except the pending title headings. */
  readonly counts: ObservationCounts;
  readonly pending: readonly PendingTitle[];
  readonly wordCase: ReadonlyMap<string, WordCaseCount>;
  /** Each key's most used written form in this doc. */
  readonly wordForms: ReadonlyMap<string, WordForm>;
  readonly frontmatter: StoredFrontmatter | undefined;
  readonly problems: readonly ExtractionProblem[];
  /** The doc's templates, kept until product names are known. */
  readonly templates: readonly StoredTemplate[];
}

function increment(
  counts: Map<string, Map<string, number>>,
  dimension: string,
  value: string,
): void {
  let values = counts.get(dimension);
  if (values === undefined) {
    values = new Map();
    counts.set(dimension, values);
  }
  values.set(value, (values.get(value) ?? 0) + 1);
}

/** Counts a doc's observations and sets its title headings aside, so the observations can be dropped. */
export function summariseAnalysis(analysis: AnalysedDoc): AnalysedSummary {
  const pendingIndexes = new Set<number>();
  const pending: PendingTitle[] = [];
  for (const heading of analysis.titleHeadings) {
    const observation = analysis.observations[heading.observation];
    if (observation === undefined) continue;
    pendingIndexes.add(heading.observation);
    pending.push({ dimension: observation.dimension, keys: heading.keys });
  }
  const counts = new Map<string, Map<string, number>>();
  analysis.observations.forEach((observation, index) => {
    if (pendingIndexes.has(index)) return;
    increment(counts, observation.dimension, observation.value);
  });
  const wordCase = new Map<string, WordCaseCount>();
  for (const [key, upper, lower] of analysis.wordCase) {
    wordCase.set(key, { upper, lower });
  }
  const wordForms = new Map<string, WordForm>();
  for (const [key, form, count, marked, lower] of analysis.wordForms) {
    wordForms.set(key, { form, count, marked, lower });
  }
  return {
    counts,
    pending,
    wordCase,
    wordForms,
    frontmatter: analysis.frontmatter,
    problems: analysis.problems,
    templates: analysis.templates,
  };
}

/** The doc's counts once proper nouns are known: a pending heading counts as title unless all its keys are learned. */
export function settleCounts(
  summary: AnalysedSummary,
  properNouns: ReadonlySet<string>,
): Map<string, Map<string, number>> {
  const settled = new Map<string, Map<string, number>>();
  for (const [dimension, values] of summary.counts) {
    settled.set(dimension, new Map(values));
  }
  for (const heading of summary.pending) {
    if (isStillTitle(heading.keys, properNouns)) {
      increment(settled, heading.dimension, "title");
    }
  }
  return settled;
}

export interface CountedDoc {
  readonly docType: DocType;
  readonly counts: ObservationCounts;
  /** The doc's recency weight, in [MIN_RECENCY_WEIGHT, 1]. */
  readonly weight: number;
}

class ScopeBuilder {
  docs = 0;
  readonly dimensions = new Map<string, Map<string, ValueCount>>();
  readonly dimensionDocs = new Map<string, number>();

  add(counts: ObservationCounts, weight: number): void {
    this.docs += 1;
    for (const [dimension, values] of counts) {
      let target = this.dimensions.get(dimension);
      if (target === undefined) {
        target = new Map();
        this.dimensions.set(dimension, target);
      }
      this.dimensionDocs.set(
        dimension,
        (this.dimensionDocs.get(dimension) ?? 0) + 1,
      );
      for (const [value, observations] of values) {
        const before = target.get(value);
        target.set(value, {
          observations: (before?.observations ?? 0) + observations,
          docs: (before?.docs ?? 0) + 1,
          weight: (before?.weight ?? 0) + observations * weight,
        });
      }
    }
  }
}

class TypeBuilder extends ScopeBuilder {
  frontmatter = 0;
  folder = 0;
  readonly rules = new Map<number, number>();
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedDimensions(
  source: ReadonlyMap<string, ReadonlyMap<string, ValueCount>>,
): DimensionCounts {
  const result = new Map<string, ReadonlyMap<string, ValueCount>>();
  for (const dimension of [...source.keys()].sort(compareText)) {
    const values = source.get(dimension) ?? new Map<string, ValueCount>();
    const sorted = new Map<string, ValueCount>();
    for (const value of [...values.keys()].sort(compareText)) {
      const count = values.get(value);
      if (count !== undefined) sorted.set(value, count);
    }
    result.set(dimension, sorted);
  }
  return result;
}

function sortedDimensionDocs(
  source: ReadonlyMap<string, number>,
): ReadonlyMap<string, number> {
  return new Map([...source].sort(([a], [b]) => compareText(a, b)));
}

/**
 * Adds up analysed docs (one per doc path). The repo scope counts every doc;
 * a doc type scope counts its docs; a doc of type none counts in the repo only.
 * Every map in the result is sorted, so output is deterministic.
 */
export function countDocs(docs: Iterable<CountedDoc>): IndexCounts {
  const repo = new ScopeBuilder();
  const types = new Map<string, TypeBuilder>();
  let untypedDocs = 0;
  for (const doc of docs) {
    repo.add(doc.counts, doc.weight);
    if (doc.docType.from === "none") {
      untypedDocs += 1;
      continue;
    }
    let builder = types.get(doc.docType.type);
    if (builder === undefined) {
      builder = new TypeBuilder();
      types.set(doc.docType.type, builder);
    }
    builder.add(doc.counts, doc.weight);
    if (doc.docType.from === "frontmatter") {
      builder.frontmatter += 1;
    } else if (doc.docType.from === "folder") {
      builder.folder += 1;
    } else {
      builder.rules.set(
        doc.docType.rule,
        (builder.rules.get(doc.docType.rule) ?? 0) + 1,
      );
    }
  }
  const docTypes = new Map<string, DocTypeCounts>();
  for (const name of [...types.keys()].sort(compareText)) {
    const builder = types.get(name);
    if (builder === undefined) continue;
    const rules = new Map<number, number>();
    for (const rule of [...builder.rules.keys()].sort((a, b) => a - b)) {
      rules.set(rule, builder.rules.get(rule) ?? 0);
    }
    docTypes.set(name, {
      docs: builder.docs,
      dimensions: sortedDimensions(builder.dimensions),
      dimensionDocs: sortedDimensionDocs(builder.dimensionDocs),
      assignedBy: {
        frontmatter: builder.frontmatter,
        folder: builder.folder,
        rules,
      },
    });
  }
  return {
    repo: {
      docs: repo.docs,
      dimensions: sortedDimensions(repo.dimensions),
      dimensionDocs: sortedDimensionDocs(repo.dimensionDocs),
    },
    docTypes,
    untypedDocs,
  };
}
