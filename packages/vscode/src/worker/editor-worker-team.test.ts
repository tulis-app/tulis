// Dismiss and the word pairs from end to end: the extension with a stand-in
// VS Code, the worker's own code in this thread, and a real repo.
import { EventEmitter } from "node:events";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { Uri } from "vscode";
import type { EngineWorker } from "../engine-host.js";
import { activate } from "../extension.js";
import { NOTICE_KEY } from "../learned-notice.js";
import { parseToPanel, type ToPanel } from "../panel/panel-messages.js";
import {
  createMemento,
  changeFolders,
  createWebviewView,
  executed,
  informationMessages,
  moveCursor,
  openPage,
  registered,
  reset,
  showPages,
  state,
  webviewProviders,
  type Disposable,
  type FakeEditor,
  type WebviewViewRecord,
} from "../test-support/vscode.js";
import { parseReply, parseRequest, type EngineRequest } from "./messages.js";

const thread = vi.hoisted((): { port: unknown } => ({ port: null }));

vi.mock("node:worker_threads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:worker_threads")>()),
  workerData: { gitPath: undefined },
  get parentPort() {
    return thread.port;
  },
}));

// Each test reads a repo through git, and the first also learns from its docs.
const SLOW = { timeout: 60_000 };
const WAIT = { timeout: 50_000, interval: 25 };

/** What the worker posts replies to, and the requests it was sent. */
let engine = new EventEmitter();
const port = Object.assign(new EventEmitter(), {
  postMessage(reply: unknown): void {
    // Progress leaves its request open.
    if (parseReply(reply)?.kind !== "index-progress") unanswered -= 1;
    engine.emit("message", structuredClone(reply));
  },
});
const requests: EngineRequest[] = [];
let unanswered = 0;

function allAnswered(): Promise<void> {
  return vi.waitFor(() => {
    expect(unanswered).toBe(0);
  }, WAIT);
}

function startWorker(): EngineWorker {
  const worker = new EventEmitter();
  engine = worker;
  return Object.assign(worker, {
    postMessage(message: unknown): void {
      const request = parseRequest(message);
      if (request !== undefined) requests.push(request);
      unanswered += 1;
      port.emit("message", structuredClone(message));
    },
    terminate: () => Promise.resolve(0),
  });
}

/** Docs that write "email", and use both "press" and "tap" alike. */
function docs(): Record<string, string> {
  // On two pages, because a sentence on one page only is no habit.
  const words =
    "# Set up the words\n\nPress the big round button.\n\nTap the big round button.\n\nPress the small side handle.\n\nTap the small side handle.\n";
  const files: Record<string, string> = {
    "docs/words-1.md": words,
    "docs/words-2.md": words,
  };
  for (let number = 1; number <= 9; number += 1) {
    const word = number === 1 ? "e-mail" : "email";
    files[`docs/page-${String(number)}.md`] =
      `# Set up page ${String(number)}\n\nCheck your ${word} first.\n\n1. Open the menu.\n2. Click the button.\n`;
  }
  return files;
}

const DRAFT =
  "# Set up the draft\n\nCheck your e-mail first.\n\nThen open your e-mail.\n\n1. Open the menu.\n2. Click the button\n\nPress the big round button.\n";

// One repo for all tests, because learning from new docs takes the longest.
let repo: TestRepo;
let subscriptions: Disposable[];

beforeAll(async () => {
  thread.port = port;
  await import("./editor-worker.js");
  repo = await createTestRepo({ branch: "main" });
  await repo.commit({ message: "docs", files: docs() });
  await repo.git(["config", "user.name", "Sam Lee"]);
  repo.writeFile("docs/draft.md", DRAFT);
}, 60_000);

afterAll(() => {
  repo.cleanup();
});

beforeEach(() => {
  reset();
  requests.length = 0;
  state.folders = [{ name: "repo", uri: Uri.file(repo.dir) }];
  // Listed, but with no path to give. Without one Tulis waits for it.
  state.extension = {
    isActive: true,
    exports: undefined,
    activate: () => Promise.resolve(undefined),
  };
  subscriptions = [];
});

