import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFolderTurns } from "./folder-turns.js";
import { createPairAnswerer } from "./pair-answerer.js";
import { openDiscovery } from "./pair-discovery.js";
import { createPairFinder } from "./pair-finder.js";
import type { PairsOutcome, WordPair } from "./team-messages.js";

const control = vi.hoisted(() => ({ historyFails: false }));

vi.mock("@tulis/pena", async (importOriginal) => {
  const pena = await importOriginal<typeof import("@tulis/pena")>();
  return {
    ...pena,
    runHistoryPass: (
      options: Parameters<typeof pena.runHistoryPass>[0],
    ): ReturnType<typeof pena.runHistoryPass> =>
      control.historyFails
        ? Promise.reject(new Error("words"))
        : pena.runHistoryPass(options),
  };
});

// Each test builds a repo and learns it.
const SLOW = { timeout: 30_000 };
const DATE = new Date("2024-03-01T12:00:00Z");

const setup = { gitPath: undefined };
const repos: TestRepo[] = [];

afterEach(() => {
  control.historyFails = false;
  for (const repo of repos.splice(0)) repo.cleanup();
});

/** Two sentence patterns that differ by one word, on every guide. */
const PATTERNS = [
  "Click the **Save** button.",
  "Select the **Save** button.",
  "Click the **Close** link now.",
  "Select the **Close** link now.",
];

function guide(n: number, extra: readonly string[] = []): string {
  return [`# Guide ${String(n)}`, ...PATTERNS, ...extra, ""].join("\n\n");
}

async function makeRepo(): Promise<TestRepo> {
  const repo = await createTestRepo({ branch: "main" });
  repos.push(repo);
  const files: Record<string, string> = {};
  for (let n = 1; n <= 5; n += 1) {
    files[`docs/guide-${String(n)}.md`] = guide(n);
  }
  await repo.commit({ message: "docs", files, date: DATE });
  return repo;
}

/** Two later edits that each change "tap" to "press". */
async function addSwaps(repo: TestRepo): Promise<void> {
  const line = (word: string) => `Please ${word} an option below.`;
  for (const word of ["tap", "press"]) {
    for (const n of [4, 5]) {
      await repo.commit({
        message: `${word} ${String(n)}`,
        files: { [`docs/guide-${String(n)}.md`]: guide(n, [line(word)]) },
        date: DATE,
      });
    }
  }
}

/** Both parts of a look, one after the other. */
async function discoverPairs(
  given: typeof setup,
  folder: string,
): Promise<void> {
  const rest = await openDiscovery(given, folder);
  await rest?.();
}

function pairsOf(outcome: PairsOutcome): readonly WordPair[] {
  return outcome.kind === "found" ? outcome.pairs : [];
}

function makeParts() {
  const turns = createFolderTurns({ settled: () => Promise.resolve() });
  const saves = createFolderTurns({ settled: () => Promise.resolve() });
  return {
    finder: createPairFinder(setup, turns),
    answerer: createPairAnswerer(setup, saves, turns),
    turns,
  };
}

describe("discoverPairs", () => {
  it.each(["yes", "no"] as const)(
    "gives a pair that stays gone after %s",
    SLOW,
    async (answer) => {
      const repo = await makeRepo();
      await discoverPairs(setup, repo.dir);
      const { finder, answerer, turns } = makeParts();
      const request = {
        folder: repo.dir,
        page: {
          file: join(repo.dir, "docs/guide-1.md"),
          text: "Select it.\n",
        },
      };
      const found = await finder.find(request);
      expect(found).toStrictEqual({
        kind: "found",
        pairs: [
          {
            id: expect.any(String) as string,
            words: ["click", "select"],
            sentences: {
              count: 2,
              docs: 10,
              example: [
                expect.stringContaining("Click") as string,
                expect.stringContaining("Select") as string,
              ],
            },
            edits: undefined,
          },
        ],
        onPage: [0],
      });

      const [pair] = pairsOf(found);
      expect(
        await answerer.answer({
          folder: repo.dir,
          pair: pair?.id ?? "",
          words: ["click", "select"],
          answer,
        }),
      ).toStrictEqual({ kind: "saved", switchedOff: [] });
      const written = readFileSync(
        join(repo.dir, ".tulis/variants.yaml"),
        "utf8",
      );
      expect(written).toContain(
        answer === "yes" ? "source: discovered" : "rejected:",
      );

      const saved = join(repo.dir, ".git/tulis/pending.json");
      const before = readFileSync(saved, "utf8");
      expect(await finder.find(request)).toStrictEqual({
        kind: "found",
        pairs: [],
        onPage: [],
      });
      await turns.run(repo.dir, () => Promise.resolve());
      expect(readFileSync(saved, "utf8")).toBe(before);
      expect(existsSync(join(repo.dir, ".git/tulis/cache/blobs"))).toBe(true);
    },
  );

  it("suggests words that past edits swapped", SLOW, async () => {
    const repo = await makeRepo();
    await addSwaps(repo);
    await discoverPairs(setup, repo.dir);
    const pairs = pairsOf(await makeParts().finder.find(askFor(repo)));
    expect(pairs.find((pair) => pair.words[0] === "press")).toMatchObject({
      words: ["press", "tap"],
      sentences: undefined,
      edits: 2,
    });
  });

  it("does not save a pair the team turned down", SLOW, async () => {
    const repo = await makeRepo();
    repo.writeFile(
      ".tulis/variants.yaml",
      "version: 1\nrejected:\n  - variants: [click, select]\n",
    );
    await discoverPairs(setup, repo.dir);
    expect(
      JSON.parse(
        readFileSync(join(repo.dir, ".git/tulis/pending.json"), "utf8"),
      ),
    ).toStrictEqual({ groups: [], overLimit: 0 });
  });

  it("still suggests from sentences when the history fails", SLOW, async () => {
    const repo = await makeRepo();
    await addSwaps(repo);
    control.historyFails = true;
    await discoverPairs(setup, repo.dir);
    const pairs = pairsOf(await makeParts().finder.find(askFor(repo)));
    expect(pairs.map((pair) => pair.words)).toStrictEqual([
      ["click", "select"],
    ]);
  });

  it("saves no pairs until the rest of the look runs", SLOW, async () => {
    const repo = await makeRepo();
    const saved = join(repo.dir, ".git/tulis/pending.json");
    const rest = await openDiscovery(setup, repo.dir);
    expect(existsSync(join(repo.dir, ".git/tulis/cache/blobs"))).toBe(true);
    expect(existsSync(saved)).toBe(false);
    await rest?.();
    expect(existsSync(saved)).toBe(true);
  });

  it("never rejects", SLOW, async () => {
    const repo = await makeRepo();
    repo.writeFile(".tulis/config.yaml", "version: [\n");
    await expect(openDiscovery(setup, repo.dir)).resolves.toBeUndefined();
    await expect(
      openDiscovery(setup, join(repo.dir, "..")),
    ).resolves.toBeUndefined();
    expect(existsSync(join(repo.dir, ".git/tulis/pending.json"))).toBe(false);
  });
});

function askFor(repo: TestRepo) {
  return { folder: repo.dir, page: undefined };
}
