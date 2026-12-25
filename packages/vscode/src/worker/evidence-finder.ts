// Finds the examples of a flag's house style, and reads the doc one is from.
// Runs in the worker.
import {
  buildIndex,
  collectFlagEvidence,
  locatePageFile,
  readExampleDoc,
  toSafeText,
  type EvidenceExample as FoundExample,
} from "@tulis/pena";
import type { FolderTurns } from "./folder-turns.js";
import {
  MAX_EXAMPLES,
  isPath,
  parseExample,
  type EvidenceExample,
  type EvidenceOutcome,
  type EvidenceRequest,
  type ExampleOutcome,
  type ExampleRequest,
  type WorkerSetup,
} from "./messages.js";
import { failed, failureFor, openFolder } from "./open-folder.js";

type Wanted = Pick<EvidenceRequest, "folder" | "file" | "subject">;
type Doc = Pick<ExampleRequest, "folder" | "file" | "blob">;

export interface EvidenceFinder {
  /** Never rejects. */
  find(request: Wanted): Promise<EvidenceOutcome>;
  /** Never rejects. */
  read(request: Doc): Promise<ExampleOutcome>;
}

/** The command line tool shows the same line, cut the same way. */
const MAX_LINE_CHARACTERS = 100;
const SHOWN = { maxLength: 300 };

/** Cut to 100 characters (97 and "..."), counted in code points. */
function cutLine(text: string): string {
  const characters = Array.from(text);
  return characters.length <= MAX_LINE_CHARACTERS
    ? text
    : `${characters.slice(0, MAX_LINE_CHARACTERS - 3).join("")}...`;
}

/** Undefined when it can't be sent, so that one odd doc never spoils the rest. */
function toExample({
  file,
  blobId,
  line,
  text,
}: FoundExample): EvidenceExample | undefined {
  const slash = file.lastIndexOf("/");
  return parseExample({
    file,
    blob: blobId,
    // Pena counts lines from 1.
    line: line - 1,
    name: toSafeText(file.slice(slash + 1), SHOWN),
    folder: toSafeText(file.slice(0, Math.max(slash, 0)), SHOWN),
    text: toSafeText(cutLine(text), SHOWN),
  });
}

async function findOnce(
  setup: WorkerSetup,
  { folder, file, subject }: Wanted,
): Promise<EvidenceOutcome> {
  try {
    const opened = await openFolder(setup, folder);
    if (opened === undefined) {
      return failed("not-a-repo");
    }
    const { repo } = opened;
    const place = await locatePageFile({
      repoRoot: repo.root,
      absolutePath: file,
    });
    if (place.kind !== "found") {
      return { kind: "found", examples: [] };
    }
    const { runner, config, groups } = repo;
    const index = await buildIndex({ runner, config, groups });
    const found = await collectFlagEvidence({
      repo,
      index,
      pagePath: place.path,
      subject,
    });
    const examples = found
      .map(toExample)
      .filter((example) => example !== undefined)
      .slice(0, MAX_EXAMPLES);
    return { kind: "found", examples };
  } catch (error) {
    return failureFor(error);
  }
}

async function readOnce(
  setup: WorkerSetup,
  { folder, file, blob }: Doc,
): Promise<ExampleOutcome> {
  try {
    const opened = await openFolder(setup, folder);
    if (opened === undefined) {
      return failed("not-a-repo");
    }
    const doc = await readExampleDoc({
      repo: opened.repo,
      file,
      blobId: blob,
    });
    if (doc === undefined) {
      return { kind: "unavailable" };
    }
    const { text, ownCopy } = doc;
    // A path too long to send counts as no copy.
    return {
      kind: "read",
      text,
      ownCopy: isPath(ownCopy) ? ownCopy : undefined,
    };
  } catch (error) {
    return failureFor(error);
  }
}

export function createEvidenceFinder(
  setup: WorkerSetup,
  turns: FolderTurns,
): EvidenceFinder {
  return {
    find(request) {
      return turns.run(request.folder, () => findOnce(setup, request));
    },
    // Reading one doc needs no index, so it does not wait for a turn.
    read(request) {
      return readOnce(setup, request);
    },
  };
}
