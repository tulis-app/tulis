/**
 * The house style report as JSON for tools. Raw internal names and values,
 * built field by field so a field added to the model later can't leak in.
 */
import { plainDimensionName, plainValueLabel } from "./display-names.js";
import {
  REPORT_SCHEMA_VERSION,
  isReportOnly,
  type CommonSection,
  type HouseStyleReport,
  type ReportDimension,
  type ReportDocType,
  type ReportValue,
  type TeamTerm,
} from "./report-model.js";

export interface JsonReportMeta {
  readonly tulisVersion: string;
  /** Whole milliseconds the command took. */
  readonly elapsedMs: number;
  /** Already-worded lines about the run, safe for a terminal. */
  readonly warnings: readonly string[];
}

function round4(share: number): number {
  return Math.round(share * 10000) / 10000;
}

function jsonValue(dimension: string, value: ReportValue): object {
  return {
    value: value.value,
    observations: value.observations,
    docs: value.docs,
    share: round4(value.share),
    evidence: value.evidence.map((pointer) => ({
      file: pointer.file,
      line: pointer.line,
    })),
    text: plainValueLabel(dimension, value.value).text,
  };
}

function jsonDimension(dimension: ReportDimension): object {
  return {
    dimension: dimension.dimension,
    status: dimension.status,
    reportOnly: isReportOnly(dimension.dimension),
    winner: dimension.winner ?? null,
    teamChoice: dimension.teamChoice ?? null,
    totalObservations: dimension.totalObservations,
    docs: dimension.docs,
    values: dimension.values.map((value) =>
      jsonValue(dimension.dimension, value),
    ),
    otherValues: dimension.otherValues,
    otherObservations: dimension.otherObservations,
    name: plainDimensionName(dimension.dimension),
  };
}

function jsonTeamTerm(term: TeamTerm): object {
  return {
    groupId: term.groupId,
    term: term.term,
    settled: term.settled,
    places: term.places.map((place) => ({
      dimension: place.dimension,
      termDocs: place.termDocs,
      docs: place.docs,
    })),
  };
}

function jsonSection(section: CommonSection): object {
  return {
    name: section.name,
    displayName: section.displayName,
    docs: section.docs,
    share: round4(section.share),
  };
}

function jsonDocType(docType: ReportDocType): object {
  return {
    type: docType.type,
    docs: docType.docs,
    assignedBy: {
      frontmatter: docType.assignedBy.frontmatter,
      folder: docType.assignedBy.folder,
      rules: docType.assignedBy.rules.map((rule) => ({
        rule: rule.rule,
        include: [...rule.include],
        docs: rule.docs,
      })),
    },
    ownCounts: docType.ownCounts,
    differences: docType.differences.map(jsonDimension),
    commonSections: docType.commonSections.map(jsonSection),
  };
}

export function renderReportJson(
  report: HouseStyleReport,
  meta: JsonReportMeta,
): string {
  const value = {
    schemaVersion: REPORT_SCHEMA_VERSION,
    tulisVersion: meta.tulisVersion,
    kind: "house-style-report",
    prodBranch: report.prod.branch,
    prodRef: report.prod.ref,
    prodCommit: report.prod.commit,
    prodCommitDate: report.prod.committedAt,
    settings: {
      threshold: report.settings.threshold,
      minDocs: report.settings.minDocs,
      docTypeMinDocs: report.settings.docTypeMinDocs,
      frontmatterKey: report.settings.frontmatterKey ?? null,
    },
    recency:
      report.recency.kind === "weighted"
        ? {
            kind: "weighted",
            halfLifeDays: report.recency.halfLifeDays,
            complete: report.recency.complete,
          }
        : { kind: "equal", reason: report.recency.reason },
    totals: {
      listedDocs: report.totals.listedDocs,
      analysedDocs: report.totals.analysedDocs,
      skipped: report.totals.skipped,
      nonEnglish: report.totals.nonEnglish,
      tooLarge: report.totals.tooLarge,
      missing: report.totals.missing,
      untypedDocs: report.totals.untypedDocs,
    },
    tooFewDocs:
      report.tooFewDocs === undefined
        ? null
        : {
            found: report.tooFewDocs.found,
            needed: report.tooFewDocs.needed,
          },
    conventionCount: report.conventionCount,
    evidenceUnavailableDocs: report.evidenceUnavailableDocs,
    teamTerms: report.teamTerms.map(jsonTeamTerm),
    repo: {
      docs: report.repo.docs,
      dimensions: report.repo.dimensions.map(jsonDimension),
      commonSections: report.repo.commonSections.map(jsonSection),
    },
    docTypes: report.docTypes.map(jsonDocType),
    command: "report",
    elapsedMs: meta.elapsedMs,
    warnings: [...meta.warnings],
  };
  return JSON.stringify(value, null, 2) + "\n";
}
