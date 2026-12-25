import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { createFolderTurns } from "./folder-turns.js";
import { createPairFinder } from "./pair-finder.js";

const SLOW = { timeout: 30_000 };

const repos: TestRepo[] = [];

afterEach(() => {
  for (const repo of repos.splice(0)) repo.cleanup();
});

const finder = createPairFinder(
  { gitPath: undefined },
  createFolderTurns({ settled: () => Promise.resolve() }),
);

async function makeRepo(): Promise<TestRepo> {
  const repo = await createTestRepo({ branch: "main" });
  repos.push(repo);
  await repo.commit({ message: "docs", files: { "docs/a.md": "# A\n" } });
  mkdirSync(join(repo.dir, ".git/tulis"), { recursive: true });
  return repo;
}

function savedPath(repo: TestRepo): string {
  return join(repo.dir, ".git/tulis/pending.json");
}

function group(first: string, second: string, example = "Now.") {
  return {
    id: `${first}-${second}`,
    words: [first, second],
    templates: {
      templatePairs: 2,
      docs: 3,
      examples: [{ first: example, second: example }],
    },
    history: null,
  };
}

function save(repo: TestRepo, groups: readonly unknown[]): void {
  writeFileSync(savedPath(repo), JSON.stringify({ groups, overLimit: 0 }));
}

function find(repo: TestRepo, text?: string) {
  return finder.find({
    folder: repo.dir,
    page:
      text === undefined
        ? undefined
        : { file: join(repo.dir, "docs/a.md"), text },
  });
}

const NONE = { kind: "found", pairs: [], onPage: [] };

describe("createPairFinder", () => {
  it("gives no pairs before any were saved", SLOW, async () => {
    const repo = await makeRepo();
    expect(await find(repo, "Tap it.\n")).toStrictEqual(NONE);
  });

  it(
    "leaves out settled pairs and points into what it sends",
    SLOW,
    async () => {
      const repo = await makeRepo();
      repo.writeFile(
        ".tulis/variants.yaml",
        "version: 1\nrejected:\n  - variants: [gizmo, widget]\n",
      );
      const mark = String.fromCodePoint(0x202e);
      save(repo, [
        group("gizmo", "widget"),
        group("choose", "nominate"),
        group("press", "tap", `Tap ${mark}here.`),
      ]);
      const outcome = await find(repo, "Tap the gizmo.\n");
      expect(outcome).toMatchObject({
        pairs: [
          { words: ["choose", "nominate"] },
          {
            words: ["press", "tap"],
            sentences: {
              count: 2,
              docs: 3,
              example: ["Tap ?here.", "Tap ?here."],
            },
          },
        ],
        onPage: [1],
      });
    },
  );

  it("waits until the folder is learned", SLOW, async () => {
    const repo = await makeRepo();
    const turns = createFolderTurns({
      settled: () => {
        save(repo, [group("press", "tap")]);
        return Promise.resolve();
      },
    });
    const waiting = createPairFinder({ gitPath: undefined }, turns);
    expect(
      await waiting.find({ folder: repo.dir, page: undefined }),
    ).toMatchObject({ pairs: [{ words: ["press", "tap"] }] });
  });

  it("cuts a long example", SLOW, async () => {
    const repo = await makeRepo();
    save(repo, [group("press", "tap", "x".repeat(400))]);
    const cut = `${"x".repeat(300)}...`;
    expect(await find(repo)).toMatchObject({
      pairs: [{ sentences: { example: [cut, cut] } }],
    });
  });

  it("goes by the page's name and reads no file", SLOW, async () => {
    const repo = await makeRepo();
    save(repo, [group("press", "tap")]);
    const at = (name: string) =>
      finder.find({
        folder: repo.dir,
        page: { file: join(repo.dir, "missing", name), text: "Tap it.\n" },
      });
    expect(await at("a.md")).toMatchObject({ onPage: [0] });
    expect(await at("a.txt")).toMatchObject({ onPage: [] });
  });

  it("does not search a page too large to check", SLOW, async () => {
    const repo = await makeRepo();
    repo.writeFile(".tulis/config.yaml", "version: 1\nmaxFileSize: 1KB\n");
    save(repo, [group("press", "tap")]);
    expect(await find(repo, "Tap it.\n".repeat(200))).toMatchObject({
      kind: "found",
      onPage: [],
    });
    expect(await find(repo, "Tap it.\n")).toMatchObject({ onPage: [0] });
  });

  it.each([
    [
      "damaged",
      (path: string) => {
        writeFileSync(path, "{ nope");
      },
    ],
    [
      "oversized",
      (path: string) => {
        // A good list, were it not for the spaces after it.
        const list = JSON.stringify({
          groups: [group("press", "tap")],
          overLimit: 0,
        });
        writeFileSync(path, list.padEnd(9 * 1024 * 1024));
      },
    ],
  ])("gives no pairs for a %s saved list", SLOW, async (_name, damage) => {
    const repo = await makeRepo();
    damage(savedPath(repo));
    expect(await find(repo)).toStrictEqual(NONE);
  });

  it.skipIf(process.platform === "win32")(
    "fails without its text for a linked saved list",
    SLOW,
    async () => {
      const repo = await makeRepo();
      const outside = join(dirname(repo.dir), "outside.json");
      writeFileSync(
        outside,
        JSON.stringify({ groups: [group("secretone", "two")], overLimit: 0 }),
      );
      symlinkSync(outside, savedPath(repo));
      // Without the check, the same path does lead outside.
      expect(readFileSync(savedPath(repo), "utf8")).toContain("secretone");
      expect(await find(repo)).toStrictEqual({
        kind: "failed",
        problem: "other",
        errorName: "CacheError",
      });
    },
  );

  it("names a folder it can't use", SLOW, async () => {
    const repo = await makeRepo();
    expect(
      await finder.find({ folder: dirname(repo.dir), page: undefined }),
    ).toMatchObject({ kind: "failed", problem: "not-a-repo" });
    repo.writeFile(".tulis/variants.yaml", "version: [\n");
    expect(await find(repo)).toMatchObject({ problem: "team-file" });
  });
});
