// Says once for each folder what Tulis learned from it. VS Code keeps what was
// said for each workspace, so another workspace with the folder says it again.
import type { Memento } from "vscode";
import { learnedNotice } from "./validate-text.js";

/** VS Code's memory for this workspace, as far as it is used here. */
export type NoticeMemory = Pick<Memento, "update"> & {
  // Unknown, because anything can have been saved under the key.
  get(key: string): unknown;
};

export const NOTICE_KEY = "tulis.learnedNotice";
/** The most folders that are remembered; the oldest go first. */
export const MAX_REMEMBERED = 200;
// Longer than any folder's address.
const MAX_ADDRESS_LENGTH = 65_536;

export type LearnedNotice = (
  folder: string,
  learned: {
    readonly conventions: number;
    readonly docs: number;
    /** Set when another notice says the docs are too few. */
    readonly tooFewDocs?: object | undefined;
  },
) => void;

/** The folders already told about; empty when what is saved can't be read. */
function remembered(memory: NoticeMemory): string[] {
  try {
    const saved = memory.get(NOTICE_KEY);
    if (!Array.isArray(saved)) return [];
    return (saved as readonly unknown[])
      .slice(-MAX_REMEMBERED)
      .filter(
        (item): item is string =>
          typeof item === "string" && item.length <= MAX_ADDRESS_LENGTH,
      );
  } catch {
    return [];
  }
}

async function remember(
  memory: NoticeMemory,
  folders: readonly string[],
): Promise<void> {
  try {
    await memory.update(NOTICE_KEY, folders);
  } catch {
    // Then the notice can come again in another window, and no more.
  }
}

export function createLearnedNotice(
  memory: NoticeMemory,
  tell: (message: string) => void,
): LearnedNotice {
  // Also held here, in case saving fails.
  const told = new Set<string>();
  return (folder, { conventions, docs, tooFewDocs }) => {
    // Only one of the two is said about one learning.
    if (tooFewDocs !== undefined) return;
    if (conventions === 0 || told.has(folder)) return;
    const before = remembered(memory);
    if (before.includes(folder)) return;
    told.add(folder);
    tell(learnedNotice(conventions, docs));
    const folders = [...new Set([...before, ...told])];
    void remember(memory, folders.slice(-MAX_REMEMBERED));
  };
}
