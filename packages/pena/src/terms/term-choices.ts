/**
 * The word groups a team can choose a term for, with how many docs on prod use
 * each word.
 */
import { createCacheKey } from "../cache/cache-key.js";
import { findCacheLocation } from "../cache/cache-location.js";
import { openCache } from "../cache/open-cache.js";
import { storedLineKey } from "../checker/evidence-model.js";
import type { TulisConfig } from "../config/config-types.js";
import type { SynonymGroup, VariantGroup } from "../config/variants-types.js";
import type { GitRunner } from "../git/git-runner.js";
import { runLimited, type BuiltIndex } from "../indexer/build-index.js";
import { readStoredLines } from "../indexer/read-stored-lines.js";
import { decideDimension } from "../report/build-report.js";
import { isPositionGroup } from "./term-position.js";

export interface TermChoice {
  readonly id: string;
  /** In the group's order, each with the docs that use it. */
  readonly words: readonly { readonly word: string; readonly docs: number }[];
  /** The word the team chose. */
  readonly chosen: string | undefined;
}

export interface ListTermChoicesOptions {
  readonly runner: GitRunner;
  /** The same groups buildIndex was given. */
  readonly groups: readonly VariantGroup[];
  readonly index: BuiltIndex;
  readonly config: TulisConfig;
  /** Only this group, also when no doc uses it. */
  readonly only?: string;
}

/** Most entries read at once. */
const MAX_READS_IN_FLIGHT = 16;

/** The checks a group's words are counted under. */
function dimensionsOf(group: SynonymGroup): string[] {
  const base = `term.${group.id}`;
  return isPositionGroup(group)
    ? [`${base}.before-noun`, `${base}.elsewhere`]
    : [base];
}

/**
 * For groups whose habit is split by the word's place: the docs that use each
 * word in either place, each doc once.
 */
async function countEitherPlace(
  options: ListTermChoicesOptions,
  groups: readonly SynonymGroup[],
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (groups.length === 0) return counts;
  const { runner, index } = options;
  const words = groups.flatMap((group) =>
    group.variants.map((word) => ({
      key: storedLineKey(group.id, word),
      places: dimensionsOf(group).map((place) => storedLineKey(place, word)),
    })),
  );
  const wanted = new Set(words.flatMap(({ places }) => places));
  const cache = await openCache(
    await findCacheLocation(runner),
    createCacheKey(options.groups),
  );
  // Docs with the same text share one entry, and each of them counts.
  const docsOf = new Map<string, number>();
  for (const { outcome, blobId } of index.docs) {
    if (outcome === "analysed") {
      docsOf.set(blobId, (docsOf.get(blobId) ?? 0) + 1);
    }
  }
  await runLimited([...docsOf], MAX_READS_IN_FLIGHT, async ([blob, docs]) => {
    const stored = await readStoredLines(
      cache,
      blob,
      wanted,
      index.properNouns,
    );
    for (const { key, places } of words) {
      if (places.some((place) => stored?.lines.has(place) === true)) {
        counts.set(key, (counts.get(key) ?? 0) + docs);
      }
    }
  });
  return counts;
}

/** True when the docs already agree on a word, wherever the group is used. */
function hasWinner(
  { index, config }: ListTermChoicesOptions,
  group: SynonymGroup,
): boolean {
  const { dimensions, dimensionDocs } = index.counts.repo;
  const used = dimensionsOf(group).filter((place) => dimensions.has(place));
  return (
    used.length > 0 &&
    used.every((place) => {
      const values = dimensions.get(place);
      return (
        values !== undefined &&
        decideDimension(place, values, config, dimensionDocs.get(place) ?? 0)
          .status === "convention"
      );
    })
  );
}

/**
 * The groups at least one doc uses, those with no clear winner first, then the
 * most used, then by id. With `only`, that group alone.
 */
export async function listTermChoices(
  options: ListTermChoicesOptions,
): Promise<TermChoice[]> {
  const { index, only } = options;
  const groups = options.groups.filter(
    (group): group is SynonymGroup =>
      group.kind === "synonym" && (only === undefined || group.id === only),
  );
  const either = await countEitherPlace(
    options,
    groups.filter(isPositionGroup),
  );
  const found = groups.map((group) => {
    const values = index.counts.repo.dimensions.get(`term.${group.id}`);
    const words = group.variants.map((word) => ({
      word,
      docs: isPositionGroup(group)
        ? (either.get(storedLineKey(group.id, word)) ?? 0)
        : (values?.get(word)?.docs ?? 0),
    }));
    return {
      choice: { id: group.id, words, chosen: group.preferred },
      docs: words.reduce((sum, { docs }) => sum + docs, 0),
      clear: hasWinner(options, group),
    };
  });
  return found
    .filter(({ docs }) => only !== undefined || docs > 0)
    .sort(
      (a, b) =>
        Number(a.clear) - Number(b.clear) ||
        b.docs - a.docs ||
        (a.choice.id < b.choice.id ? -1 : 1),
    )
    .map(({ choice }) => choice);
}