afterEach(async () => {
  vi.useRealTimers();
  for (const subscription of subscriptions) subscription.dispose();
  // Work that still runs would read or write the next test's files, and Windows
  // can't delete a repo that git still runs in. Counting and the look for word
  // pairs give no reply, but a request for the pairs is answered after both.
  await allAnswered();
  unanswered += 1;
  const last = { kind: "pairs", id: 0, folder: repo.dir, page: undefined };
  port.emit("message", last);
  await allAnswered();
  rmSync(join(repo.dir, ".tulis"), { recursive: true, force: true });
}, 60_000);

function start(): void {
  activate(
    {
      subscriptions,
      extension: { packageJSON: { version: "1.0.0" } },
      extensionUri: Uri.file(join(repo.dir, "installed")),
      // The first notice is not what these tests are about.
      workspaceState: createMemento(
        new Map([[NOTICE_KEY, [Uri.file(repo.dir).toString()]]]),
      ),
    },
    startWorker,
  );
}

function run(id: string, ...args: unknown[]): unknown {
  const command = registered.find((found) => found.id === id);
  return command?.run(...args);
}

function isViewProvider(value: unknown): value is {
  resolveWebviewView(view: unknown, context: unknown, token: unknown): void;
} {
  return (
    typeof value === "object" && value !== null && "resolveWebviewView" in value
  );
}

function openPanel(): WebviewViewRecord {
  const provider = webviewProviders.at(-1)?.provider;
  if (!isViewProvider(provider)) throw new Error("No view provider.");
  const record = createWebviewView();
  provider.resolveWebviewView(record.view, {}, {});
  record.receive({ kind: "ready" });
  return record;
}

/** The newest message of a kind, as the panel's page reads it. */
function newest<Kind extends ToPanel["kind"]>(
  record: WebviewViewRecord,
  kind: Kind,
): Extract<ToPanel, { kind: Kind }> | undefined {
  return record.posted
    .map((message) => parseToPanel(message))
    .findLast(
      (message): message is Extract<ToPanel, { kind: Kind }> =>
        message?.kind === kind,
    );
}

/** A checked draft with the panel open. */
async function validated(): Promise<{
  editor: FakeEditor;
  record: WebviewViewRecord;
  path: string;
}> {
  start();
  const path = join(repo.dir, "docs/draft.md");
  const [editor] = showPages(openPage(DRAFT, path));
  if (editor === undefined) throw new Error("No editor.");
  const record = openPanel();
  await run("tulis.validate");
  return { editor, record, path };
}

/** The words each listed flag says were written. */
function written(record: WebviewViewRecord): string[] {
  return (newest(record, "flags")?.flags ?? []).map(
    ({ rows }) => rows[0]?.text ?? "",
  );
}

function told(): string[] {
  return informationMessages.map(({ message }) => message);
}

function savedDecisions(): string {
  const folder = join(repo.dir, ".tulis/decisions");
  if (!existsSync(folder)) return "";
  return readdirSync(folder)
    .map((name) => readFileSync(join(folder, name), "utf8"))
    .join("\n");
}

const variants = () => join(repo.dir, ".tulis/variants.yaml");

describe("Dismiss, from the panel to the writer's file", () => {
  it("saves it and takes the kind off the page for good", SLOW, async () => {
    const { editor, record, path } = await validated();
    await vi.waitFor(() => {
      expect(written(record)).toContain('"e-mail"');
    }, WAIT);
    const before = written(record);
    const emails = before.filter((words) => words === '"e-mail"').length;
    expect(emails).toBe(2);

    moveCursor(editor, 2, 13);
    await vi.waitFor(() => {
      expect(newest(record, "evidence")?.evidence.dismiss).toBe("Dismiss");
    }, WAIT);
    const open = newest(record, "evidence");
    record.receive({ kind: "dismiss", list: open?.list, index: open?.index });

    await vi.waitFor(() => {
      expect(told()).toContain(
        "Dismissed 2 flags (team: 1 of 5). Commit .tulis/decisions to share.",
      );
      expect(written(record)).toEqual(
        before.filter((words) => words !== '"e-mail"'),
      );
    }, WAIT);
    expect(newest(record, "flags")?.summary).toMatch(
      new RegExp(`^${String(before.length - emails)} flags? `),
    );
    expect(record.view.badge?.value).toBe(before.length - emails);
    expect(savedDecisions()).toContain("term.");

    // A check after a fix finds them again, and they stay hidden.
    const checks = () =>
      requests.filter((request) => request.kind === "check").length;
    const sent = checks();
    await run("tulis.recheckAfterFix", Uri.file(path).toString());
    expect(checks()).toBe(sent + 1);
    await new Promise((done) => setTimeout(done, 100));
    expect(written(record)).not.toContain('"e-mail"');
    expect(executed).toEqual([]);
  });
});

