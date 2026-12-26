import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Uri as VsUri } from "vscode";
import { parseToReport, type ToReport } from "./report/page-messages.js";
import {
  createReportPages,
  type ReportPages,
  type ReportSource,
} from "./report-page.js";
import {
  changeFolders,
  createPanel,
  informationMessages,
  openPage,
  reset,
  showPages,
  state,
  Uri,
  webviewPanels,
  type FakeFolder,
  type WebviewPanelRecord,
} from "./test-support/vscode.js";
import type { ReportOutcome } from "./worker/report-messages.js";

const folder = (name: string): FakeFolder => ({
  name,
  uri: Uri.file(resolve(name)),
});
const BLOB = "b".repeat(40);
const address = (name: string) => Uri.file(resolve(name)).toString();

const REPORT: ReportOutcome = {
  kind: "report",
  blocks: [
    {
      kind: "paragraph",
      parts: [
        { text: "words" },
        { example: { file: "docs/guide/a.md", line: 3, blob: BLOB } },
      ],
    },
  ],
};

/** The pages, as this file uses them: with the stand-in's panels. */
interface Pages extends Pick<
  ReportPages,
  "start" | "open" | "learned" | "dispose"
> {
  // Written as a method, so that the stand-in's panel can be handed over.
  deserializeWebviewPanel(panel: unknown, state: unknown): Thenable<void>;
}

let pages: Pages;
let load: ReturnType<typeof vi.fn<ReportSource["load"]>>;
let opened: ReturnType<typeof vi.fn<ReportSource["openExample"]>>;
let source: ReportSource;
let logged: string[];
let stopped: number;

const quiet = vi.fn<() => void>();

function create(): Pages {
  return createReportPages(VsUri.file(resolve("installed")));
}

beforeEach(() => {
  reset();
  state.folders = [folder("one")];
  load = vi.fn<ReportSource["load"]>(() => Promise.resolve(REPORT));
  opened = vi.fn<ReportSource["openExample"]>(() => Promise.resolve());
  logged = [];
  stopped = 0;
  const log = {
    warn: (line: string) => logged.push(line),
    show: quiet,
  };
  source = {
    load,
    openExample: opened,
    chooseBranch: vi.fn(),
    showStopped: () => {
      stopped += 1;
    },
    log,
  };
  pages = create();
  pages.start(source);
});

afterEach(() => {
  vi.useRealTimers();
  pages.dispose();
});

const settle = () => new Promise((done) => setImmediate(done));

function only(): WebviewPanelRecord {
  const [record, more] = webviewPanels;
  if (record === undefined || more !== undefined) {
    throw new Error("Not one page.");
  }
  return record;
}

/** What the page was sent, as the page reads it. */
function sent(record: WebviewPanelRecord): ToReport[] {
  return record.posted.map((message) => {
    const read = parseToReport(message);
    if (read === undefined) throw new Error("A message the page can't read.");
    return read;
  });
}

const words = (record: WebviewPanelRecord) => {
  const last = sent(record).at(-1);
  return last?.kind === "message" ? last.text : last?.kind;
};

async function openReady(): Promise<WebviewPanelRecord> {
  const done = pages.open();
  await settle();
  const record = webviewPanels.at(-1);
  if (record === undefined) throw new Error("No page.");
  record.receive({ kind: "ready" });
  await settle();
  draw(record);
  await done;
  await settle();
  return record;
}

/** Says the page has drawn the last report it was sent. */
function draw(record: WebviewPanelRecord): void {
  const last = sent(record).at(-1);
  if (last?.kind === "report") {
    record.receive({ kind: "shown", report: last.report });
  }
}

