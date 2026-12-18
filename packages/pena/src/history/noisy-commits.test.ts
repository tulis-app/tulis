import { describe, expect, it } from "vitest";
import type { TreeChange, TreeChangeKind } from "../git/diff-tree.js";
import type {
  HistoryCommit,
  HistoryCommitEdits,
  HistoryDocEdit,
  RevertCommit,
  WordChange,
} from "./history-model.js";
import { findNoisyCommits, isFormattingOnly } from "./noisy-commits.js";

function id(n: number): string {
  return String(n).padStart(40, "0");
}

function change(kind: TreeChangeKind, path: string): TreeChange {
  return { path, kind };
}

function commit(
  n: number,
  overrides: Partial<HistoryCommit> = {},
): HistoryCommit {
  return {
    id: id(n),
    time: 1_700_000_000 - n,
    filesChanged: 1,
    docChanges: [change("modified", "a.md")],
    docsOverLimit: false,
    ...overrides,
  };
}

function revert(n: number, reverted: readonly number[]): RevertCommit {
  return { id: id(n), revertedIds: reverted.map(id) };
}

function find(
  commits: readonly HistoryCommit[],
  reverts: readonly RevertCommit[] = [],
  bulkCommitMaxFiles = 50,
): ReadonlyMap<string, string> {
  return findNoisyCommits(commits, { bulkCommitMaxFiles, reverts });
}

describe("findNoisyCommits", () => {
  it("leaves a normal edit commit out of the map", () => {
    expect(find([commit(1)]).size).toBe(0);
  });

  it("marks a revert commit", () => {
    const map = find([commit(1)], [revert(1, [])]);
    expect(map.get(id(1))).toBe("revert");
  });

  it("marks a commit a listed revert undoes", () => {
    const map = find([commit(1), commit(2)], [revert(1, [2])]);
    expect(map.get(id(1))).toBe("revert");
    expect(map.get(id(2))).toBe("reverted");
  });

  it("marks a bulk commit", () => {
    const map = find([commit(1, { filesChanged: 51 })]);
    expect(map.get(id(1))).toBe("bulk");
  });

  it("marks a renames-only commit", () => {
    const map = find([
      commit(1, {
        docChanges: [change("added", "b.md"), change("deleted", "a.md")],
      }),
    ]);
    expect(map.get(id(1))).toBe("renames-only");
  });

  it("gives revert before bulk", () => {
    const map = find([commit(1, { filesChanged: 99 })], [revert(1, [])]);
    expect(map.get(id(1))).toBe("revert");
  });

  it("gives reverted before bulk", () => {
    const map = find(
      [commit(1), commit(2, { filesChanged: 99 })],
      [revert(1, [2])],
    );
    expect(map.get(id(2))).toBe("reverted");
  });

  it("gives reverted before renames-only", () => {
    const map = find(
      [
        commit(1),
        commit(2, {
          docChanges: [change("added", "b.md"), change("deleted", "a.md")],
        }),
      ],
      [revert(1, [2])],
    );
    expect(map.get(id(2))).toBe("reverted");
  });

  it("gives bulk before renames-only", () => {
    const map = find([
      commit(1, {
        filesChanged: 99,
        docChanges: [change("added", "b.md"), change("deleted", "a.md")],
      }),
    ]);
    expect(map.get(id(1))).toBe("bulk");
  });

  it("ignores a revert that is not in the listing", () => {
    const map = find([commit(2)], [revert(1, [2])]);
    expect(map.size).toBe(0);
  });

  it("ignores a reverted ID that is not listed", () => {
    const map = find([commit(1)], [revert(1, [7])]);
    expect([...map.keys()]).toEqual([id(1)]);
  });

  it("marks both commits one revert names", () => {
    const map = find([commit(1), commit(2), commit(3)], [revert(1, [2, 3])]);
    expect(map.get(id(2))).toBe("reverted");
    expect(map.get(id(3))).toBe("reverted");
  });

  it("marks all three commits of a revert of a revert", () => {
    const map = find(
      [commit(1), commit(2), commit(3)],
      [revert(1, [2]), revert(2, [3])],
    );
    expect(map.get(id(1))).toBe("revert");
    expect(map.get(id(2))).toBe("revert");
    expect(map.get(id(3))).toBe("reverted");
  });

  it("keeps a commit with exactly the limit of files", () => {
    const map = find([commit(1, { filesChanged: 5 })], [], 5);
    expect(map.size).toBe(0);
  });

  it("marks a commit one file over the limit", () => {
    const map = find([commit(1, { filesChanged: 6 })], [], 5);
    expect(map.get(id(1))).toBe("bulk");
  });

  it("marks docsOverLimit as bulk even with a high limit", () => {
    const map = find(
      [commit(1, { docsOverLimit: true, docChanges: [] })],
      [],
      1_000_000,
    );
    expect(map.get(id(1))).toBe("bulk");
  });

  it("does not mark an add-only commit", () => {
    const map = find([commit(1, { docChanges: [change("added", "b.md")] })]);
    expect(map.size).toBe(0);
  });

  it("does not mark a delete-only commit", () => {
    const map = find([commit(1, { docChanges: [change("deleted", "a.md")] })]);
    expect(map.size).toBe(0);
  });

  it("does not mark added, deleted and modified together", () => {
    const map = find([
      commit(1, {
        docChanges: [
          change("added", "b.md"),
          change("deleted", "a.md"),
          change("modified", "c.md"),
        ],
      }),
    ]);
    expect(map.size).toBe(0);
  });

  it.each([0, 1.5, Number.NaN])("throws for a limit of %s", (limit) => {
    expect(() => find([commit(1)], [], limit)).toThrow(Error);
  });
});

