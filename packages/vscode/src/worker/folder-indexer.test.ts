import {
  chmodSync,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFolderIndexer, type FolderIndexer } from "./folder-indexer.js";
import { parseReply } from "./messages.js";

/**
 * The builds in the order they started and ended, the folder each one ran git
 * in, the word groups each one got, and an error to throw.
 */
const builds = vi.hoisted(
  (): {
    events: string[];
    folders: string[];
    groups: string[][];
    error: Error | undefined;
    /** Makes counting the conventions fail. */
    uncountable: boolean;
  } => ({
    events: [],
    folders: [],
    groups: [],
    error: undefined,
    uncountable: false,
  }),
);

vi.mock("@tulis/pena", async (importOriginal) => {
  const pena = await importOriginal<typeof import("@tulis/pena")>();
  return {
    ...pena,
    readCommitDate: (
      ...args: Parameters<typeof pena.readCommitDate>
    ): Promise<string> =>
      builds.uncountable
        ? Promise.reject(new Error("words from the repo"))
        : pena.readCommitDate(...args),
    buildIndex: async (
      options: Parameters<typeof pena.buildIndex>[0],
    ): ReturnType<typeof pena.buildIndex> => {
      if (builds.error !== undefined) {
        throw builds.error;
      }
      builds.events.push("start");
      builds.folders.push(options.runner.repoDir);
      builds.groups.push(options.groups.map((group) => group.id));
      const built = await pena.buildIndex(options);
      builds.events.push("end");
      return built;
    },
  };
});

const repos: TestRepo[] = [];

afterEach(() => {
  builds.events.length = 0;
  builds.folders.length = 0;
  builds.groups.length = 0;
  builds.error = undefined;
  builds.uncountable = false;
  for (const repo of repos.splice(0)) repo.cleanup();
});

const DOCS = {
  "docs/a.md": "# First page\n\nOpen the settings.\n",
  "docs/b.md": "# Second page\n\nClose the window.\n",
  "guides/c.md": "# Third page\n\nSave the file.\n",
};

async function repoWithDocs(branch = "main"): Promise<TestRepo> {
  const repo = await createTestRepo({ branch });
  repos.push(repo);
  await repo.commit({ message: "docs", files: DOCS });
  return repo;
}

function indexer(gitPath?: string): FolderIndexer {
  return createFolderIndexer({ gitPath });
}

const indexed = (docs: number): object => ({
  kind: "indexed",
  docs,
  conventions: expect.any(Number) as unknown,
  ms: expect.any(Number) as unknown,
  tooFewDocs: docs < 5 ? { found: docs, needed: 5 } : undefined,
  shallow: false,
});

const failed = (problem: string, errorName?: string): object => ({
  kind: "failed",
  problem,
  errorName,
});

/** A folder beside the repo that is in no repo, removed with it. */
function plainFolder(repo: TestRepo): string {
  const folder = join(dirname(repo.dir), "plain");
  mkdirSync(folder);
  return folder;
}

