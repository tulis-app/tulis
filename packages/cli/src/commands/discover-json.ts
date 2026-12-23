/** What `tulis discover` prints with `--format json`. */
import {
  exampleKey,
  type CandidateGroup,
  type CollectedRepo,
  type RepoCount,
  type Review,
  type ReviewCandidate,
} from "@tulis/pena";

export interface DiscoverFieldsInput {
  /** The review file as typed. */
  readonly reviewFile: string;
  readonly kept: number;
  readonly notFound: number;
  readonly undecided: boolean;
  readonly repos: readonly {
    readonly collected: CollectedRepo;
    readonly skipped: number;
  }[];
  readonly candidates: readonly CandidateGroup[];
  /** The review as written to the file, for its decisions. */
  readonly review: Review;
  /** Example lines per repo name, keyed by exampleKey. */
  readonly exampleLines: ReadonlyMap<string, ReadonlyMap<string, string>>;
}

type ExampleLines = DiscoverFieldsInput["exampleLines"];

function repoFields(collected: CollectedRepo, skipped: number) {
  return {
    name: collected.repo,
    prodCommit: collected.prodCommit,
    docsListed: collected.docsListed,
    docsCounted: collected.docsCounted,
    skipped,
    skippedByReason: [...collected.skipped].map(([reason, docs]) => ({
      reason,
      docs,
    })),
    truncated: collected.truncated,
  };
}

function countFields(counts: readonly RepoCount[], exampleLines: ExampleLines) {
  return counts.map((count) => ({
    repo: count.repo,
    uses: count.uses,
    docs: count.docs,
    examples: count.examples.map((ref) => ({
      file: ref.path,
      line: ref.line,
      column: ref.column,
      text: exampleLines.get(count.repo)?.get(exampleKey(ref)) ?? null,
    })),
  }));
}

/** The decision and group the review file holds, under the file's names. */
function decisionFields(candidate: ReviewCandidate | undefined) {
  if (candidate?.decision === undefined) return null;
  const { decision, group } = candidate;
  return group.kind === "synonym"
    ? {
        decision,
        id: group.id,
        kind: group.kind,
        variants: [...group.variants],
      }
    : {
        decision,
        id: group.id,
        kind: group.kind,
        noun: group.noun,
        verb: group.verb,
      };
}

export function discoverFields(input: DiscoverFieldsInput) {
  const { exampleLines } = input;
  const reviewed = new Map(
    input.review.candidates.map((candidate) => [candidate.key, candidate]),
  );
  return {
    reviewFile: input.reviewFile,
    kept: input.kept,
    notFound: input.notFound,
    undecided: input.undecided,
    repos: input.repos.map(({ collected, skipped }) =>
      repoFields(collected, skipped),
    ),
    notFoundGroups: input.review.candidates
      .filter((candidate) => candidate.notFound)
      .map((candidate) => ({
        key: candidate.key,
        id: candidate.group.id,
        decision: decisionFields(candidate),
      })),
    groups: input.candidates.map((candidate) => ({
      key: candidate.key,
      id: reviewed.get(candidate.key)?.group.id ?? null,
      kind: candidate.kind,
      uses: candidate.uses,
      reposUsing: candidate.reposUsing,
      reposWithVariation: candidate.reposWithVariation,
      spellings: candidate.spellings.map((spelling) => ({
        spelling: spelling.spelling,
        repos: countFields(spelling.repos, exampleLines),
        forms: spelling.forms.map((form) => ({
          spelling: form.spelling,
          repos: countFields(form.repos, exampleLines),
        })),
      })),
      decision: decisionFields(reviewed.get(candidate.key)),
    })),
  };
}
