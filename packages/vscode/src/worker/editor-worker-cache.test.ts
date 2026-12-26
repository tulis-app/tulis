// Clearing and rebuilding a folder's cache, with the worker's own code in this
// thread and real repos.
import { EventEmitter } from "node:events";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { parseReply, type EngineReply } from "./messages.js";

type Step = "learn" | "history" | "check";

/** Holds a step back, and says which steps have been reached. */
const control = vi.hoisted(
  (): {
    holds: Map<Step, { until: Promise<void>; folder?: string }>;
    reached: Step[];
    port: unknown;
  } => ({ holds: new Map(), reached: [], port: null }),
);

vi.mock("node:worker_threads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:worker_threads")>()),
  workerData: { gitPath: undefined },
  get parentPort() {
    return control.port;
  },
}));

vi.mock("@tulis/pena", async (importOriginal) => {
  const pena = await importOriginal<typeof import("@tulis/pena")>();
  const pass = async (step: Step): Promise<void> => {
    control.reached.push(step);
    await control.holds.get(step)?.until;
  };
  return {
    ...pena,
    buildIndex: async (
      options: Parameters<typeof pena.buildIndex>[0],
    ): ReturnType<typeof pena.buildIndex> => {
      await pass("learn");
      return pena.buildIndex(options);
    },
    openPageCheckSession: async (
      ...args: Parameters<typeof pena.openPageCheckSession>
    ): ReturnType<typeof pena.openPageCheckSession> => {
      await pass("check");
      return pena.openPageCheckSession(...args);
    },
    runHistoryPass: async (
      options: Parameters<typeof pena.runHistoryPass>[0],
    ): ReturnType<typeof pena.runHistoryPass> => {
      await pass("history");
      return pena.runHistoryPass(options);
    },
  };
});

const SLOW = { timeout: 60_000 };
const WAIT = { timeout: 30_000, interval: 10 };

const replies = new Map<number, EngineReply>();
const port = Object.assign(new EventEmitter(), {
  postMessage(value: unknown): void {
    const reply = parseReply(value);
    if (reply === undefined) throw new Error("A reply that can't be read.");
    if (reply.kind !== "index-progress") replies.set(reply.id, reply);
  },
});

let lastId = 0;

/** Sends a request and gives its number. */
function send(kind: string, folder: string, more: object = {}): number {
  lastId += 1;
  port.emit("message", { kind, id: lastId, folder, ...more });
  return lastId;
}

async function outcomeOf(id: number): Promise<unknown> {
  await vi.waitFor(() => {
    expect(replies.has(id)).toBe(true);
  }, WAIT);
  const reply = replies.get(id);
  return reply !== undefined && "outcome" in reply ? reply.outcome : reply;
}

const ask = (kind: string, folder: string, more: object = {}) =>
  outcomeOf(send(kind, folder, more));

const check = (folder: string) =>
  send("check", folder, {
    file: join(folder, "new.md"),
    text: "# New page\n\nOpen the window.\n",
    count: true,
    whole: false,
  });

const releases: (() => void)[] = [];

function hold(step: Step): () => void {
  let release = (): void => undefined;
  const until = new Promise<void>((resolve) => {
    release = resolve;
  });
  control.holds.set(step, { until });
  releases.push(release);
  return () => {
    control.holds.delete(step);
    release();
  };
}

const reached = (step: Step) =>
  vi.waitFor(() => {
    expect(control.reached).toContain(step);
  }, WAIT);

/** Long enough for work that did not have to wait to be done. */
const pause = () => new Promise((done) => setTimeout(done, 300));

const repos: TestRepo[] = [];
const folders: string[] = [];

async function newRepo(): Promise<TestRepo> {
  const repo = await createTestRepo({ branch: "main" });
  repos.push(repo);
  const files: Record<string, string> = {};
  for (let number = 1; number <= 6; number += 1) {
    files[`docs/${String(number)}.md`] = "# A page\n\nOpen the window.\n";
  }
  await repo.commit({ message: "docs", files });
  repo.writeFile("new.md", "# Saved\n");
  folders.push(repo.dir);
  return repo;
}

const saved = (repo: TestRepo, ...parts: string[]) =>
  join(repo.dir, ".git", "tulis", ...parts);
