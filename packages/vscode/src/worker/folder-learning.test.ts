import { join } from "node:path";
import { buildIndex, createGitRunner, findGit } from "@tulis/pena";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFolderIndexer } from "./folder-indexer.js";
import { createFolderLearning } from "./folder-learning.js";
import { createFolderTurns, type FolderTurns } from "./folder-turns.js";
import type { IndexOutcome } from "./messages.js";
import { openFolder } from "./open-folder.js";
import { createPageChecker } from "./page-checker.js";
import { openDiscovery } from "./pair-discovery.js";

/** Holds back the next index build, with the word groups it was given. */
const control = vi.hoisted(
  (): { hold: Promise<void> | undefined; held: number } => ({
    hold: undefined,
    held: 0,
  }),
);

vi.mock("@tulis/pena", async (importOriginal) => {
  const pena = await importOriginal<typeof import("@tulis/pena")>();
  return {
    ...pena,
    buildIndex: async (
      options: Parameters<typeof pena.buildIndex>[0],
    ): ReturnType<typeof pena.buildIndex> => {
      const { hold } = control;
      if (hold !== undefined) {
        control.hold = undefined;
        control.held += 1;
        await hold;
      }
      return pena.buildIndex(options);
    },
  };
});

function gate(): { until: Promise<void>; release: () => void } {
  let release = (): void => undefined;
  const until = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { until, release };
}

/** Lets everything that is already waiting run. */
async function settle(): Promise<void> {
  await new Promise((done) => setImmediate(done));
}

const INDEXED: IndexOutcome = {
  kind: "indexed",
  docs: 1,
  conventions: 0,
  ms: 1,
  tooFewDocs: undefined,
  shallow: false,
};
const FAILED: IndexOutcome = {
  kind: "failed",
  problem: "no-git",
  errorName: undefined,
};

/** Real turns, with an indexer and looks that the test ends. */
function makeLearning(outcome = INDEXED) {
  const events: string[] = [];
  const looks: (() => void)[] = [];
  const turns = createFolderTurns({ settled: () => Promise.resolve() });
  const learning = createFolderLearning({
    indexer: {
      index: (folder) => {
        events.push(`learn ${folder}`);
        return Promise.resolve(outcome);
      },
    },
    turns,
    discover: (folder) => {
      events.push(`look ${folder}`);
      const { until, release } = gate();
      looks.push(release);
      return Promise.resolve(() => until);
    },
  });
  const work = (folder: string): Promise<number> =>
    turns.run(folder, () => Promise.resolve(events.push(`work ${folder}`)));
  const end = async (look: number): Promise<void> => {
    looks[look]?.();
    await settle();
  };
  return { learning, events, work, end, turns };
}

describe("learning a folder", () => {
  it("gives the outcome, with the look already started", async () => {
    const { learning, events } = makeLearning();
    await expect(learning.learn("a")).resolves.toStrictEqual(INDEXED);
    expect(events).toEqual(["learn a", "look a"]);
  });

  it("looks for no pairs after a failure", async () => {
    const { learning, events } = makeLearning(FAILED);
    await expect(learning.learn("a")).resolves.toStrictEqual(FAILED);
    await learning.discovered("a");
    expect(events).toEqual(["learn a"]);
  });

  it("waits its turn, and later work waits for it", async () => {
    const { learning, events, turns, work } = makeLearning();
    const { until, release } = gate();
    void turns.run("a", () => until);
    const learned = learning.learn("a");
    const after = work("a");
    await settle();
    expect(events).toEqual([]);
    release();
    await Promise.all([learned, after]);
    expect(events).toEqual(["learn a", "look a", "work a"]);
  });

  it("keeps the folder's turn while the look is opened", async () => {
    const { until, release } = gate();
    const turns = createFolderTurns({ settled: () => Promise.resolve() });
    const learning = createFolderLearning({
      indexer: { index: () => Promise.resolve(INDEXED) },
      turns,
      discover: async () => {
        await until;
        return undefined;
      },
    });
    const learned = learning.learn("a");
    let ran = false;
    const work = turns.run("a", () => Promise.resolve((ran = true)));
    await settle();
    expect(ran).toBe(false);
    release();
    await Promise.all([learned, work]);
    expect(ran).toBe(true);
  });

  it("does not hold up the folder's work with the rest of its look", async () => {
    const { learning, events, work } = makeLearning();
    await learning.learn("a");
    await work("a");
    expect(events).toEqual(["learn a", "look a", "work a"]);
  });

  it("learns again only when the folder's own look has ended", async () => {
    const { learning, events, work, end } = makeLearning();
    await learning.learn("a");
    await learning.learn("b");
    const again = learning.learn("a");
    const after = work("a");
    await end(1);
    expect(events).toEqual(["learn a", "look a", "learn b", "look b"]);
    await end(0);
    await Promise.all([again, after]);
    expect(events.slice(4)).toEqual(["learn a", "look a", "work a"]);
  });

  it("tells when the last look has ended", async () => {
    const { learning, end } = makeLearning();
    await expect(learning.discovered("a")).resolves.toBeUndefined();
    await learning.learn("a");
    let ended = false;
    void learning.discovered("a").then(() => (ended = true));
    await settle();
    expect(ended).toBe(false);
    await end(0);
    expect(ended).toBe(true);
  });

  const fail = (): never => {
    throw new Error("words");
  };
  const rejects = () => Promise.reject(new Error("words"));
  it.each<[string, () => Promise<(() => Promise<void>) | undefined>]>([
    ["gives nothing more", () => Promise.resolve(undefined)],
    ["cannot be opened", rejects],
    ["throws while opening", fail],
    ["fails later", () => Promise.resolve(rejects)],
    ["throws later", () => Promise.resolve(fail)],
  ])("is learned when its look %s", async (_name, discover) => {
    const turns = createFolderTurns({ settled: () => Promise.resolve() });
    const learning = createFolderLearning({
      indexer: { index: () => Promise.resolve(INDEXED) },
      turns,
      discover,
    });
    await expect(learning.learn("a")).resolves.toStrictEqual(INDEXED);
    await expect(learning.discovered("a")).resolves.toBeUndefined();
    await expect(learning.learn("a")).resolves.toStrictEqual(INDEXED);
  });
});

