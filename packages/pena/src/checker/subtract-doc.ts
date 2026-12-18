import type {
  DocTypeAssignment,
  DocTypeCounts,
  IndexCounts,
  ObservationCounts,
  ScopeCounts,
  ValueCount,
} from "../indexer/aggregate.js";
import type { ProdCopy } from "./scope-model.js";

/** Never holds doc text: a failure here is a bug, not a property of a doc. */
function notInCounts(): Error {
  return new Error("The prod copy is not part of the index counts.");
}

/** One count, lowered by `by`; throws when it would go below zero. */
function lower(count: number, by: number): number {
  if (!Number.isInteger(by) || by < 1 || count < by) throw notInCounts();
  return count - by;
}

/** One dimension's values without the copy's observations. Undefined when no value is left. */
function subtractValues(
  values: ReadonlyMap<string, ValueCount>,
  copyValues: ReadonlyMap<string, number>,
  copyWeight: number,
): ReadonlyMap<string, ValueCount> | undefined {
  const result = new Map(values);
  for (const [value, observations] of copyValues) {
    const before = values.get(value);
    if (before === undefined) throw notInCounts();
    const left = {
      observations: lower(before.observations, observations),
      docs: lower(before.docs, 1),
      // Floating point sums can leave a tiny remainder below zero.
      weight: Math.max(0, before.weight - observations * copyWeight),
    };
    if (left.observations === 0 && left.docs === 0) result.delete(value);
    else if (left.observations === 0 || left.docs === 0) throw notInCounts();
    else result.set(value, left);
  }
  return result.size === 0 ? undefined : result;
}

/** A scope without the copy: docs, dimensionDocs, values and observations all lowered. */
function subtractScope(
  scope: ScopeCounts,
  counts: ObservationCounts,
  copyWeight: number,
): ScopeCounts {
  const dimensions = new Map(scope.dimensions);
  const dimensionDocs = new Map(scope.dimensionDocs);
  for (const [dimension, copyValues] of counts) {
    const values = scope.dimensions.get(dimension);
    const docsWith = scope.dimensionDocs.get(dimension);
    if (values === undefined || docsWith === undefined) throw notInCounts();
    const left = subtractValues(values, copyValues, copyWeight);
    const docsLeft = lower(docsWith, 1);
    if (left === undefined) {
      if (docsLeft !== 0) throw notInCounts();
      dimensions.delete(dimension);
      dimensionDocs.delete(dimension);
    } else {
      if (docsLeft === 0) throw notInCounts();
      dimensions.set(dimension, left);
      dimensionDocs.set(dimension, docsLeft);
    }
  }
  return {
    docs: lower(scope.docs, 1),
    dimensions,
    dimensionDocs,
  };
}

function subtractAssignment(
  assigned: DocTypeAssignment,
  docType: ProdCopy["docType"],
): DocTypeAssignment {
  if (docType.from === "frontmatter") {
    return { ...assigned, frontmatter: lower(assigned.frontmatter, 1) };
  }
  if (docType.from === "folder") {
    return { ...assigned, folder: lower(assigned.folder, 1) };
  }
  if (docType.from === "rule") {
    const before = assigned.rules.get(docType.rule);
    if (before === undefined) throw notInCounts();
    const rules = new Map(assigned.rules);
    const left = lower(before, 1);
    if (left === 0) rules.delete(docType.rule);
    else rules.set(docType.rule, left);
    return { ...assigned, rules };
  }
  return assigned;
}

/**
 * The counts without one doc's contribution: the exact reverse of
 * `countDocs` for that doc. Builds new maps for the scopes that change and
 * shares the rest; never changes `counts`.
 *
 * @throws Error when the doc is not part of these counts (a bug).
 */
export function subtractDoc(counts: IndexCounts, copy: ProdCopy): IndexCounts {
  const repo = subtractScope(counts.repo, copy.counts, copy.weight);
  const { docType } = copy;
  if (docType.from === "none") {
    return {
      repo,
      docTypes: counts.docTypes,
      untypedDocs: lower(counts.untypedDocs, 1),
    };
  }
  const typeCounts = counts.docTypes.get(docType.type);
  if (typeCounts === undefined) throw notInCounts();
  const docTypes = new Map(counts.docTypes);
  const scope = subtractScope(typeCounts, copy.counts, copy.weight);
  const assignedBy = subtractAssignment(typeCounts.assignedBy, docType);
  if (scope.docs === 0) {
    docTypes.delete(docType.type);
  } else {
    const left: DocTypeCounts = { ...scope, assignedBy };
    docTypes.set(docType.type, left);
  }
  return { repo, docTypes, untypedDocs: counts.untypedDocs };
}
