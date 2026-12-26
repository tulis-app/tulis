// The house style report: a page of Tulis's own in the editor area, one for
// each folder. This opens it, fills it and opens the docs it points to.
import {
  Uri,
  ViewColumn,
  window,
  workspace,
  type LogOutputChannel,
  type TextDocument,
  type WebviewPanel,
  type WebviewPanelSerializer,
  type WorkspaceFolder,
} from "vscode";
import { pickFolder } from "./cache-commands.js";
import type { Stopped } from "./engine-host.js";
import { FAILED, tellFailure } from "./failure-notice.js";
import {
  MAX_ADDRESS,
  MAX_PAGE_TEXT,
  parseFromReport,
  type PageBlock,
  type PagePart,
  type ToReport,
} from "./report/page-messages.js";
import {
  OPEN_REPORT_FOLDER_MESSAGE,
  PAUSED_MESSAGE,
  READING_MESSAGE,
  REPORT_TITLE,
  STOPPED_MESSAGE,
  UNSAFE,
  failedMessage,
  reportFailedLine,
} from "./validate-text.js";
import { webviewHtml } from "./webview-html.js";
import type { EvidenceExample, Failed } from "./worker/messages.js";
import type {
  ReportBlock,
  ReportExample,
  ReportOutcome,
  ReportPart,
} from "./worker/report-messages.js";

export const REPORT_VIEW = "tulis.report";

/** What the pages need, once the folder is trusted. */
export interface ReportSource {
  /** Undefined when Tulis was closed before it could be asked for. */
  readonly load: (
    folder: string,
  ) => Promise<ReportOutcome | Stopped | undefined>;
  readonly openExample: (
    folder: string,
    example: EvidenceExample,
  ) => Promise<void>;
  readonly chooseBranch: (
    folder: string,
    page: TextDocument | undefined,
  ) => unknown;
  readonly showStopped: () => void;
  readonly log: Pick<LogOutputChannel, "warn" | "show">;
}

export interface ReportPages extends WebviewPanelSerializer {
  /** Until this is called the pages say Tulis is paused. */
  readonly start: (source: ReportSource) => void;
  /**
   * Opens the report of the folder meant, or shows the one that is open. True
   * once the page has shown a report.
   */
  readonly open: () => Promise<boolean>;
  /** The folder at this path was learned again. */
  readonly learned: (folder: string) => void;
  readonly dispose: () => void;
}

/** One report page. */
interface Page {
  readonly panel: WebviewPanel;
  /** The folder's address. */
  readonly folder: string;
  /** What the page shows, or is to show once it is ready. */
  content: ToReport | undefined;
  ready: boolean;
  /** The examples of the report on show, in the order of its buttons. */
  examples: readonly ReportExample[];
  /** The number of the report on show; 0 when none is. */
  number: number;
  /** The number of the last report the page said it has drawn. */
  drawn: number;
  /** Told what became of the report being opened. */
  readonly waiting: Set<(shown: boolean) => void>;
  /** How often it was filled, so that only the last answer counts. */
  loads: number;
  /** True when it is to be read again once it comes on screen. */
  stale: boolean;
  /** Whether its folder was open when last looked. */
  open: boolean;
}

function shown(text: string): string {
  return text
    .replace(UNSAFE, String.fromCodePoint(0xfffd))
    .slice(0, MAX_PAGE_TEXT);
}

/** The blocks as the page takes them, and the examples its buttons stand for. */
function forPage(blocks: readonly ReportBlock[]): {
  readonly blocks: readonly PageBlock[];
  readonly examples: readonly ReportExample[];
} {
  const examples: ReportExample[] = [];
  const part = (from: ReportPart): PagePart => {
    if (!("example" in from)) return from;
    const { file, line } = from.example;
    const index = examples.push(from.example) - 1;
    const name = file.slice(file.lastIndexOf("/") + 1);
    return {
      example: {
        index,
        label: shown(`${name} line ${String(line)}`),
        path: shown(file),
      },
    };
  };
  const parts = (from: readonly ReportPart[]) => from.map(part);
  const drawn = blocks.map((block): PageBlock => {
    switch (block.kind) {
      case "heading":
        return { ...block, parts: parts(block.parts) };
      case "paragraph":
        return { kind: block.kind, parts: parts(block.parts) };
      case "list":
        return { kind: block.kind, items: block.items.map(parts) };
      case "table":
        return {
          kind: block.kind,
          header: block.header.map(parts),
          rows: block.rows.map((row) => row.map(parts)),
        };
    }
  });
  return { blocks: drawn, examples };
}

