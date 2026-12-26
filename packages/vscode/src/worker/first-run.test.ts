// The first time a folder is learned, from the worker to the notice.
import { EventEmitter } from "node:events";
import { join } from "node:path";
import {
  buildHouseStyleReport,
  buildIndex,
  createGitRunner,
  findGit,
  loadTeamSetup,
  readCommitDate,
} from "@tulis/pena";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Uri } from "vscode";
import type { EngineWorker } from "../engine-host.js";
import { activate } from "../extension.js";
import {
  createMemento,
  informationMessages,
  reset,
  state,
  statusBarItems,
  type Disposable,
} from "../test-support/vscode.js";
import { parseReply, type EngineReply } from "./messages.js";

// The worker entry runs in this thread, with a port that stands for the thread.
const thread = vi.hoisted((): { port: unknown } => ({ port: null }));

vi.mock("node:worker_threads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:worker_threads")>()),
  workerData: { gitPath: undefined },
  get parentPort() {
    return thread.port;
  },
}));

let engine = new EventEmitter();
/** What the worker sent, as the extension reads it. */
const sent: EngineReply[] = [];
const port = Object.assign(new EventEmitter(), {
  postMessage(message: unknown): void {
    const reply = parseReply(message);
    if (reply !== undefined) sent.push(reply);
    engine.emit("message", structuredClone(message));
  },
});

function startWorker(): EngineWorker {
  const worker = new EventEmitter();
  engine = worker;
  return Object.assign(worker, {
    postMessage: (message: unknown) => {
      port.emit("message", structuredClone(message));
    },
    terminate: () => Promise.resolve(0),
  });
}

const WAIT = { timeout: 30_000 };

let repo: TestRepo;

beforeAll(async () => {
  thread.port = port;
  await import("./editor-worker.js");
  repo = await createTestRepo({ branch: "main" });
  const files: Record<string, string> = {};
  for (let number = 1; number <= 12; number += 1) {
    files[`docs/page-${String(number)}.md`] =
      `# Set up page ${String(number)}\n\nCheck your email first.\n\n1. Open the menu.\n2. Click **Save**.\n`;
  }
  await repo.commit({ message: "docs", files });
}, 60_000);

afterAll(async () => {
  // The look for word pairs goes on after the reply, and Windows can't delete a
  // repo that git still runs in. A request for the pairs is answered after it.
  const last = { kind: "pairs", id: 0, folder: repo.dir, page: undefined };
  port.emit("message", last);
  await vi.waitFor(() => {
    expect(sent.some(({ kind }) => kind === "pairs-reply")).toBe(true);
  }, WAIT);
  repo.cleanup();
}, 60_000);

/** What `tulis report` would count for the same repo. */
async function reportCounts() {
  const runner = createGitRunner(await findGit(), repo.dir);
  const { config, groups } = await loadTeamSetup(repo.dir);
  const index = await buildIndex({ runner, config, groups });
  const committedAt = await readCommitDate(runner, index.prod.commit);
  return buildHouseStyleReport(index, config, committedAt, groups);
}

/** Opens a window on the repo and waits for it to be learned. */
async function openWindow(
  memory: ReturnType<typeof createMemento>,
): Promise<{ replies: EngineReply[]; close: () => void }> {
  reset();
  sent.length = 0;
  state.folders = [{ name: "repo", uri: Uri.file(repo.dir) }];
  // Listed, but with no path to give. Without one Tulis waits for it.
  state.extension = {
    isActive: true,
    exports: undefined,
    activate: () => Promise.resolve(undefined),
  };
  const subscriptions: Disposable[] = [];
  activate(
    {
      subscriptions,
      extension: { packageJSON: { version: "1.0.0" } },
      extensionUri: Uri.file(join(repo.dir, "installed")),
      workspaceState: memory,
    },
    startWorker,
  );
  await vi.waitFor(() => {
    expect(sent.some(({ kind }) => kind === "index-reply")).toBe(true);
  }, WAIT);
  await new Promise((done) => setImmediate(done));
  return {
    replies: [...sent],
    close: () => {
      for (const subscription of subscriptions) subscription.dispose();
    },
  };
}

describe("the first run", { timeout: 60_000 }, () => {
  const memory = createMemento();

  it("counts the docs, then says once what was learned", async () => {
    const first = await openWindow(memory);
    const notices = informationMessages.map(({ message }) => message);
    first.close();
    const [start] = first.replies;
    expect(start).toEqual({
      kind: "index-progress",
      id: 1,
      done: 0,
      total: 12,
    });
    expect(first.replies.at(-2)).toEqual({
      kind: "index-progress",
      id: 1,
      done: 12,
      total: 12,
    });
    const report = await reportCounts();
    expect(report.conventionCount).toBeGreaterThan(1);
    expect(first.replies.at(-1)).toMatchObject({
      kind: "index-reply",
      outcome: {
        docs: report.totals.analysedDocs,
        conventions: report.conventionCount,
      },
    });
    expect(notices).toEqual([
      `Tulis learned ${String(report.conventionCount)} conventions from 12 docs.`,
    ]);
  });

  it("sends no progress and no notice on the next start", async () => {
    const second = await openWindow(memory);
    second.close();
    expect(second.replies.map(({ kind }) => kind)).toEqual(["index-reply"]);
    expect(informationMessages).toEqual([]);
    // With no page open and no numbers, the status bar never had anything.
    expect(statusBarItems).toEqual([]);
  });
});
