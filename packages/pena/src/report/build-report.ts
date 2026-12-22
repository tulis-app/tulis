import type { TulisConfig } from "../config/config-types.js";
import type { VariantGroup } from "../config/variants-types.js";
import type {
  DocTypeCounts,
  ScopeCounts,
  ValueCount,
} from "../indexer/aggregate.js";
import { properNounKey } from "../headings/proper-nouns.js";
import type { BuiltIndex } from "../indexer/build-index.js";
import { isHeadingPlaceholder, upperFirst } from "./display-names.js";
import {
  MAX_SECTIONS_SHOWN,
  MAX_VALUES_SHOWN,
  MIN_SECTION_SHARE,
  SECTIONS_DIMENSION,
} from "./report-model.js";
import { buildTeamTerms } from "./team-terms.js";
import type {
  CollectedEvidence,
  CommonSection,
  ConventionStatus,
  DocTypeRuleAssignment,
  EvidenceRequest,
  EvidenceScope,
  HouseStyleReport,
  ReportDimension,
  ReportDocType,
  ReportScope,
  ReportValue,
} from "./report-model.js";

export interface ConventionSettings {
  readonly threshold: number;
  readonly minDocs: number;
}

interface SortedValue {
  readonly value: string;
  readonly observations: number;
  readonly docs: number;
  readonly weight: number;
}

