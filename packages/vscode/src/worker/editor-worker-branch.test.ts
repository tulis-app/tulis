// Choose Branch from end to end: the extension with a stand-in VS Code, the
// worker's own code in this thread, and a repo whose only branch is "master".
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Uri } from "vscode";
import type { EngineWorker } from "../engine-host.js";
import { activate } from "../extension.js";
import {
  createMemento,
  informationMessages,
  openPage,
  quickPicks,
  registered,
  reset,
  showPages,
  state,
  type Disposable,
} from "../test-support/vscode.js";
import { parseReply } from "./messages.js";

const thread = vi.hoisted((): { port: unknown } => ({ port: null }));

vi.mock("node:worker_threads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:worker_threads")>()),
  workerData: { gitPath: undefined },
  get parentPort() {
    return thread.port;
  },
}));

const WAIT = { timeout: 50_000, interval: 25 };

let engine = new EventEmitter();
let unanswered = 0;
const port = Object.assign(new EventEmitter(), {
  postMessage(reply: unknown): void {
    if (parseReply(reply)?.kind !== "index-progress") unanswered -= 1;
    engine.emit("message", structuredClone(reply));
  },
});

function startWorker(): EngineWorker {
  const worker = new EventEmitter();
  engine = worker;
  return Object.assign(worker, {
    postMessage(message: unknown): void {
      unanswered += 1;
      port.emit("message", structuredClone(message));
    },
    terminate: () => Promise.resolve(0),
  });
}

const allAnswered = () =>
  vi.waitFor(() => {
    expect(unanswered).toBe(0);
  }, WAIT);

let repo: TestRepo;
const subscriptions: Disposable[] = [];

beforeAll(async () => {
  thread.port = port;
  await import("./editor-worker.js");
  repo = await createTestRepo({ branch: "master" });
  const files: Record<string, string> = {};
  for (let number = 1; number <= 5; number += 1) {
    files[`docs/${String(number)}.md`] = "# A page\n\nOpen the window.\n";
  }
  await repo.commit({ message: "docs", files });
  repo.writeFile("docs/draft.md", "# Draft\n");
}, 60_000);

afterAll(async () => {
  for (const subscription of subscriptions) subscription.dispose();
  // The look for word pairs and the counting give no reply, but a request for
  // the pairs is answered after both.
  await allAnswered();
  unanswered += 1;
  port.emit("message", {
    kind: "pairs",
    id: 0,
    folder: repo.dir,
    page: undefined,
  });
  await allAnswered();
  repo.cleanup();
}, 60_000);

describe("Choose Branch", () => {
  it("sets the branch and checks the page", { timeout: 60_000 }, async () => {
    reset();
    state.folders = [{ name: "repo", uri: Uri.file(repo.dir) }];
    state.extension = {
      isActive: true,
      exports: undefined,
      activate: () => Promise.resolve(undefined),
    };
    state.answer = "Choose Branch";
    state.pick = 0;
    activate(
      {
        subscriptions,
        extension: { packageJSON: { version: "1.0.0" } },
        extensionUri: Uri.file(join(repo.dir, "installed")),
        workspaceState: createMemento(),
      },
      startWorker,
    );
    showPages(openPage("# Draft\n", join(repo.dir, "docs/draft.md")));
    const validate = registered.find(({ id }) => id === "tulis.validate");
    await validate?.run();

    await vi.waitFor(() => {
      expect(informationMessages.map(({ message }) => message)).toContain(
        "Main branch set to master. Commit .tulis/config.yaml to share.",
      );
    }, WAIT);
    await allAnswered();
    expect(informationMessages.map(({ message }) => message)).toContain(
      "Not checked: can't find the main branch (tried origin/main and main).",
    );
    expect(quickPicks[0]?.items.map(({ label }) => label)).toEqual(["master"]);
    expect(
      readFileSync(join(repo.dir, ".tulis", "config.yaml"), "utf8"),
    ).toContain("prodBranch: master\n");
    // The page was checked again, and has no complaint left to make.
    expect(
      informationMessages.filter(({ message }) =>
        message.startsWith("Not checked"),
      ),
    ).toHaveLength(1);
  });
});
