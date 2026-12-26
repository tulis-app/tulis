// Reviewing all fixes together with everything else that can go on at the same
// time: the extension with a stand-in VS Code, the worker's own code in this
// thread, and real repos.
import { EventEmitter } from "node:events";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { readStats, type LocalStats } from "@tulis/pena";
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
  changeFolders,
  commands,
  createMemento,
  createWebviewView,
  errorMessages,
  informationMessages,
  moveCursor,
  openPage,
  previews,
  registered,
  reset,
  showPages,
  state,
  statusBarItems,
  webviewProviders,
  type Disposable,
  type FakeDocument,
  type Preview,
  type WebviewViewRecord,
} from "../test-support/vscode.js";
import {
  parseReply,
  parseRequest,
  type EngineReply,
  type EngineRequest,
} from "./messages.js";

const thread = vi.hoisted((): { port: unknown } => ({ port: null }));

vi.mock("node:worker_threads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:worker_threads")>()),
  workerData: { gitPath: undefined },
  get parentPort() {
    return thread.port;
  },
}));

const SLOW = { timeout: 60_000 };
const WAIT = { timeout: 50_000, interval: 25 };

let engine = new EventEmitter();
const requests: EngineRequest[] = [];
let unanswered = 0;
/** Replies of this kind wait until they are let go. */
let holding: EngineReply["kind"] | undefined;
const held: (() => void)[] = [];

const port = Object.assign(new EventEmitter(), {
  postMessage(message: unknown): void {
    const kind = parseReply(message)?.kind;
    if (kind !== "index-progress") unanswered -= 1;
    const to = engine;
    const give = (): void => {
      to.emit("message", structuredClone(message));
    };
    if (kind !== undefined && kind === holding) held.push(give);
    else give();
  },
});