describe("a question about two words, from the panel to the team file", () => {
  async function asked() {
    const found = await validated();
    await vi.waitFor(() => {
      expect(newest(found.record, "pairs")?.pairs.question.pair).toBe(0);
    }, WAIT);
    const pairs = newest(found.record, "pairs")?.pairs;
    expect(pairs?.pairs.map(({ words }) => words)).toEqual(["press, tap"]);
    return { ...found, set: pairs?.set };
  }

  it("saves a yes, then learns and checks again quietly", SLOW, async () => {
    const { record, set } = await asked();
    requests.length = 0;
    // So that the pause before the summary takes no time.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    record.receive({ kind: "answer", set, pair: 0, answer: "yes" });
    await vi.waitFor(() => {
      expect(newest(record, "pairs")?.pairs.pairs).toEqual([]);
    }, WAIT);
    await allAnswered();
    expect(told()).toEqual([]);
    await vi.advanceTimersByTimeAsync(3_000);
    await vi.waitFor(() => {
      expect(told()).toEqual([
        "1 word pair added. Commit .tulis/variants.yaml to share. Reading your docs again.",
      ]);
      expect(requests.filter((request) => request.kind === "check")).toEqual([
        expect.objectContaining({ count: false, whole: false }),
      ]);
    }, WAIT);
    // The folder is learned with the new pair, which is not asked about again.
    await allAnswered();
    await vi.advanceTimersByTimeAsync(3_000);
    await allAnswered();
    expect(requests.filter(({ kind }) => kind === "index")).toHaveLength(1);
    expect(requests.filter(({ kind }) => kind === "check")).toHaveLength(1);
    expect(newest(record, "pairs")?.pairs.pairs).toEqual([]);
    expect(readFileSync(variants(), "utf8")).toContain("press");
  });

  it("changes no file for Not now", SLOW, async () => {
    const { record, set } = await asked();
    record.receive({ kind: "answer", set, pair: 0, answer: "later" });
    await vi.waitFor(() => {
      expect(newest(record, "pairs")?.pairs.question.pair).toBeUndefined();
    }, WAIT);
    expect(newest(record, "pairs")?.pairs.pairs).toHaveLength(1);
    expect(existsSync(variants())).toBe(false);
    expect(told()).toEqual([]);
  });

  it("does nothing for an old set or a place outside", SLOW, async () => {
    const { record, set = 0 } = await asked();
    requests.length = 0;
    record.receive({ kind: "answer", set: set - 1, pair: 0, answer: "yes" });
    record.receive({ kind: "answer", set, pair: 1, answer: "yes" });
    await new Promise((done) => setTimeout(done, 50));
    expect(requests).toEqual([]);
    expect(existsSync(variants())).toBe(false);
  });
});

describe("a folder learned after the panel opened", () => {
  it("has its list appear by itself", SLOW, async () => {
    // As if never learned, so that the first search finds no pairs yet.
    rmSync(join(repo.dir, ".git", "tulis"), { recursive: true, force: true });
    const opened = state.folders ?? [];
    state.folders = [];
    start();
    const record = openPanel();
    const [added] = opened;
    if (added === undefined) throw new Error("No folder.");
    changeFolders({ added: [added] });
    await vi.waitFor(() => {
      expect(newest(record, "pairs")?.pairs.pairs).toHaveLength(1);
    }, WAIT);
  });
});