// Each test builds a repo and learns it.
const SLOW = { timeout: 30_000 };
const DATE = new Date("2024-03-01T12:00:00Z");
const setup = { gitPath: undefined };
const repos: TestRepo[] = [];

afterEach(() => {
  control.hold = undefined;
  control.held = 0;
  for (const repo of repos.splice(0)) repo.cleanup();
});

const PAGE = "# Guide\n\nClick the **Save** button.\n\nCheck your email.\n";

async function makeRepo(): Promise<TestRepo> {
  const repo = await createTestRepo({ branch: "main" });
  repos.push(repo);
  const files: Record<string, string> = {};
  for (let n = 1; n <= 5; n += 1) {
    files[`docs/guide-${String(n)}.md`] = `${PAGE}\nPage ${String(n)}.\n`;
  }
  await repo.commit({ message: "docs", files, date: DATE });
  return repo;
}

/**
 * The worker's own parts. `build` runs before a look is opened, and the past
 * edits are read only once `edits` ends.
 */
function realParts({
  build = () => undefined,
  edits = Promise.resolve(),
}: { build?: () => void; edits?: Promise<void> } = {}) {
  const indexer = createFolderIndexer(setup);
  const turns = createFolderTurns(indexer);
  const ends: string[] = [];
  const learning = createFolderLearning({
    indexer,
    turns,
    discover: async (folder) => {
      build();
      const rest = await openDiscovery(setup, folder);
      return (
        rest &&
        (async () => {
          await edits;
          await rest();
          ends.push(folder);
        })
      );
    },
  });
  return { learning, turns, ends };
}

function checkGuide(repo: TestRepo, turns: FolderTurns): Promise<string> {
  return createPageChecker(setup, turns)
    .check({
      folder: repo.dir,
      file: join(repo.dir, "docs/guide-1.md"),
      text: PAGE,
      count: false,
      whole: false,
    })
    .then(({ kind }) => kind);
}

/** What `work` gave, or "waiting" when it has not ended in time. */
function within<T>(ms: number, work: Promise<T>): Promise<T | "waiting"> {
  return Promise.race([
    work,
    new Promise<"waiting">((done) => setTimeout(done, ms, "waiting")),
  ]);
}

async function untilHeld(): Promise<void> {
  await vi.waitFor(
    () => {
      expect(control.held).toBe(1);
    },
    { timeout: 10_000 },
  );
}

/** How many docs the next build has to analyse. */
async function analysedNext(repo: TestRepo): Promise<number> {
  const opened = await openFolder(setup, repo.dir);
  if (opened === undefined) throw new Error("Not a repo.");
  const { config, groups } = opened.repo;
  const runner = createGitRunner(await findGit(), repo.dir);
  return (await buildIndex({ runner, config, groups })).stats.analysed;
}

describe("learning a folder, with the real parts", () => {
  it("never waits for itself", SLOW, async () => {
    const repo = await makeRepo();
    const { learning, turns } = realParts();
    const outcomes = await Promise.all([
      learning.learn(repo.dir),
      learning.learn(repo.dir),
    ]);
    expect(outcomes.map(({ kind }) => kind)).toStrictEqual([
      "indexed",
      "indexed",
    ]);
    await turns.run(repo.dir, () => Promise.resolve());
    await learning.discovered(repo.dir);
  });

  it("starts no check while the look builds its index", SLOW, async () => {
    const repo = await makeRepo();
    const { until, release } = gate();
    const { learning, turns } = realParts({
      build: () => {
        control.hold = until;
      },
    });
    const learned = learning.learn(repo.dir);
    await untilHeld();
    const check = checkGuide(repo, turns);
    await expect(within(1_500, check)).resolves.toBe("waiting");
    release();
    await expect(check).resolves.toBe("checked");
    await learned;
    await learning.discovered(repo.dir);
  });

  it("answers a check while past edits are read", SLOW, async () => {
    const repo = await makeRepo();
    const { until, release } = gate();
    const { learning, turns, ends } = realParts({ edits: until });
    await learning.learn(repo.dir);
    await expect(within(10_000, checkGuide(repo, turns))).resolves.toBe(
      "checked",
    );
    expect(ends).toEqual([]);
    release();
    await learning.discovered(repo.dir);
  });

  it("keeps the new index when the groups change mid look", SLOW, async () => {
    const repo = await makeRepo();
    const { until, release } = gate();
    let looks = 0;
    const { learning } = realParts({
      build: () => {
        // Only the first look is slow: its build, with the old word groups.
        looks += 1;
        if (looks === 1) control.hold = until;
      },
    });
    const first = learning.learn(repo.dir);
    await untilHeld();
    repo.writeFile(
      ".tulis/variants.yaml",
      "version: 1\ngroups:\n  - id: mail\n    kind: synonym\n    variants: [email, mail]\n",
    );
    const again = learning.learn(repo.dir);
    // Long enough for a learning that does not wait to have ended.
    await within(1_500, again);
    release();
    await Promise.all([first, again]);
    await learning.discovered(repo.dir);
    expect(await analysedNext(repo)).toBe(0);
  });
});