function letGo(): void {
  holding = undefined;
  for (const give of held.splice(0)) give();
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

function allAnswered(): Promise<void> {
  return vi.waitFor(() => {
    expect(unanswered).toBe(0);
  }, WAIT);
}

/** Docs with one common sentence, and two words that are used alike. */
function docs(): Record<string, string> {
  const words =
    "# Set up the words\n\nPress the big round button.\n\nTap the big round button.\n\nPress the small side handle.\n\nTap the small side handle.\n";
  const files: Record<string, string> = {
    "docs/words-1.md": words,
    "docs/words-2.md": words,
  };
  for (let number = 1; number <= 8; number += 1) {
    files[`docs/page-${String(number)}.md`] =
      `# Set up page ${String(number)}\n\nTo begin, log in to the SAP portal.\n\nCheck your email first.\n`;
  }
  return files;
}

const DRAFT =
  "# Set up\n\nlogin to the SAP portal to begin.\n\nCheck your e-mail first.\n\nPress the big round button.\n";
const FIXED =
  "# Set up\n\nTo begin, log in to the SAP portal.\n\nCheck your email first.\n\nPress the big round button.\n";

let one: TestRepo;
let two: TestRepo;
let subscriptions: Disposable[];

beforeAll(async () => {
  thread.port = port;
  await import("./editor-worker.js");
  one = await createTestRepo({ branch: "main" });
  two = await createTestRepo({ branch: "main" });
  for (const repo of [one, two]) {
    await repo.commit({ message: "docs", files: docs() });
    await repo.git(["config", "user.name", "Sam Lee"]);
    repo.writeFile("docs/draft.md", DRAFT);
  }
}, 60_000);

afterAll(() => {
  one.cleanup();
  two.cleanup();
});

const folderOf = (repo: TestRepo, name = "repo") => ({
  name,
  uri: Uri.file(repo.dir),
});

beforeEach(() => {
  reset();
  requests.length = 0;
  state.folders = [folderOf(one)];
  // Listed, but with no path to give. Without one Tulis waits for it.
  state.extension = {
    isActive: true,
    exports: undefined,
    activate: () => Promise.resolve(undefined),
  };
  subscriptions = [];
  // As VS Code does, runs the command that was registered.
  vi.spyOn(commands, "executeCommand").mockImplementation(
    async (id, ...args) => {
      await run(id, ...args);
      return undefined;
    },
  );
});

afterEach(async () => {
  vi.useRealTimers();
  letGo();
  for (const subscription of subscriptions) subscription.dispose();
  // Counting gives no reply, but a request for the pairs is answered after it.
  for (const repo of [one, two]) {
    await allAnswered();
    unanswered += 1;
    const last = { kind: "pairs", id: 0, folder: repo.dir, page: undefined };
    port.emit("message", last);
    await allAnswered();
    rmSync(join(repo.dir, ".tulis"), { recursive: true, force: true });
    rmSync(join(repo.dir, ".git/tulis/stats.json"), { force: true });
  }
  vi.restoreAllMocks();
}, 60_000);

function start(memory?: ReturnType<typeof createMemento>): void {
  const told = [one, two].map(({ dir }) => Uri.file(dir).toString());
  activate(
    {
      subscriptions,
      extension: { packageJSON: { version: "1.0.0" } },
      extensionUri: Uri.file(join(one.dir, "installed")),
      workspaceState: memory ?? createMemento(new Map([[NOTICE_KEY, told]])),
    },
    startWorker,
  );
}

function run(id: string, ...args: unknown[]): unknown {
  return registered.find((found) => found.id === id)?.run(...args);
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

const draftIn = (repo: TestRepo): FakeDocument =>
  openPage(DRAFT, join(repo.dir, "docs/draft.md"));

/** A checked draft, with the panel open. */
async function validated() {
  start();
  const page = draftIn(one);
  const [editor] = showPages(page);
  if (editor === undefined) throw new Error("No editor.");
  const record = openPanel();
  await run("tulis.validate");
  await button(record, 2);
  return { page, editor, record };
}

/** Waits for the button that offers this many fixes. */
function button(record: WebviewViewRecord, fixes: number): Promise<void> {
  return vi.waitFor(() => {
    expect(newest(record, "flags")?.review).toBe(
      fixes === 0 ? undefined : `Review all fixes (${String(fixes)})`,
    );
  }, WAIT);
}

function preview(number = 0): Preview {
  const found = previews[number];
  if (found === undefined) throw new Error("No preview.");
  return found;
}

const status = (): string | undefined => {
  const [item] = statusBarItems;
  return item?.shown === true ? item.item.text : undefined;
};

const checks = (): boolean[] =>
  requests.flatMap((request) =>
    request.kind === "check" ? [request.count] : [],
  );

const told = (): string[] => informationMessages.map(({ message }) => message);

async function statsOf(repo: TestRepo): Promise<LocalStats | undefined> {
  const read = await readStats({ gitCommonDir: join(repo.dir, ".git") });
  return read.kind === "found" ? read.stats : undefined;
}

/** Waits until the repo's stats have counted this much about fixes. */
function counted(
  repo: TestRepo,
  counts: Pick<LocalStats, "fixesSaved" | "fixPreviews">,
): Promise<void> {
  return vi.waitFor(async () => {
    expect(await statsOf(repo)).toMatchObject(counts);
  }, WAIT);
}

/** Time for whatever should not come. */
const pause = () => new Promise((done) => setTimeout(done, 150));

describe("reviewing all fixes while other things go on", SLOW, () => {
  it("shows each step of a first run, up to the review", async () => {
    rmSync(join(one.dir, ".git/tulis"), { recursive: true, force: true });
    const seen: (string | undefined)[] = [];
    const see = (): void => {
      const now = status()?.replace(/\([1-9]\d* \/ 10/, "(some / 10");
      if (seen.at(-1) !== now) seen.push(now);
    };
    start(createMemento());
    const page = draftIn(one);
    showPages(page);
    const record = openPanel();
    const result = run("tulis.validate");
    see();
    holding = "index-progress";
    const looking = setInterval(() => {
      for (const give of held.splice(0)) {
        give();
        see();
      }
      see();
    }, 1);
    await result;
    see();
    clearInterval(looking);
    letGo();
    const learning = "Tulis: learning your house style";
    expect(seen).toEqual([
      `${learning}...`,
      `${learning} (0 / 10 docs)`,
      `${learning} (some / 10 docs)`,
      "Tulis: checking...",
      expect.stringMatching(/^Tulis: \d+ flags /),
    ]);
    expect(told()).toEqual([
      expect.stringMatching(/^Tulis learned \d+ conventions from 10 docs\.$/),
    ]);
    await button(record, 2);
    const { list } = newest(record, "flags") ?? {};
    record.receive({ kind: "review", list });
    preview().apply(0, 1);
    await vi.waitFor(() => {
      expect(page.getText()).toBe(FIXED);
    });
    await button(record, 0);
    await counted(one, { fixesSaved: 1, fixPreviews: 0 });
    expect(told()).toHaveLength(1);
  });

  it.each(["before", "after"])(
    "takes Apply %s another learning ends",
    async (when) => {
      const { page, record } = await validated();
      await vi.waitFor(() => {
        expect(newest(record, "pairs")?.pairs.question.pair).toBe(0);
      }, WAIT);
      await run("tulis.reviewAllFixes");
      requests.length = 0;
      holding = "index-reply";
      // So that the pause before the docs are read again takes no time.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const set = newest(record, "pairs")?.pairs.set;
      record.receive({ kind: "answer", set, pair: 0, answer: "yes" });
      await vi.waitFor(async () => {
        await vi.advanceTimersByTimeAsync(500);
        expect(requests.map(({ kind }) => kind)).toContain("index");
      }, WAIT);
      vi.useRealTimers();
      await vi.waitFor(() => {
        expect(held).toHaveLength(1);
      }, WAIT);
      if (when === "after") {
        letGo();
        await allAnswered();
      }
      preview().apply(0, 1);
      expect(page.getText()).toBe(FIXED);
      await pause();
      letGo();
      await button(record, 0);
      await counted(one, { fixesSaved: 1, fixPreviews: 0 });
      // The learning's own quiet check, and the one after the fixes.
      expect(checks()).toEqual([false, false]);
      expect(status()).toMatch(/^Tulis: (no|\d+) flags? /);
    },
  );

  it("offers a word again once its sentence is dismissed", async () => {
    const { page, editor, record } = await validated();
    await run("tulis.reviewAllFixes");
    expect(preview().rows.map(({ newText }) => newText)).toEqual([
      "To begin, log in to the SAP portal.",
      "email",
    ]);
    preview().discard();
    const place = newest(record, "flags")?.flags.findIndex(
      ({ name }) => name === "Common sentence pattern",
    );
    moveCursor(editor, 2, 20);
    await vi.waitFor(() => {
      expect(newest(record, "evidence")?.index).toBe(place);
      expect(newest(record, "evidence")?.evidence.dismiss).toBe("Dismiss");
    }, WAIT);
    const { list, index } = newest(record, "evidence") ?? {};
    record.receive({ kind: "dismiss", list, index });
    await vi.waitFor(() => {
      expect(told()).toHaveLength(1);
    }, WAIT);
    // At once, before the panel shows the new list.
    await run("tulis.reviewAllFixes");
    expect(preview(1).rows.map(({ newText }) => newText)).toEqual([
      "log in",
      "email",
    ]);
    preview(1).apply(0, 1);
    expect(page.getText()).toBe(
      "# Set up\n\nlog in to the SAP portal to begin.\n\nCheck your email first.\n\nPress the big round button.\n",
    );
    await counted(one, { fixesSaved: 1, fixPreviews: 1 });
  });

  it("gives one result for a Validate during the quiet check", async () => {
    const { page, record } = await validated();
    await run("tulis.reviewAllFixes");
    holding = "check-reply";
    preview().apply(0);
    await vi.waitFor(() => {
      expect(checks()).toEqual([true, false]);
    }, WAIT);
    const result = run("tulis.validate");
    expect(status()).toBe("Tulis: checking...");
    await vi.waitFor(() => {
      expect(held).toHaveLength(2);
    }, WAIT);
    letGo();
    await result;
    await button(record, 1);
    await counted(one, { fixesSaved: 1, fixPreviews: 0 });
    await pause();
    expect(checks()).toEqual([true, false, true]);
    const stats = await statsOf(one);
    expect(stats?.pagesChecked).toBe(2);
    expect(stats?.fixesSaved).toBe(1);
    expect(page.getText()).toContain("e-mail");
  });

  it("puts the fixes in after Tulis has stopped", async () => {
    const { page } = await validated();
    await run("tulis.reviewAllFixes");
    engine.emit("exit", 1);
    engine.emit("exit", 1);
    preview().apply(0, 1);
    await pause();
    expect(page.getText()).toBe(FIXED);
    expect(errorMessages).toHaveLength(1);
    expect(checks()).toEqual([true]);
    await run("tulis.reviewAllFixes");
    expect(told()).toEqual(["No automatic fixes on this page."]);
  });

  it.each(["the folder is removed", "Tulis is closed"])(
    "lets the preview be answered after %s",
    async (what) => {
      const { page } = await validated();
      await run("tulis.reviewAllFixes");
      if (what === "Tulis is closed") {
        for (const subscription of subscriptions) subscription.dispose();
      } else {
        const removed = state.folders?.slice() ?? [];
        state.folders = [];
        changeFolders({ removed });
      }
      preview().apply(0, 1);
      await pause();
      expect(page.getText()).toBe(FIXED);
      expect(requests.map(({ kind }) => kind)).not.toContain("count");
      expect(checks()).toEqual([true]);
      expect(errorMessages).toEqual([]);
      expect(told()).toEqual([]);
    },
  );

  it("counts the previews of two folders each in its own", async () => {
    state.folders = [folderOf(one, "one"), folderOf(two, "two")];
    start();
    const first = draftIn(one);
    const second = draftIn(two);
    for (const page of [first, second]) {
      showPages(page);
      await run("tulis.validate");
      await run("tulis.reviewAllFixes");
    }
    // The second preview took the first one's place.
    preview(1).apply(1);
    await counted(one, { fixesSaved: 0, fixPreviews: 1 });
    await counted(two, { fixesSaved: 1, fixPreviews: 0 });
    expect(first.getText()).toBe(DRAFT);
    expect(second.getText()).toBe(DRAFT.replace("e-mail", "email"));
  });
});
