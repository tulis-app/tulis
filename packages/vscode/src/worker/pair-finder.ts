// Finds the word pairs that wait for an answer, and those a page uses. Runs in
// the worker.
import { findPairsOnPage, toSafeText, type PendingGroup } from "@tulis/pena";
import type { FolderTurns } from "./folder-turns.js";
import type { WorkerSetup } from "./messages.js";
import { failed, failureFor, openFolder } from "./open-folder.js";
import {
  MAX_PAIRS,
  parsePair,
  type PairsOutcome,
  type PairsRequest,
  type WordPair,
} from "./team-messages.js";
import { readWaitingPairs, shownWords } from "./waiting-pairs.js";

type Wanted = Pick<PairsRequest, "folder" | "page">;

export interface PairFinder {
  /** Never rejects. */
  find(request: Wanted): Promise<PairsOutcome>;
}

const SHOWN = { maxLength: 300 };

/** Undefined when it can't be sent, so that one odd pair never spoils the rest. */
function toWordPair(group: PendingGroup): WordPair | undefined {
  const { id, templates, history } = group;
  const example = templates?.examples[0];
  return parsePair({
    id,
    words: shownWords(group),
    sentences:
      templates === undefined
        ? undefined
        : {
            count: templates.templatePairs,
            docs: templates.docs,
            example:
              example === undefined
                ? undefined
                : [
                    toSafeText(example.first, SHOWN),
                    toSafeText(example.second, SHOWN),
                  ],
          },
    edits: history?.commits,
  });
}

async function findOnce(
  setup: WorkerSetup,
  { folder, page }: Wanted,
): Promise<PairsOutcome> {
  try {
    const opened = await openFolder(setup, folder);
    if (opened === undefined) {
      return failed("not-a-repo");
    }
    const sent = (await readWaitingPairs(opened))
      .flatMap((group) => {
        const pair = toWordPair(group);
        return pair === undefined ? [] : [{ group, pair }];
      })
      .slice(0, MAX_PAIRS);
    // A page too large to check is not searched either.
    const onPage =
      page === undefined ||
      Buffer.byteLength(page.text, "utf8") > opened.repo.config.maxFileSize
        ? []
        : findPairsOnPage({
            text: page.text,
            path: page.file,
            pairs: sent.map(({ group }) => group),
          });
    return { kind: "found", pairs: sent.map(({ pair }) => pair), onPage };
  } catch (error) {
    return failureFor(error);
  }
}

export function createPairFinder(
  setup: WorkerSetup,
  turns: FolderTurns,
): PairFinder {
  return {
    find(request) {
      return turns.run(request.folder, () => findOnce(setup, request));
    },
  };
}