describe("opening the report", () => {
  it("makes one page in the active group, with the find box", async () => {
    const record = await openReady();
    expect(record.viewType).toBe("tulis.report");
    expect(record.column).toBe(-1);
    expect(record.options).toMatchObject({
      enableFindWidget: true,
      enableScripts: true,
      enableCommandUris: false,
      retainContextWhenHidden: true,
    });
    expect(record.panel.title).toBe("House style report");
    expect(record.panel.iconPath?.fsPath).toBe(
      resolve("installed/media/tulis.svg"),
    );
    expect(record.options).toMatchObject({
      localResourceRoots: [Uri.file(resolve("installed/dist/bundle/report"))],
    });
    expect(record.panel.webview.html).toContain("default-src 'none'");
    expect(record.panel.webview.html).toContain("report.js");
  });

  it("says it is reading, then shows the report", async () => {
    let answer: (outcome: ReportOutcome) => void = () => undefined;
    load.mockReturnValue(
      new Promise((done) => {
        answer = done;
      }),
    );
    void pages.open();
    await settle();
    const record = only();
    record.receive({ kind: "ready" });
    expect(words(record)).toBe("Reading your docs...");
    answer(REPORT);
    await settle();
    expect(sent(record).at(-1)).toEqual({
      kind: "report",
      folder: address("one"),
      report: 1,
      blocks: [
        {
          kind: "paragraph",
          parts: [
            { text: "words" },
            {
              example: {
                index: 0,
                label: "a.md line 3",
                path: "docs/guide/a.md",
              },
            },
          ],
        },
      ],
    });
  });

  it("shows the open page again and reads it anew", async () => {
    const record = await openReady();
    const again = pages.open();
    await settle();
    draw(record);
    await expect(again).resolves.toBe(true);
    expect(webviewPanels).toHaveLength(1);
    expect(record.revealed).toBe(1);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("has a page for each folder, named when several are open", async () => {
    state.folders = [folder("one"), folder("two")];
    showPages(openPage("", resolve("one/a.md")));
    await openReady();
    showPages(openPage("", resolve("two/a.md")));
    await openReady();
    expect(webviewPanels.map(({ panel }) => panel.title)).toEqual([
      "House style report: one",
      "House style report: two",
    ]);
  });
});

describe("whether the report was shown", () => {
  it("is known once the page has drawn it, and not before", async () => {
    let answered: boolean | undefined;
    void pages.open().then((shown) => {
      answered = shown;
    });
    await settle();
    const record = only();
    record.receive({ kind: "ready" });
    record.receive({ kind: "shown", report: 7 });
    await settle();
    expect(answered).toBeUndefined();
    draw(record);
    await settle();
    expect(answered).toBe(true);
  });

  it("is known from a newer report, when that comes first", async () => {
    const done = pages.open();
    await settle();
    const record = only();
    record.receive({ kind: "ready" });
    pages.learned(resolve("one"));
    await settle();
    record.receive({ kind: "shown", report: 1 });
    let answered = false;
    void done.then(() => {
      answered = true;
    });
    await settle();
    expect(answered).toBe(false);
    draw(record);
    await expect(done).resolves.toBe(true);
  });

  it("is known at once when a newer report was drawn already", async () => {
    const answers: ((outcome: ReportOutcome) => void)[] = [];
    load.mockImplementation(() => new Promise((done) => answers.push(done)));
    const done = pages.open();
    await settle();
    const record = only();
    record.receive({ kind: "ready" });
    pages.learned(resolve("one"));
    answers[1]?.(REPORT);
    await settle();
    draw(record);
    answers[0]?.(REPORT);
    vi.useFakeTimers();
    await expect(done).resolves.toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each<[string, boolean, (record: WebviewPanelRecord) => unknown]>([
    ["never says so", false, () => vi.advanceTimersByTimeAsync(5_000)],
    [
      "is closed first",
      false,
      (record) => {
        record.panel.dispose();
      },
    ],
    ["says so", true, draw],
  ])("leaves no timer behind when the page %s", async (_name, shown, act) => {
    vi.useFakeTimers();
    const done = pages.open();
    await vi.advanceTimersByTimeAsync(0);
    const record = only();
    record.receive({ kind: "ready" });
    expect(vi.getTimerCount()).toBe(1);
    await act(record);
    expect(vi.getTimerCount()).toBe(0);
    await expect(done).resolves.toBe(shown);
  });

  it("is not when no folder is open", async () => {
    state.folders = undefined;
    await expect(pages.open()).resolves.toBe(false);
  });

  it("is not for a report that can't be made", async () => {
    load.mockResolvedValue({
      kind: "failed",
      problem: "folder-gone",
      errorName: undefined,
    });
    await expect(pages.open()).resolves.toBe(false);
  });

  it("is not for a page closed before it drew", async () => {
    const done = pages.open();
    await settle();
    only().panel.dispose();
    await expect(done).resolves.toBe(false);
  });
});

describe("an example", () => {
  it("opens the doc at its line", async () => {
    const record = await openReady();
    record.receive({ kind: "example", report: 1, example: 0 });
    expect(opened).toHaveBeenCalledWith(resolve("one"), {
      file: "docs/guide/a.md",
      blob: BLOB,
      line: 2,
      name: "",
      folder: "",
      text: "",
    });
  });

  it("has a short, safe label whatever its path holds", async () => {
    const odd = String.fromCodePoint(0x202e, 0x2028, 0x0a);
    const file = `docs/${odd}${"x".repeat(2_000)}.md`;
    load.mockResolvedValue({
      kind: "report",
      blocks: [
        {
          kind: "paragraph",
          parts: [{ example: { file, line: 1, blob: BLOB } }],
        },
      ],
    });
    const last = sent(await openReady()).at(-1);
    const [block] = last?.kind === "report" ? last.blocks : [];
    const [part] = block?.kind === "paragraph" ? block.parts : [];
    const shown = part !== undefined && "example" in part && part.example;
    const mark = String.fromCodePoint(0xfffd).repeat(3);
    expect(shown).toEqual({
      index: 0,
      label: `${mark}${"x".repeat(997)}`,
      path: `docs/${mark}${"x".repeat(992)}`,
    });
  });

  it.each([
    { kind: "example", report: 0, example: 0 },
    { kind: "example", report: 2, example: 0 },
    { kind: "example", report: 1, example: 1 },
    { kind: "example", report: 1 },
  ])("is ignored for %j", async (message) => {
    const record = await openReady();
    record.receive(message);
    expect(opened).not.toHaveBeenCalled();
  });

  it("is ignored for an older report", async () => {
    const record = await openReady();
    void pages.open();
    await settle();
    record.receive({ kind: "example", report: 1, example: 0 });
    expect(opened).not.toHaveBeenCalled();
    record.receive({ kind: "example", report: 2, example: 0 });
    expect(opened).toHaveBeenCalledTimes(1);
  });
});

describe("reading it again", () => {
  it("happens at once for a page on screen", async () => {
    await openReady();
    pages.learned(resolve("one"));
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
    pages.learned(resolve("two"));
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("waits until a hidden page comes on screen", async () => {
    const record = await openReady();
    record.setVisible(false);
    pages.learned(resolve("one"));
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    record.setVisible(true);
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
    record.setVisible(false);
    record.setVisible(true);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("keeps the report on show while it reads", async () => {
    const record = await openReady();
    load.mockReturnValue(new Promise(() => undefined));
    pages.learned(resolve("one"));
    await settle();
    expect(words(record)).toBe("report");
  });

  it("shows only the answer asked for last", async () => {
    const answers: ((outcome: ReportOutcome) => void)[] = [];
    load.mockImplementation(() => new Promise((done) => answers.push(done)));
    void pages.open();
    await settle();
    const record = only();
    record.receive({ kind: "ready" });
    pages.learned(resolve("one"));
    answers[1]?.({ kind: "report", blocks: [] });
    await settle();
    answers[0]?.(REPORT);
    await settle();
    expect(sent(record).at(-1)).toMatchObject({ report: 1, blocks: [] });
  });

  it("keeps the report on show when Tulis has stopped, and is quiet", async () => {
    const record = await openReady();
    load.mockResolvedValue({ kind: "stopped" });
    pages.learned(resolve("one"));
    await settle();
    expect(words(record)).toBe("report");
    expect(stopped).toBe(0);
  });

  it("sends nothing before the page is ready", async () => {
    const opening = pages.open();
    await settle();
    await opening;
    expect(only().posted).toEqual([]);
    only().receive({ kind: "ready" });
    expect(words(only())).toBe("report");
  });

  it("does nothing for a page that was closed", async () => {
    const record = await openReady();
    record.panel.dispose();
    pages.learned(resolve("one"));
    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe("a report that can't be made", () => {
  const failed = (problem: "folder-gone" | "other"): ReportOutcome => ({
    kind: "failed",
    problem,
    errorName: problem === "other" ? "TypeError" : undefined,
  });

  it("says why on the page, and in a notice with its button", async () => {
    load.mockResolvedValue(failed("other"));
    const record = await openReady();
    const message = "No report: something went wrong. See the Tulis log.";
    expect(words(record)).toBe(message);
    expect(informationMessages).toEqual([{ message, buttons: ["Show Log"] }]);
    expect(logged).toEqual(["one: couldn't build the report (TypeError)."]);
  });

  it("takes the report away, quietly, when the folder is deleted", async () => {
    const record = await openReady();
    load.mockResolvedValue(failed("folder-gone"));
    pages.learned(resolve("one"));
    await settle();
    expect(words(record)).toBe("No report: this folder was moved or deleted.");
    expect(informationMessages).toEqual([]);
    record.receive({ kind: "example", report: 1, example: 0 });
    expect(opened).not.toHaveBeenCalled();
  });

  it("says nothing when the page was closed meanwhile", async () => {
    let answer: (outcome: ReportOutcome) => void = () => undefined;
    load.mockReturnValue(
      new Promise((done) => {
        answer = done;
      }),
    );
    void pages.open();
    await settle();
    only().panel.dispose();
    answer(failed("other"));
    await settle();
    expect(informationMessages).toEqual([]);
    // Its folder can have a new page.
    load.mockResolvedValue(REPORT);
    await openReady();
    expect(webviewPanels).toHaveLength(2);
  });

  it("says that Tulis stopped", async () => {
    load.mockResolvedValue({ kind: "stopped" });
    const record = await openReady();
    expect(words(record)).toBe(
      "Tulis stopped working. Reload the window to start it again.",
    );
    expect(stopped).toBe(1);
  });

  it("asks for the folder when it is closed, and reads it when it is back", async () => {
    const one = folder("one");
    state.folders = [one];
    const record = await openReady();
    changeFolders({ removed: [one] });
    expect(words(record)).toBe("Open the folder this report is about first.");
    record.receive({ kind: "example", report: 1, example: 0 });
    expect(opened).not.toHaveBeenCalled();
    changeFolders({ added: [folder("one")] });
    await settle();
    expect(words(record)).toBe("report");
  });

  it("does not show an answer for a folder closed meanwhile", async () => {
    const one = folder("one");
    state.folders = [one];
    const record = await openReady();
    let answer: (outcome: ReportOutcome) => void = () => undefined;
    load.mockReturnValue(
      new Promise((done) => {
        answer = done;
      }),
    );
    pages.learned(resolve("one"));
    changeFolders({ removed: [one] });
    answer(REPORT);
    await settle();
    expect(words(record)).toBe("Open the folder this report is about first.");
  });

  it("names its folder once another one is open", async () => {
    const record = await openReady();
    changeFolders({ added: [folder("two")] });
    expect(record.panel.title).toBe("House style report: one");
  });
});

describe("a page VS Code brings back", () => {
  async function restored(saved: unknown, started = true) {
    pages.dispose();
    pages = create();
    const record = createPanel("tulis.report", "House style report");
    await pages.deserializeWebviewPanel(record.panel, saved);
    record.receive({ kind: "ready" });
    if (started) pages.start(source);
    await settle();
    return record;
  }

  it("is closed when its folder has a page already", async () => {
    await restored({ folder: address("one") });
    const second = createPanel("tulis.report", "House style report");
    await pages.deserializeWebviewPanel(second.panel, {
      folder: address("one"),
    });
    expect(second.disposed).toBe(true);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("fills itself for the folder it saved", async () => {
    const record = await restored({ folder: address("one") });
    expect(words(record)).toBe("report");
    expect(load).toHaveBeenCalledWith(resolve("one"));
    expect(record.panel.webview.html).toContain("report.js");
  });

  it("says Tulis is paused until the folder is trusted", async () => {
    const record = await restored({ folder: address("one") }, false);
    expect(words(record)).toBe("Tulis is paused until you trust this folder.");
    expect(load).not.toHaveBeenCalled();
    pages.start(source);
    await settle();
    expect(words(record)).toBe("report");
  });

  it.each([
    undefined,
    {},
    { folder: 1 },
    { folder: address("elsewhere") },
    { folder: resolve("one") },
    { folder: "a".repeat(100_000) },
  ])("reads no folder that is not open: %#", async (saved) => {
    const record = await restored(saved);
    expect(words(record)).toBe("Open the folder this report is about first.");
    expect(load).not.toHaveBeenCalled();
  });

  it("fills itself when its folder is opened", async () => {
    state.folders = [];
    const record = await restored({ folder: address("one") });
    changeFolders({ added: [folder("one")] });
    await settle();
    expect(words(record)).toBe("report");
  });
});
