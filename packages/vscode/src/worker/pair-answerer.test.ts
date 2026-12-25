import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  findCacheLocation,
  findGit,
  createGitRunner,
  readStats,
} from "@tulis/pena";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { allTurnsDone, makeTurns } from "../test-support/turns.js";
import {
  createFolderTurns,
  SAVES_KEY,
  type FolderTurns,
} from "./folder-turns.js";
import { createPairAnswerer } from "./pair-answerer.js";

const control = vi.hoisted(() => ({ rejectedMeanwhile: false }));

vi.mock("@tulis/pena", async (importOriginal) => {
  const pena = await importOriginal<typeof import("@tulis/pena")>();
  return {
    ...pena,
    addRejectedGroup: async (
      ...given: Parameters<typeof pena.addRejectedGroup>
    ): ReturnType<typeof pena.addRejectedGroup> => {
      if (control.rejectedMeanwhile) await pena.addRejectedGroup(...given);
      return pena.addRejectedGroup(...given);
    },
  };
});

const SLOW = { timeout: 30_000 };

const repos: TestRepo[] = [];

afterEach(async () => {
  control.rejectedMeanwhile = false;
  await allTurnsDone();
  for (const repo of repos.splice(0)) repo.cleanup();
});

function makeAnswerer(turns: FolderTurns = makeTurns()) {
  return createPairAnswerer({ gitPath: undefined }, makeTurns(), turns);
}

function group(first: string, second: string) {
  return {
    id: `${first}-${second}`.replaceAll(" ", "-").replace(/[^a-z-]/gu, ""),
    words: [first, second],
    templates: { templatePairs: 2, docs: 3, examples: [] },
    history: null,
  };
}

async function makeRepo(
  pairs: readonly (readonly [string, string])[] = [
    ["press", "tap"],
    ["choose", "nominate"],
  ],
): Promise<TestRepo> {
  const repo = await createTestRepo({ branch: "main" });
  repos.push(repo);
  await repo.commit({ message: "docs", files: { "docs/a.md": "# A\n" } });
  mkdirSync(join(repo.dir, ".git/tulis"), { recursive: true });
  writeFileSync(
    join(repo.dir, ".git/tulis/pending.json"),
    JSON.stringify({
      groups: pairs.map(([first, second]) => group(first, second)),
      overLimit: 0,
    }),
  );
  return repo;
}

function teamFile(repo: TestRepo): string {
  return join(repo.dir, ".tulis/variants.yaml");
}

function give(
  repo: TestRepo,
  answer: "yes" | "no",
  words: readonly [string, string] = ["press", "tap"],
) {
  return {
    folder: repo.dir,
    pair: words.join("-").replaceAll(" ", "-"),
    words,
    answer,
  };
}

async function statsOf(repo: TestRepo) {
  const runner = createGitRunner(await findGit(), repo.dir);
  return readStats(await findCacheLocation(runner));
}