const cleared = (had: boolean) => ({ kind: "cleared", had });
const learned = { kind: "indexed", docs: 6 };

beforeAll(async () => {
  control.port = port;
  await import("./editor-worker.js");
}, 60_000);

beforeEach(() => {
  control.reached.length = 0;
});

afterEach(async () => {
  for (const release of releases.splice(0)) release();
  control.holds.clear();
  // Answered only after the counting and the looks for word pairs.
  for (const folder of folders.splice(0)) {
    await ask("pairs", folder);
    await ask("clear", folder);
  }
  for (const repo of repos.splice(0)) repo.cleanup();
}, 60_000);

describe("clearing a folder's cache", SLOW, () => {
  it("says when there is none", async () => {
    const repo = await newRepo();
    expect(await ask("clear", repo.dir)).toEqual(cleared(false));
  });

  it("deletes the cache, and keeps the stats and the team files", async () => {
    const repo = await newRepo();
    repo.writeFile(".tulis/variants.yaml", "version: 1\n");
    await ask("index", repo.dir);
    await outcomeOf(check(repo.dir));
    await ask("pairs", repo.dir);
    const stats = readFileSync(saved(repo, "stats.json"));
    expect(await ask("clear", repo.dir)).toEqual(cleared(true));
    expect(existsSync(saved(repo, "cache"))).toBe(false);
    expect(readFileSync(saved(repo, "stats.json"))).toEqual(stats);
    expect(
      readFileSync(join(repo.dir, ".tulis", "variants.yaml"), "utf8"),
    ).toBe("version: 1\n");
  });

  it("works with a broken team file", async () => {
    const repo = await newRepo();
    await ask("index", repo.dir);
    await ask("pairs", repo.dir);
    repo.writeFile(".tulis/config.yaml", "version: [\n");
    expect(await ask("clear", repo.dir)).toEqual(cleared(true));
    rmSync(join(repo.dir, ".tulis"), { recursive: true });
  });

  it("refuses a link where the cache should be", async () => {
    const repo = await newRepo();
    const outside = join(dirname(repo.dir), "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "keep");
    mkdirSync(saved(repo), { recursive: true });
    symlinkSync(outside, saved(repo, "cache"), "junction");
    expect(await ask("clear", repo.dir)).toEqual({
      kind: "failed",
      problem: "other",
      errorName: "CacheError",
    });
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep");
    rmSync(saved(repo, "cache"), { recursive: true });
  });

  it("waits for a learning, so nothing is saved after it", async () => {
    const repo = await newRepo();
    const release = hold("learn");
    const indexing = send("index", repo.dir);
    await reached("learn");
    const clearing = send("clear", repo.dir);
    await pause();
    expect(replies.has(clearing)).toBe(false);
    release();
    expect(await outcomeOf(indexing)).toMatchObject(learned);
    expect(await outcomeOf(clearing)).toEqual(cleared(true));
    expect(existsSync(saved(repo, "cache"))).toBe(false);
  });

  it("waits for a check, which gets its answer", async () => {
    const repo = await newRepo();
    await ask("index", repo.dir);
    await ask("pairs", repo.dir);
    const release = hold("check");
    const checking = check(repo.dir);
    await reached("check");
    const clearing = send("clear", repo.dir);
    await pause();
    expect(replies.has(clearing)).toBe(false);
    release();
    expect(await outcomeOf(checking)).toMatchObject({ kind: "checked" });
    expect(await outcomeOf(clearing)).toEqual(cleared(true));
  });

  it("waits for the look for word pairs", async () => {
    const repo = await newRepo();
    const release = hold("history");
    await ask("index", repo.dir);
    await reached("history");
    const clearing = send("clear", repo.dir);
    await pause();
    expect(replies.has(clearing)).toBe(false);
    release();
    expect(await outcomeOf(clearing)).toEqual(cleared(true));
    expect(existsSync(saved(repo, "cache"))).toBe(false);
    expect(existsSync(saved(repo, "pending.json"))).toBe(false);
  });

  it("waits for another folder of the same repo", async () => {
    const repo = await newRepo();
    const docs = join(repo.dir, "docs");
    const release = hold("learn");
    const indexing = send("index", repo.dir);
    await reached("learn");
    const clearing = send("clear", docs);
    // Asked for after the clear, so it learns once the cache is gone.
    const again = send("index", docs);
    await pause();
    expect(replies.has(clearing)).toBe(false);
    release();
    expect(await outcomeOf(indexing)).toMatchObject(learned);
    expect(await outcomeOf(clearing)).toEqual(cleared(true));
    expect(await outcomeOf(again)).toMatchObject(learned);
    folders.push(docs);
  });

  it("then learns everything again for a rebuild", async () => {
    const repo = await newRepo();
    await ask("index", repo.dir);
    await ask("pairs", repo.dir);
    const clearing = send("clear", repo.dir);
    const indexing = send("index", repo.dir);
    expect(await outcomeOf(clearing)).toEqual(cleared(true));
    expect(await outcomeOf(indexing)).toMatchObject(learned);
    expect(existsSync(saved(repo, "cache"))).toBe(true);
  });

  it("refuses a link where the saved folder should be", async () => {
    const repo = await newRepo();
    const outside = join(dirname(repo.dir), "outside");
    mkdirSync(join(outside, "cache"), { recursive: true });
    writeFileSync(join(outside, "cache", "keep.txt"), "keep");
    writeFileSync(join(outside, "stats.json"), "keep");
    symlinkSync(outside, saved(repo), "junction");
    expect(await ask("clear", repo.dir)).toMatchObject({
      kind: "failed",
      errorName: "CacheError",
    });
    expect(readFileSync(join(outside, "cache", "keep.txt"), "utf8")).toBe(
      "keep",
    );
    expect(readFileSync(join(outside, "stats.json"), "utf8")).toBe("keep");
    rmSync(saved(repo), { recursive: true });
  });

  it("waits for a check in another folder of the same repo", async () => {
    const repo = await newRepo();
    const docs = join(repo.dir, "docs");
    folders.push(docs);
    await ask("index", repo.dir);
    await ask("pairs", repo.dir);
    const release = hold("check");
    const checking = send("check", docs, {
      file: join(docs, "1.md"),
      text: "# A page\n\nOpen the window.\n",
      count: false,
      whole: false,
    });
    await reached("check");
    const clearing = send("clear", repo.dir);
    await pause();
    expect(replies.has(clearing)).toBe(false);
    release();
    expect(await outcomeOf(checking)).toMatchObject({ kind: "checked" });
    expect(await outcomeOf(clearing)).toEqual(cleared(true));
  });

  it("gives every request its answer, in any mix", async () => {
    const repo = await newRepo();
    const docs = join(repo.dir, "docs");
    const other = await newRepo();
    folders.push(docs);
    const kinds = "index clear check pairs";
    const sent: { kind: string; id: number }[] = [];
    for (const folder of [repo.dir, docs, other.dir]) {
      for (const kind of kinds.split(" ")) {
        // Each page is on disk, in the folder it is asked for.
        const file = join(folder, folder === docs ? "1.md" : "new.md");
        const text = "# A page\n\nOpen the window.\n";
        const more =
          kind === "check"
            ? { file, text, count: false, whole: false }
            : kind === "pairs"
              ? { page: undefined }
              : {};
        sent.push({ kind, id: send(kind, folder, more) });
      }
    }
    for (const { kind, id } of sent) {
      const outcome = await outcomeOf(id);
      if (kind === "index") expect(outcome).toMatchObject(learned);
      else if (kind === "check") {
        expect(outcome).toMatchObject({ kind: "checked" });
      } else expect(outcome).not.toMatchObject({ kind: "failed" });
    }
  });
});

describe("checking the whole page", SLOW, () => {
  it("looks at every line, also those that were not changed", async () => {
    const repo = await newRepo();
    await repo.git(["checkout", "-b", "work"]);
    const file = join(repo.dir, "docs", "1.md");
    const text = "# A page\n\nOpen the window.\n\nOne more line.\n";
    const request = { file, text, count: false };
    expect(
      await ask("check", repo.dir, { ...request, whole: false }),
    ).toMatchObject({ kind: "checked", lines: "changed" });
    expect(
      await ask("check", repo.dir, { ...request, whole: true }),
    ).toMatchObject({ kind: "checked", lines: "all", notes: [] });
  });
});
