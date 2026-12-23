/** What `tulis variants`, `accept` and `reject` print with `--format json`. */
import {
  VARIANTS_FILE,
  type ConfirmedGroup,
  type PendingGroup,
  type PendingGroups,
  type VariantGroup,
} from "@tulis/pena";
import { swapEvidenceFields } from "./swap-json.js";

/** One suggested pair with its evidence. */
function pairFields(group: PendingGroup) {
  const { templates, history } = group;
  return {
    id: group.id,
    words: [group.words[0], group.words[1]],
    templates:
      templates === undefined
        ? null
        : {
            templatePairs: templates.templatePairs,
            docs: templates.docs,
            examples: templates.examples.map((example) => ({
              first: example.first,
              second: example.second,
            })),
          },
    history: history === undefined ? null : swapEvidenceFields(history),
  };
}

/** `saved` is undefined when `tulis index` has not saved a list. */
export function variantsListFields(saved: PendingGroups | undefined) {
  if (saved === undefined) {
    return { status: "not-looked", overLimit: null, pairs: [] };
  }
  return {
    status: saved.groups.length === 0 ? "none" : "found",
    overLimit: saved.overLimit,
    pairs: saved.groups.map(pairFields),
  };
}

/** The group as it is written to the file. */
function writtenGroupFields(group: ConfirmedGroup) {
  return group.kind === "synonym"
    ? {
        id: group.id,
        kind: group.kind,
        variants: [...group.variants],
        source: "discovered",
      }
    : {
        id: group.id,
        kind: group.kind,
        noun: group.noun,
        verb: group.verb,
        source: "discovered",
      };
}

export function variantsAcceptedFields(
  pair: PendingGroup,
  group: ConfirmedGroup,
  switchedOff: readonly VariantGroup[],
) {
  return {
    status: "accepted",
    pair: pairFields(pair),
    group: writtenGroupFields(group),
    switchedOff: switchedOff.map((seed) => seed.id),
    file: VARIANTS_FILE,
  };
}

export function variantsRejectedFields(
  pair: PendingGroup,
  alreadyRejected: boolean,
) {
  return {
    status: alreadyRejected ? "already-rejected" : "rejected",
    pair: pairFields(pair),
    file: VARIANTS_FILE,
  };
}