describe("createFolderIndexer", () => {
  it("counts the docs of a repo", async () => {
    const repo = await repoWithDocs();
    expect(await indexer().index(repo.dir)).toEqual(indexed(3));
  });

  it("uses the team files, and leaves out a doc it can't read", async () => {
    const repo = await repoWithDocs();
    await repo.commit({
      message: "team files",
      files: {
        "docs/broken.mdx": "# Broken\n\n<Open\n",
        ".tulis/config.yaml": 'version: 1\nexclude: ["guides/**"]\n',
        ".tulis/variants.yaml":
          "version: 1\ngroups:\n  - id: team-widget\n    kind: synonym\n    variants: [widget, gizmo]\n",
      },
    });
    const outcome = await indexer().index(repo.dir);
    expect(outcome).toEqual(indexed(2));
    expect(builds.groups[0]).toContain("team-widget");
    // The extension's own check accepts the answer.
    expect(parseReply({ kind: "index-reply", id: 1, outcome })).toBeDefined();
  });

  it("indexes the whole repo from a subfolder", async () => {
    const repo = await repoWithDocs();
    expect(await indexer().index(join(repo.dir, "guides"))).toEqual(indexed(3));
    expect(builds.folders).toEqual([resolve(repo.dir)]);
  });

  it("reports a folder that is in no repo", async () => {
    const repo = await repoWithDocs();
    expect(await indexer().index(plainFolder(repo))).toEqual(
      failed("not-a-repo"),
    );
  });

  it("answers for a folder that does not exist", async () => {
    const repo = await repoWithDocs();
    const outcome = await indexer().index(join(repo.dir, "gone"));
    expect(outcome).toEqual(failed("folder-gone"));
  });

  it("reports a repo with no main branch", async () => {
    const repo = await repoWithDocs("trunk");
    expect(await indexer().index(repo.dir)).toEqual({
      ...failed("no-prod-branch"),
      branch: "main",
    });
  });

  it("reports a broken team file", async () => {
    const repo = await repoWithDocs();
    repo.writeFile(".tulis/config.yaml", "version: [\n");
    expect(await indexer().index(repo.dir)).toEqual({
      ...failed("team-file"),
      file: ".tulis/config.yaml",
      path: join(resolve(repo.dir), ".tulis", "config.yaml"),
      line: 2,
    });
  });

  it("reports a git path that is not a git program", async () => {
    const repo = await repoWithDocs();
    const wrong = join(repo.dir, "no-such-git");
    expect(await indexer(wrong).index(repo.dir)).toEqual(failed("no-git"));
  });

  it("indexes a good folder after a failing one", async () => {
    const repo = await repoWithDocs();
    const one = indexer();
    expect(await one.index(plainFolder(repo))).toEqual(failed("not-a-repo"));
    expect(await one.index(repo.dir)).toEqual(indexed(3));
  });

  it("builds one folder at a time, in the order asked", async () => {
    const first = await repoWithDocs();
    const second = await createTestRepo();
    repos.push(second);
    await second.commit({ message: "one", files: { "a.md": "# One\n" } });
    const one = indexer();
    const outcomes = await Promise.all([
      one.index(first.dir),
      one.index(second.dir),
    ]);
    expect(outcomes).toEqual([indexed(3), indexed(1)]);
    expect(builds.events).toEqual(["start", "end", "start", "end"]);
  });

  it("settles when the work asked for a folder is done", async () => {
    const repo = await repoWithDocs();
    const one = indexer();
    const order: string[] = [];
    const asked = [1, 2].map(async (number) => {
      await one.index(repo.dir);
      order.push(`indexed ${String(number)}`);
    });
    const settled = one.settled(repo.dir).then(() => order.push("settled"));
    await Promise.all([...asked, settled]);
    expect(order).toEqual(["indexed 1", "indexed 2", "settled"]);
  });

  it("settles at once for a folder with no work, while another waits", async () => {
    const repo = await repoWithDocs();
    const one = indexer();
    const order: string[] = [];
    const indexing = one.index(repo.dir).then(() => order.push("indexed"));
    await one.settled(plainFolder(repo));
    order.push("settled");
    await indexing;
    expect(order).toEqual(["settled", "indexed"]);
  });

  it("settles after a failing folder", async () => {
    const repo = await repoWithDocs();
    const one = indexer();
    const folder = plainFolder(repo);
    const indexing = one.index(folder);
    await expect(one.settled(folder)).resolves.toBeUndefined();
    expect(await indexing).toEqual(failed("not-a-repo"));
  });

  it("answers for two folders of one repo", async () => {
    const repo = await repoWithDocs();
    const one = indexer();
    const outcomes = await Promise.all([
      one.index(join(repo.dir, "docs")),
      one.index(join(repo.dir, "guides")),
    ]);
    expect(outcomes).toEqual([indexed(3), indexed(3)]);
  });

  it("gives an error's class name and never its message", async () => {
    const repo = await repoWithDocs();
    builds.error = new RangeError("secret text from a doc");
    builds.error.name = "secret name";
    expect(await indexer().index(repo.dir)).toStrictEqual(
      failed("other", "RangeError"),
    );
  });

  it("gives no name when the class name is not plain letters", async () => {
    const repo = await repoWithDocs();
    class Error2 extends Error {}
    builds.error = new Error2("secret text");
    expect(await indexer().index(repo.dir)).toStrictEqual(failed("other"));
  });

  it("answers for an error with no usable class, and then goes on", async () => {
    const repo = await repoWithDocs();
    const one = indexer();
    for (const odd of [undefined, { name: 1 }, { name: "secret text" }]) {
      builds.error = Object.assign(new Error("secret"), { constructor: odd });
      expect(await one.index(repo.dir)).toStrictEqual(failed("other"));
    }
    builds.error = undefined;
    expect(await one.index(repo.dir)).toEqual(indexed(3));
  });

  it("refuses a folder laid out to pose as a repo inside a clone", async () => {
    const repo = await repoWithDocs();
    repo.writeFile("vendor/HEAD", "ref: refs/heads/main\n");
    repo.writeFile("vendor/objects/keep", "");
    repo.writeFile("vendor/refs/keep", "");
    repo.writeFile(
      "vendor/config",
      "[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = .\n",
    );
    const planted = join(repo.dir, "vendor");
    // Control: plain git takes the folder as a repo of its own.
    const plain = await repo.git([
      "-c",
      "safe.bareRepository=all",
      "-C",
      planted,
      "rev-parse",
      "--show-toplevel",
    ]);
    expect(resolve(plain.trim())).toBe(resolve(planted));
    expect(await indexer().index(planted)).toEqual(failed("not-a-repo"));
  });

  // The marker program is a shell script, which git on Windows would not run.
  it.skipIf(process.platform === "win32")(
    "runs no program named in the repo's git settings",
    async () => {
      const repo = await repoWithDocs();
      const mark = join(dirname(repo.dir), "mark");
      const program = join(dirname(repo.dir), "monitor.sh");
      writeFileSync(program, `#!/bin/sh\n: > "${mark}"\nexit 0\n`);
      chmodSync(program, 0o755);
      await repo.git(["config", "core.fsmonitor", program]);
      // Control: plain git starts the program. The test helper switches the
      // setting off, so it is switched back on for this one call.
      await repo.git(["-c", `core.fsmonitor=${program}`, "status"]);
      expect(existsSync(mark)).toBe(true);
      rmSync(mark);

      expect(await indexer().index(repo.dir)).toEqual(indexed(3));
      expect(existsSync(mark)).toBe(false);
    },
  );
});

describe("what an indexing tells besides", { timeout: 30_000 }, () => {
  it("is learned although the conventions can't be counted", async () => {
    const repo = await repoWithDocs();
    builds.uncountable = true;
    const outcome = await indexer().index(repo.dir);
    expect(outcome).toMatchObject({
      kind: "indexed",
      docs: 3,
      conventions: 0,
      tooFewDocs: undefined,
    });
  });

  it("passes on how far it has got", async () => {
    const repo = await repoWithDocs();
    const seen: number[] = [];
    await indexer().index(repo.dir, ({ done }) => seen.push(done));
    expect(seen[0]).toBe(0);
    expect(seen.at(-1)).toBe(3);
  });
});
