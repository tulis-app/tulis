/**
 * The evidence for one flag, found when a writer asks for it: how many docs
 * write it each way, and a few lines from docs that follow the house style.
 */
import { join } from "node:path";
import { openBlobReader } from "../git/blob-reader.js";
import { GitCommandError } from "../git/git-runner.js";
import { isObjectId } from "../git/ref-name.js";
import type { IndexedDoc, BuiltIndex } from "../indexer/build-index.js";
import { checkRelativePath } from "../paths/safe-path.js";
import type { CheckFlag, TemplateRewrite } from "./check-model.js";
import { collectCheckEvidence } from "./collect-check-evidence.js";
import type { EvidenceLine } from "./evidence-model.js";
import { safeValueText } from "./flag-text.js";
import type { PageCheckRepo } from "./page-session.js";
import { locatePageFile } from "./read-page-file.js";

/** What to look for, small enough to keep with a flag and send around. */
export type EvidenceSubject =
  | {
      readonly kind: "value";
      readonly dimension: string;
      /** The house style. */
      readonly value: string;
      /** Undefined when the docs of every type count. */
      readonly docType: string | undefined;
    }
  /** A common sentence pattern, by its templateHash. */
  | { readonly kind: "template"; readonly hash: string };

/** How many docs write it one way. */
export interface EvidenceCount {
  /** Safe to show, worded as in `describeFlag`. */
  readonly text: string;
  readonly docs: number;
}

export interface EvidenceExample extends EvidenceLine {
  /** The doc's blob on prod, which `line` counts in. */
  readonly blobId: IndexedDoc["blobId"];
}

export interface FlagEvidenceOptions {
  readonly repo: PageCheckRepo;
  readonly index: BuiltIndex;
  /** The checked page's repo-relative path. */
  readonly pagePath: string;
  readonly subject: EvidenceSubject;
}

export interface ExampleDocOptions {
  readonly repo: PageCheckRepo;
  /** Repo-relative with forward slashes. */
  readonly file: string;
  readonly blobId: string;
}

export interface ExampleDoc {
  /** The doc as it is on prod, without a byte order mark. */
  readonly text: string;
  /** The absolute path of the working tree's copy; undefined when there is no safe one. */
  readonly ownCopy: string | undefined;
}

export function evidenceSubjectFor(
  subject: CheckFlag | TemplateRewrite,
): EvidenceSubject {
  if (!("observation" in subject)) {
    return { kind: "template", hash: subject.match.hash };
  }
  const { scope } = subject.verdict;
  return {
    kind: "value",
    dimension: subject.observation.dimension,
    value: subject.winner,
    docType: scope.kind === "doc-type" ? scope.docType : undefined,
  };
}

export function countValues(
  flag: CheckFlag,
  most: number,
): readonly EvidenceCount[] {
  const { decision } = flag.verdict;
  const { dimension, value: written } = flag.observation;
  const docsByValue = new Map(
    decision.values.map((entry) => [entry.value, entry.docs]),
  );
  const order = new Set([flag.winner, written, ...docsByValue.keys()]);
  const counts: EvidenceCount[] = [];
  for (const value of order) {
    if (counts.length >= most) break;
    // A value missing from a shortened list may still be used by some docs.
    const docs =
      docsByValue.get(value) ?? (decision.otherValues === 0 ? 0 : undefined);
    if (docs === undefined) continue;
    counts.push({ text: safeValueText(dimension, value), docs });
  }
  return counts;
}

export async function collectFlagEvidence(
  options: FlagEvidenceOptions,
): Promise<readonly EvidenceExample[]> {
  const { repo, index, pagePath, subject } = options;
  const common = {
    runner: repo.runner,
    groups: repo.groups,
    index,
    pagePath,
  };
  let lines: readonly EvidenceLine[];
  if (subject.kind === "template") {
    const evidence = await collectCheckEvidence({
      ...common,
      requests: [],
      templates: {
        hashes: [subject.hash],
        maxFileSize: repo.config.maxFileSize,
      },
    });
    lines = evidence.getTemplate(subject.hash);
  } else {
    const request = {
      dimension: subject.dimension,
      value: subject.value,
      // The reason for a repo scope does not change which docs are looked at.
      scope:
        subject.docType === undefined
          ? ({ kind: "repo", reason: "no-doc-type" } as const)
          : ({ kind: "doc-type", docType: subject.docType } as const),
    };
    const evidence = await collectCheckEvidence({
      ...common,
      requests: [request],
    });
    lines = evidence.get(request);
  }
  const blobIds = new Map(index.docs.map((doc) => [doc.path, doc.blobId]));
  return lines.flatMap((line) => {
    const blobId = blobIds.get(line.file);
    return blobId === undefined ? [] : [{ ...line, blobId }];
  });
}

const BOM = String.fromCodePoint(0xfeff);

/** The blob's text; undefined when it is missing, too large or not a blob. */
async function readBlobText(
  repo: PageCheckRepo,
  blobId: string,
): Promise<string | undefined> {
  if (!isObjectId(blobId)) return undefined;
  const reader = openBlobReader(repo.runner, {
    maxBlobBytes: repo.config.maxFileSize,
  });
  try {
    const blob = await reader.read(blobId);
    if (blob.kind !== "content") return undefined;
    const text = blob.content.toString("utf8");
    return text.startsWith(BOM) ? text.slice(BOM.length) : text;
  } catch (error) {
    // Git failing is a real error; an object that is not a blob is not.
    if (error instanceof GitCommandError) throw error;
    return undefined;
  } finally {
    await reader.close();
  }
}

/** The path of the writer's copy of `file`, when it is safe to open. */
async function findOwnCopy(
  root: string,
  file: string,
): Promise<string | undefined> {
  // A drive letter would name a place outside the root on Windows.
  if (/^[A-Za-z]:/.test(file)) return undefined;
  const segments = file.split("/");
  try {
    // Refuses "..", a leading slash and backslashes.
    checkRelativePath(segments);
    const place = await locatePageFile({
      repoRoot: root,
      absolutePath: join(root, ...segments),
    });
    // The spelling on disk, which can differ where the disk ignores case.
    return place.kind === "found"
      ? join(root, ...place.path.split("/"))
      : undefined;
  } catch {
    // The error text can hold the path, and no copy is a fine answer.
    return undefined;
  }
}

/**
 * An example's doc; undefined when `blobId` is not the full ID of a blob that
 * can be read. Rejects with GitCommandError when git itself fails.
 */
export async function readExampleDoc(
  options: ExampleDocOptions,
): Promise<ExampleDoc | undefined> {
  const { repo, file, blobId } = options;
  const text = await readBlobText(repo, blobId);
  if (text === undefined) return undefined;
  return { text, ownCopy: await findOwnCopy(repo.root, file) };
}