function wordChange(before: string, after: string): WordChange {
  return {
    before,
    after,
    line: 1,
    inCode: false,
    inMarkup: false,
    nextToPrevious: false,
  };
}

function edit(changes: readonly WordChange[], dropped = 0): HistoryDocEdit {
  return { path: "a.md", changes, dropped };
}

function edits(
  list: readonly HistoryDocEdit[],
  skipped: HistoryCommitEdits["skipped"] = [],
): HistoryCommitEdits {
  return { commit: commit(1), edits: list, skipped };
}

describe("isFormattingOnly", () => {
  it("is true when the edits have no changes at all", () => {
    expect(isFormattingOnly(edits([edit([])]))).toBe(true);
  });

  it("is true for a markup swap", () => {
    expect(
      isFormattingOnly(
        edits([edit([wordChange("*", "-"), wordChange("__", "**")])]),
      ),
    ).toBe(true);
  });

  it("is false for one letter change", () => {
    expect(
      isFormattingOnly(
        edits([edit([wordChange("*", "-"), wordChange("a", "b")])]),
      ),
    ).toBe(false);
  });

  it("is false for a digit change", () => {
    expect(isFormattingOnly(edits([edit([wordChange("1", "")])]))).toBe(false);
  });

  const accented = String.fromCodePoint(0xe9);
  const japanese = String.fromCodePoint(0x65e5, 0x672c);

  it.each([accented, japanese])(
    "is false for a change in another script (%s)",
    (word) => {
      expect(isFormattingOnly(edits([edit([wordChange("", word)])]))).toBe(
        false,
      );
    },
  );

  it("is false when a doc was skipped", () => {
    expect(
      isFormattingOnly(
        edits([edit([])], [{ path: "b.md", reason: "too-large" }]),
      ),
    ).toBe(false);
  });

  it("is false when changes were dropped", () => {
    expect(isFormattingOnly(edits([edit([], 1)]))).toBe(false);
  });

  it("is false with no edits", () => {
    expect(isFormattingOnly(edits([]))).toBe(false);
  });
});