function fileFolders(): readonly WorkspaceFolder[] {
  return (workspace.workspaceFolders ?? []).filter(
    ({ uri }) => uri.scheme === "file",
  );
}

function openFolder(address: string): WorkspaceFolder | undefined {
  return fileFolders().find(({ uri }) => uri.toString() === address);
}

function titleFor(address: string): string {
  const folder = openFolder(address);
  return folder === undefined || fileFolders().length < 2
    ? REPORT_TITLE
    : `${REPORT_TITLE}: ${folder.name}`;
}

/** The folder's address in what a page saved; "" for anything else. */
function savedFolder(state: unknown): string {
  return typeof state === "object" &&
    state !== null &&
    "folder" in state &&
    typeof state.folder === "string" &&
    state.folder.length <= MAX_ADDRESS
    ? state.folder
    : "";
}

/** How long opening waits for the page to draw a report it was sent. */
const SHOW_LIMIT_MS = 5_000;

export function createReportPages(extensionUri: Uri): ReportPages {
  const scripts = Uri.joinPath(extensionUri, "dist", "bundle", "report");
  const options = {
    enableScripts: true,
    enableForms: false,
    enableCommandUris: false,
    localResourceRoots: [scripts],
  };
  /** By folder address. */
  const pages = new Map<string, Page>();
  let source: ReportSource | undefined;
  let reports = 0;

  function send(page: Page): void {
    const { content, panel, ready } = page;
    if (content === undefined || !ready) return;
    // The page may close before the message gets there.
    Promise.resolve(panel.webview.postMessage(content)).catch(() => undefined);
  }

  function answer(page: Page, shown: boolean): void {
    for (const done of [...page.waiting]) done(shown);
  }

  /** True once the page says it has drawn the report it holds. */
  function drawnByPage(page: Page): Promise<boolean> {
    if (page.number === 0) return Promise.resolve(false);
    if (page.drawn === page.number) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (shown: boolean): void => {
        clearTimeout(limit);
        page.waiting.delete(done);
        resolve(shown);
      };
      const limit = setTimeout(done, SHOW_LIMIT_MS, false);
      page.waiting.add(done);
    });
  }

  /** Shows words in place of a report. */
  function say(page: Page, text: string): void {
    page.content = { kind: "message", folder: page.folder, text };
    page.number = 0;
    page.examples = [];
    send(page);
  }

  function isHere(page: Page): boolean {
    return pages.get(page.folder) === page;
  }

  function tellWhy(
    folder: WorkspaceFolder,
    message: string,
    failed: Failed,
  ): void {
    if (source === undefined) return;
    const { log, chooseBranch } = source;
    if (failed.problem === "other") {
      log.warn(reportFailedLine(folder.name, failed.errorName));
    }
    tellFailure(message, failed, {
      log,
      chooseBranch: () =>
        chooseBranch(folder.uri.fsPath, window.activeTextEditor?.document),
    });
  }

  /** `asked` is true when the writer asked, and so is told of a failure. */
  async function fill(page: Page, asked: boolean): Promise<void> {
    page.panel.title = titleFor(page.folder);
    page.loads += 1;
    const load = page.loads;
    page.stale = false;
    if (source === undefined) {
      say(page, PAUSED_MESSAGE);
      return;
    }
    const folder = openFolder(page.folder);
    page.open = folder !== undefined;
    if (folder === undefined) {
      say(page, OPEN_REPORT_FOLDER_MESSAGE);
      return;
    }
    // A report on show stays while it is read again.
    if (page.number === 0) say(page, READING_MESSAGE);
    let outcome: Awaited<ReturnType<ReportSource["load"]>>;
    try {
      outcome = await source.load(folder.uri.fsPath);
    } catch {
      outcome = FAILED;
    }
    // Closed, or asked for again, or its folder was closed.
    if (!isHere(page) || page.loads !== load || outcome === undefined) return;
    if (openFolder(page.folder) === undefined) return;
    if (outcome.kind === "stopped") {
      if (page.number === 0) say(page, STOPPED_MESSAGE);
      if (asked) source.showStopped();
      return;
    }
    if (outcome.kind === "failed") {
      const message = failedMessage(outcome).replace(
        /^Not checked:/,
        "No report:",
      );
      say(page, message);
      if (asked) tellWhy(folder, message, outcome);
      return;
    }
    const { blocks, examples } = forPage(outcome.blocks);
    reports += 1;
    page.number = reports;
    page.examples = examples;
    page.content = {
      kind: "report",
      folder: page.folder,
      report: reports,
      blocks,
    };
    send(page);
  }

  /** Never rejects. Nothing is shown: an error could hold words from the repo. */
  function refill(page: Page, asked: boolean): void {
    fill(page, asked).catch(() => undefined);
  }

  /** Reads a page again now if it is on screen, or else when it comes there. */
  function refresh(page: Page): void {
    if (page.panel.visible) refill(page, false);
    else page.stale = true;
  }

  function received(page: Page, value: unknown): void {
    const message = parseFromReport(value);
    if (message === undefined) return;
    if (message.kind === "ready") {
      page.ready = true;
      send(page);
      return;
    }
    if (message.kind === "shown") {
      if (message.report !== page.number) return;
      page.drawn = message.report;
      answer(page, true);
      return;
    }
    const folder = openFolder(page.folder);
    const example = page.examples[message.example];
    if (
      message.report !== page.number ||
      folder === undefined ||
      example === undefined
    ) {
      return;
    }
    const { file, blob, line } = example;
    source
      ?.openExample(folder.uri.fsPath, {
        file,
        blob,
        // The report counts lines from 1.
        line: line - 1,
        name: "",
        folder: "",
        text: "",
      })
      .catch(() => undefined);
  }

  function add(panel: WebviewPanel, folder: string): Page {
    const page: Page = {
      panel,
      folder,
      content: undefined,
      ready: false,
      examples: [],
      number: 0,
      drawn: 0,
      waiting: new Set(),
      loads: 0,
      stale: false,
      open: openFolder(folder) !== undefined,
    };
    pages.set(folder, page);
    panel.iconPath = Uri.joinPath(extensionUri, "media", "tulis.svg");
    panel.webview.options = options;
    const subscriptions = [
      panel.webview.onDidReceiveMessage((value: unknown) => {
        received(page, value);
      }),
      panel.onDidChangeViewState(() => {
        if (panel.visible && page.stale) refill(page, false);
      }),
    ];
    panel.onDidDispose(() => {
      for (const subscription of subscriptions) subscription.dispose();
      answer(page, false);
      if (isHere(page)) pages.delete(folder);
    });
    // After the listeners, so the page's first message is not missed.
    panel.webview.html = webviewHtml(panel.webview, scripts, "report");
    return page;
  }

  const folders = workspace.onDidChangeWorkspaceFolders(() => {
    for (const page of pages.values()) {
      page.panel.title = titleFor(page.folder);
      const open = openFolder(page.folder) !== undefined;
      if (open === page.open) continue;
      page.open = open;
      if (open) {
        refresh(page);
      } else {
        // An answer still on its way is for a folder that is gone.
        page.loads += 1;
        say(page, OPEN_REPORT_FOLDER_MESSAGE);
      }
    }
  });

  return {
    start(started) {
      source = started;
      for (const page of pages.values()) refresh(page);
    },
    async open() {
      const path = await pickFolder();
      const picked = fileFolders().find(({ uri }) => uri.fsPath === path);
      if (picked === undefined) return false;
      const address = picked.uri.toString();
      let page = pages.get(address);
      if (page === undefined) {
        const panel = window.createWebviewPanel(
          REPORT_VIEW,
          titleFor(address),
          ViewColumn.Active,
          // The page is kept while another tab shows, with its scroll place.
          {
            ...options,
            enableFindWidget: true,
            retainContextWhenHidden: true,
          },
        );
        page = add(panel, address);
      } else {
        page.panel.reveal();
      }
      await fill(page, true);
      return drawnByPage(page);
    },
    deserializeWebviewPanel(panel, state: unknown) {
      const address = savedFolder(state);
      if (pages.has(address)) {
        panel.dispose();
      } else {
        refill(add(panel, address), false);
      }
      return Promise.resolve();
    },
    learned(path) {
      const folder = fileFolders().find(({ uri }) => uri.fsPath === path);
      const page = folder && pages.get(folder.uri.toString());
      if (page !== undefined) refresh(page);
    },
    dispose() {
      folders.dispose();
      for (const page of [...pages.values()]) page.panel.dispose();
      pages.clear();
      source = undefined;
    },
  };
}