function compareValues(a: SortedValue, b: SortedValue): number {
  if (a.weight !== b.weight) return b.weight - a.weight;
  if (a.observations !== b.observations) return b.observations - a.observations;
  if (a.docs !== b.docs) return b.docs - a.docs;
  if (a.value < b.value) return -1;
  return a.value > b.value ? 1 : 0;
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/**
 * Decides whether one dimension has a convention, from its value counts.
 * `dimensionDocs` is the number of distinct docs with any observation in the
 * dimension; fewer than minDocs means too few docs.
 */
export function decideDimension(
  dimension: string,
  values: ReadonlyMap<string, ValueCount>,
  settings: ConventionSettings,
  dimensionDocs: number,
): ReportDimension {
  const sorted: SortedValue[] = [];
  let totalObservations = 0;
  let totalWeight = 0;
  for (const [value, count] of values) {
    sorted.push({
      value,
      observations: count.observations,
      docs: count.docs,
      weight: count.weight,
    });
    totalObservations += count.observations;
    totalWeight += count.weight;
  }
  sorted.sort(compareValues);

  const top = sorted[0];
  const second = sorted[1];
  const topShare =
    top === undefined || totalWeight === 0 ? 0 : top.weight / totalWeight;
  const tie =
    top !== undefined &&
    second !== undefined &&
    second.weight >= top.weight * (1 - 1e-9);
  const topClear =
    top !== undefined && !tie && topShare >= settings.threshold - 1e-9;

  let status: ConventionStatus;
  let winner: string | undefined;
  if (dimensionDocs < settings.minDocs) {
    status = "too-few-docs";
  } else if (top !== undefined && topClear && top.docs >= settings.minDocs) {
    status = "convention";
    winner = top.value;
  } else if (topClear) {
    status = "too-few-docs";
  } else {
    status = "no-clear-convention";
  }

  const shown: ReportValue[] = sorted
    .slice(0, MAX_VALUES_SHOWN)
    .map((entry) => ({
      value: entry.value,
      observations: entry.observations,
      docs: entry.docs,
      share: totalWeight === 0 ? 0 : entry.weight / totalWeight,
      evidence: [],
      spelling: undefined,
    }));
  let otherObservations = 0;
  for (const entry of sorted.slice(MAX_VALUES_SHOWN)) {
    otherObservations += entry.observations;
  }

  return {
    dimension,
    status,
    winner,
    totalObservations,
    docs: dimensionDocs,
    values: shown,
    otherValues: Math.max(0, sorted.length - MAX_VALUES_SHOWN),
    otherObservations,
  };
}

function decideScope(
  counts: ScopeCounts,
  settings: ConventionSettings,
): ReportDimension[] {
  const result: ReportDimension[] = [];
  for (const [dimension, values] of counts.dimensions) {
    if (dimension === SECTIONS_DIMENSION) continue;
    result.push(
      decideDimension(
        dimension,
        values,
        settings,
        counts.dimensionDocs.get(dimension) ?? 0,
      ),
    );
  }
  return result.sort((a, b) => compareText(a.dimension, b.dimension));
}

const RIGHT_QUOTE_S = String.fromCodePoint(0x2019) + "s";

function isAsciiPunctuation(char: string): boolean {
  return (
    (char >= "!" && char <= "/") ||
    (char >= ":" && char <= "@") ||
    (char >= "[" && char <= "`") ||
    (char >= "{" && char <= "~")
  );
}

/** One space-separated part: the learned form replaces the word, edge punctuation and a possessive stay. */
function displayPart(part: string, forms: ReadonlyMap<string, string>): string {
  let start = 0;
  let end = part.length;
  while (start < end && isAsciiPunctuation(part.charAt(start))) start += 1;
  while (end > start && isAsciiPunctuation(part.charAt(end - 1))) end -= 1;
  const rest = part.slice(start, end);
  const form = forms.get(properNounKey(rest));
  if (form === undefined) return part;
  const lower = rest.toLowerCase();
  // properNounKey drops a trailing 's, and so does the form; keep it.
  const possessive =
    lower.endsWith("'s") || lower.endsWith(RIGHT_QUOTE_S) ? rest.slice(-2) : "";
  return part.slice(0, start) + form + possessive + part.slice(end);
}

/**
 * The section name as shown: learned proper noun forms restored, then the
 * first letter upper case. An unknown Hugo heading key is left as is.
 */
function sectionDisplayName(
  name: string,
  forms: ReadonlyMap<string, string>,
): string {
  if (isHeadingPlaceholder(name)) return name;
  return upperFirst(
    name
      .split(" ")
      .map((part) => displayPart(part, forms))
      .join(" "),
  );
}

function commonSections(
  counts: ScopeCounts,
  settings: ConventionSettings,
  forms: ReadonlyMap<string, string>,
): CommonSection[] {
  const values = counts.dimensions.get(SECTIONS_DIMENSION);
  if (values === undefined || counts.docs === 0) return [];
  const sections: CommonSection[] = [];
  for (const [name, count] of values) {
    const share = count.docs / counts.docs;
    if (count.docs >= settings.minDocs && share >= MIN_SECTION_SHARE) {
      sections.push({
        name,
        displayName: sectionDisplayName(name, forms),
        docs: count.docs,
        share,
      });
    }
  }
  sections.sort((a, b) =>
    a.docs !== b.docs ? b.docs - a.docs : compareText(a.name, b.name),
  );
  return sections.slice(0, MAX_SECTIONS_SHOWN);
}

function isDifference(
  typeDimension: ReportDimension,
  repoDimension: ReportDimension | undefined,
): boolean {
  if (typeDimension.status === "too-few-docs") return false;
  if (repoDimension === undefined) return typeDimension.status === "convention";
  return (
    typeDimension.status !== repoDimension.status ||
    typeDimension.winner !== repoDimension.winner
  );
}

function buildDocType(
  type: string,
  counts: DocTypeCounts,
  config: TulisConfig,
  settings: ConventionSettings,
  repoDimensions: ReadonlyMap<string, ReportDimension>,
  chosen: ReadonlyMap<string, string>,
  forms: ReadonlyMap<string, string>,
): ReportDocType {
  const rules: DocTypeRuleAssignment[] = [];
  for (const [index, docs] of counts.assignedBy.rules) {
    rules.push({
      rule: index + 1,
      include: config.docTypes.rules[index]?.include ?? [],
      docs,
    });
  }
  rules.sort((a, b) => a.rule - b.rule);

  const ownCounts = counts.docs >= config.tuning.docTypeMinDocs;
  const differences = ownCounts
    ? decideScope(counts, settings).filter(
        (dimension) =>
          // A chosen term holds in every doc type.
          !chosen.has(dimension.dimension) &&
          isDifference(dimension, repoDimensions.get(dimension.dimension)),
      )
    : [];

  return {
    type,
    docs: counts.docs,
    assignedBy: {
      frontmatter: counts.assignedBy.frontmatter,
      folder: counts.assignedBy.folder,
      rules,
    },
    ownCounts,
    differences,
    commonSections: ownCounts ? commonSections(counts, settings, forms) : [],
  };
}

/** Turns the index counts into the house style report, without evidence. */
export function buildHouseStyleReport(
  index: BuiltIndex,
  config: TulisConfig,
  committedAt: string,
  groups: readonly VariantGroup[],
): HouseStyleReport {
  const settings: ConventionSettings = {
    threshold: config.threshold,
    minDocs: config.minDocs,
  };
  const { counts, stats } = index;

  const teamTerms = buildTeamTerms(counts, groups, settings);
  const chosen = new Map<string, string>();
  for (const { term, places } of teamTerms) {
    for (const place of places) chosen.set(place.dimension, term);
  }

  const repoDimensions = decideScope(counts.repo, settings).map(
    (dimension): ReportDimension => {
      const teamChoice = chosen.get(dimension.dimension);
      return teamChoice === undefined
        ? dimension
        : { ...dimension, teamChoice };
    },
  );
  const repo: ReportScope = {
    docs: counts.repo.docs,
    dimensions: repoDimensions,
    commonSections: commonSections(
      counts.repo,
      settings,
      index.properNounForms,
    ),
  };
  const repoByName = new Map<string, ReportDimension>();
  for (const dimension of repoDimensions) {
    repoByName.set(dimension.dimension, dimension);
  }

  const typeEntries = [...counts.docTypes].sort(([nameA, a], [nameB, b]) =>
    a.docs !== b.docs ? b.docs - a.docs : compareText(nameA, nameB),
  );
  const docTypes = typeEntries.map(([type, typeCounts]) =>
    buildDocType(
      type,
      typeCounts,
      config,
      settings,
      repoByName,
      chosen,
      index.properNounForms,
    ),
  );

  const analysedDocs = counts.repo.docs;
  return {
    prod: {
      branch: index.prod.branch,
      ref: index.prod.ref,
      commit: index.prod.commit,
      committedAt,
    },
    settings: {
      threshold: config.threshold,
      minDocs: config.minDocs,
      docTypeMinDocs: config.tuning.docTypeMinDocs,
      frontmatterKey: config.docTypes.frontmatterKey,
    },
    recency: index.recency,
    totals: {
      listedDocs: stats.docs,
      analysedDocs,
      skipped: stats.skipped,
      nonEnglish: stats.nonEnglish,
      tooLarge: stats.tooLarge,
      missing: stats.missing,
      untypedDocs: counts.untypedDocs,
    },
    tooFewDocs:
      analysedDocs < config.minDocs
        ? { found: analysedDocs, needed: config.minDocs }
        : undefined,
    conventionCount: repoDimensions.filter(
      (dimension) =>
        dimension.status === "convention" && dimension.teamChoice === undefined,
    ).length,
    teamTerms,
    repo,
    docTypes,
    evidenceUnavailableDocs: 0,
  };
}

/** The values of a dimension that get evidence. */
function requestedValues(dimension: ReportDimension): string[] {
  if (dimension.status === "convention") {
    return dimension.winner === undefined ? [] : [dimension.winner];
  }
  if (dimension.status === "no-clear-convention") {
    return dimension.values.slice(0, 2).map((entry) => entry.value);
  }
  return [];
}

function scopedDimensions(
  report: HouseStyleReport,
): { scope: EvidenceScope; dimensions: readonly ReportDimension[] }[] {
  return [
    { scope: { kind: "repo" }, dimensions: report.repo.dimensions },
    ...report.docTypes.map((docType) => ({
      scope: { kind: "doc-type", type: docType.type } as const,
      dimensions: docType.differences,
    })),
  ];
}

/** Lists the values that need evidence: repo first, then each doc type. */
export function listEvidenceRequests(
  report: HouseStyleReport,
): EvidenceRequest[] {
  const requests: EvidenceRequest[] = [];
  for (const { scope, dimensions } of scopedDimensions(report)) {
    for (const dimension of dimensions) {
      for (const value of requestedValues(dimension)) {
        requests.push({ scope, dimension: dimension.dimension, value });
      }
    }
  }
  return requests;
}

function withEvidence(
  dimension: ReportDimension,
  scope: EvidenceScope,
  collected: CollectedEvidence,
): ReportDimension {
  const requested = new Set(requestedValues(dimension));
  return {
    ...dimension,
    values: dimension.values.map((entry) => {
      if (!requested.has(entry.value)) return { ...entry, evidence: [] };
      const request: EvidenceRequest = {
        scope,
        dimension: dimension.dimension,
        value: entry.value,
      };
      return {
        ...entry,
        evidence: collected.get(request),
        spelling: collected.getSpelling(request),
      };
    }),
  };
}

/** Returns a copy of the report with evidence on the requested values. */
export function attachEvidence(
  report: HouseStyleReport,
  collected: CollectedEvidence,
): HouseStyleReport {
  const repoScope: EvidenceScope = { kind: "repo" };
  return {
    ...report,
    repo: {
      ...report.repo,
      dimensions: report.repo.dimensions.map((dimension) =>
        withEvidence(dimension, repoScope, collected),
      ),
    },
    docTypes: report.docTypes.map((docType) => {
      const scope: EvidenceScope = { kind: "doc-type", type: docType.type };
      return {
        ...docType,
        differences: docType.differences.map((dimension) =>
          withEvidence(dimension, scope, collected),
        ),
      };
    }),
    evidenceUnavailableDocs: collected.unavailableDocs,
  };
}