describe("createPairAnswerer", () => {
  it.each([
    ["yes", { pairsAccepted: 1, pairsRejected: 0 }],
    ["no", { pairsAccepted: 0, pairsRejected: 1 }],
  ] as const)("counts a saved %s", SLOW, async (answer, counts) => {
    const repo = await makeRepo();
    const turns = makeTurns();
    const run = vi.spyOn(turns, "run");
    await makeAnswerer(turns).answer(give(repo, answer));
    expect(run.mock.calls.map(([folder]) => folder)).toStrictEqual([repo.dir]);
    await turns.run(repo.dir, () => Promise.resolve());
    expect(await statsOf(repo)).toMatchObject({ stats: counts });
  });

  it("saves a word that is shown with a character replaced", SLOW, async () => {
    // An Arabic letter mark, which could change the order of the text around.
    const word = `ta${String.fromCodePoint(0x061c)}p`;
    const repo = await makeRepo([["press", word]]);
    const shown = { ...give(repo, "no", ["press", "ta?p"]), pair: "press-tap" };
    expect(await makeAnswerer().answer(shown)).toMatchObject({ kind: "saved" });
    expect(readFileSync(teamFile(repo), "utf8")).toContain(word);
  });

  it("does not wait for the folder's other work", SLOW, async () => {
    const repo = await makeRepo();
    const stuck = createFolderTurns({
      settled: () => new Promise<void>(() => undefined),
    });
    expect(await makeAnswerer(stuck).answer(give(repo, "yes"))).toStrictEqual({
      kind: "saved",
      switchedOff: [],
    });
  });

  it("saves even when the count can't be written", SLOW, async () => {
    const repo = await makeRepo();
    mkdirSync(join(repo.dir, ".git/tulis/stats.json"));
    const turns = makeTurns();
    expect(await makeAnswerer(turns).answer(give(repo, "no"))).toMatchObject({
      kind: "saved",
    });
    await turns.run(repo.dir, () => Promise.resolve());
  });

  it("saves in the queue that every save shares", SLOW, async () => {
    const repo = await makeRepo();
    const saves = makeTurns();
    const run = vi.spyOn(saves, "run");
    const answerer = createPairAnswerer(
      { gitPath: undefined },
      saves,
      makeTurns(),
    );
    await answerer.answer(give(repo, "no"));
    expect(run.mock.calls.map(([key]) => key)).toStrictEqual([SAVES_KEY]);
  });

  it("keeps both of two answers given at once", SLOW, async () => {
    const repo = await makeRepo();
    const answerer = makeAnswerer();
    const outcomes = await Promise.all([
      answerer.answer(give(repo, "yes")),
      answerer.answer(give(repo, "yes", ["choose", "nominate"])),
    ]);
    expect(outcomes.map(({ kind }) => kind)).toStrictEqual(["saved", "saved"]);
    const text = readFileSync(teamFile(repo), "utf8");
    expect(text).toContain("press-tap");
    expect(text).toContain("choose-nominate");
  });

  it.each([
    ["another second word", ["press", "push"] as const, "press-tap"],
    ["another first word", ["push", "tap"] as const, "press-tap"],
    ["an unknown ID", ["press", "tap"] as const, "gone-pair"],
  ])("writes nothing for %s", SLOW, async (_name, words, pair) => {
    const repo = await makeRepo();
    const turns = makeTurns();
    expect(
      await makeAnswerer(turns).answer({ ...give(repo, "yes", words), pair }),
    ).toStrictEqual({ kind: "gone" });
    expect(existsSync(teamFile(repo))).toBe(false);
    await turns.run(repo.dir, () => Promise.resolve());
    expect(await statsOf(repo)).toStrictEqual({ kind: "missing" });
  });

  it.each([
    [
      "yes",
      "groups:",
      "  - id: press-tap",
      "    kind: synonym",
      '    variants: ["press", "tap"]',
      "    source: discovered",
    ],
    ["no", "rejected:", '  - variants: ["press", "tap"]'],
  ] as const)(
    "adds a %s to the team's file and keeps the rest",
    SLOW,
    async (answer, ...added) => {
      const repo = await makeRepo();
      const text = "# Ours.\nversion: 1 # the format\n";
      repo.writeFile(".tulis/variants.yaml", text);
      await makeAnswerer().answer(give(repo, answer));
      expect(readFileSync(teamFile(repo), "utf8")).toBe(
        `${text}${added.join("\n")}\n`,
      );
    },
  );

  const SWITCHED_OFF =
    "version: 1\ngroups:\n  - id: press-tap\n    enabled: false\n";
  // A file from a newer Tulis is read but never changed.
  const NEWER = "version: 2\n";

  it.each([
    ["yes", "id-taken", SWITCHED_OFF],
    ["yes", "refused", NEWER],
    ["no", "refused", NEWER],
  ] as const)(
    "answers a %s with %s and leaves the file alone",
    SLOW,
    async (answer, kind, text) => {
      const repo = await makeRepo();
      repo.writeFile(".tulis/variants.yaml", text);
      const turns = makeTurns();
      expect(
        await makeAnswerer(turns).answer(give(repo, answer)),
      ).toStrictEqual({ kind });
      expect(readFileSync(teamFile(repo), "utf8")).toBe(text);
      await turns.run(repo.dir, () => Promise.resolve());
      expect(await statsOf(repo)).toStrictEqual({ kind: "missing" });
    },
  );

  it("does not count a no that someone else just saved", SLOW, async () => {
    const repo = await makeRepo();
    control.rejectedMeanwhile = true;
    const turns = makeTurns();
    expect(await makeAnswerer(turns).answer(give(repo, "no"))).toStrictEqual({
      kind: "saved",
      switchedOff: [],
    });
    await turns.run(repo.dir, () => Promise.resolve());
    expect(await statsOf(repo)).toStrictEqual({ kind: "missing" });
  });

  it.each([
    [
      ["subfolder", "widget"] as const,
      { id: "subfolder", words: ["subfolder", "sub-folder"] },
    ],
    [
      ["gizmo", "pick up"] as const,
      { id: "pickup", words: ["pickup", "pick up"] },
    ],
  ])("names the built-in group that %s replaces", SLOW, async (words, off) => {
    const repo = await makeRepo([words]);
    expect(await makeAnswerer().answer(give(repo, "yes", words))).toStrictEqual(
      { kind: "saved", switchedOff: [off] },
    );
  });

  it("names a folder it can't use", SLOW, async () => {
    const repo = await makeRepo();
    expect(
      await makeAnswerer().answer({
        ...give(repo, "yes"),
        folder: dirname(repo.dir),
      }),
    ).toMatchObject({ kind: "failed", problem: "not-a-repo" });
  });
});
