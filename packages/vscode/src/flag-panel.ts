// The side panel that lists the flags of the page being written. VS Code holds
// the view; this sends it what to show and acts on the flag the writer picks.
import {
  commands,
  Uri,
  window,
  type TextDocument,
  type Webview,
  type WebviewView,
  type WebviewViewProvider,
} from "vscode";
import { flagsTouching } from "./hover.js";
import { showFlag } from "./next-flag.js";
import {
  MAX_PANEL_FLAGS,
  parseFromPanel,
  type PanelFlag,
  type ToPanel,
} from "./panel/panel-messages.js";
import {
  HOVER_LABELS,
  NO_PAGE_MESSAGE,
  PAUSED_MESSAGE,
  RUN_VALIDATE_MESSAGE,
  flagPlace,
  moreFlagsNote,
  panelSummary,
} from "./validate-text.js";
import type { PageFlag } from "./worker/messages.js";

/** From the validator and highlights, once the folder is trusted. */
export interface FlagSource {
  readonly flags: (page: TextDocument) => readonly PageFlag[] | undefined;
  readonly status: (page: TextDocument) => string | undefined;
  readonly onDidChange: (listener: () => void) => { dispose(): void };
}

export interface FlagPanel {
  readonly provider: WebviewViewProvider;
  /** Until this is called the panel says Tulis is paused. */
  readonly start: (source: FlagSource) => void;
  /** Opens the panel. True once its page says it is ready, false if it can't. */
  readonly show: () => Promise<boolean>;
  readonly dispose: () => void;
}

/** The flags of a page, as they are to be listed. */
interface Listing {
  readonly kind: "flags";
  readonly page: TextDocument;
  /** All of the page's flags, also those past the most that are listed. */
  readonly flags: readonly PageFlag[];
  readonly summary: string;
  /** The flag at the cursor, by its place in the list. */
  readonly current: number | undefined;
}

type Content = Extract<ToPanel, { kind: "message" }> | Listing;

/** What the view's page was last sent. */
type Sent =
  Extract<ToPanel, { kind: "message" }> | (Listing & { readonly list: number });

/** Changes that come close together are shown in one go. */
const GATHER_MS = 50;

const MAX_NAME_LENGTH = 1_000;

/** How long showing the panel waits for its page. */
const SHOW_LIMIT_MS = 5_000;

function message(text: string): Content {
  return { kind: "message", text };
}

/** What there is to show for the active editor's page. */
function contentFor(source: FlagSource | undefined): Content {
  if (source === undefined) return message(PAUSED_MESSAGE);
  const editor = window.activeTextEditor;
  const language = editor?.document.languageId;
  if (editor === undefined || (language !== "markdown" && language !== "mdx")) {
    return message(NO_PAGE_MESSAGE);
  }
  const page = editor.document;
  const flags = source.flags(page);
  const status = source.status(page);
  const summary = status === undefined ? "" : panelSummary(status);
  if (flags === undefined) {
    return message(summary === "" ? RUN_VALIDATE_MESSAGE : summary);
  }
  const listed = flags.slice(0, MAX_PANEL_FLAGS);
  const cursor = editor.selection.active;
  const [here] = flagsTouching(listed, cursor, cursor);
  const current = here === undefined ? undefined : listed.indexOf(here);
  return { kind: "flags", page, flags, summary, current };
}

function panelFlag({ level, start, details }: PageFlag): PanelFlag {
  const { name, youWrote, target, usedIn } = details;
  const rows = [
    { label: HOVER_LABELS.youWrote, text: youWrote },
    { label: HOVER_LABELS[target.kind], text: target.text },
  ];
  if (usedIn !== undefined) {
    rows.push({ label: HOVER_LABELS.usedIn, text: usedIn });
  }
  return { name, about: flagPlace(level, start.line), rows };
}

function listMessage(list: number, listing: Listing): ToPanel {
  const { page, flags, summary, current } = listing;
  const name = page.uri.path.split("/").at(-1) ?? "";
  return {
    kind: "flags",
    list,
    page: name.slice(0, MAX_NAME_LENGTH),
    summary,
    note:
      flags.length > MAX_PANEL_FLAGS
        ? moreFlagsNote(MAX_PANEL_FLAGS, flags.length)
        : undefined,
    flags: flags.slice(0, MAX_PANEL_FLAGS).map(panelFlag),
    current,
  };
}

/** The view's HTML. It is the same for every page, apart from the nonce. */
function viewHtml(webview: Webview, folder: Uri): string {
  const nonce = crypto.randomUUID();
  const address = (file: string) =>
    webview.asWebviewUri(Uri.joinPath(folder, file)).toString();
  const policy = [
    "default-src 'none'",
    `style-src ${webview.cspSource}`,
    `script-src 'nonce-${nonce}'`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<title>Tulis</title>
<link rel="stylesheet" href="${address("panel.css")}">
</head>
<body><main id="panel"></main><script nonce="${nonce}" src="${address("panel.js")}"></script></body>
</html>
`;
}

export function createFlagPanel(extensionUri: Uri): FlagPanel {
  const folder = Uri.joinPath(extensionUri, "dist", "bundle", "panel");
  let source: FlagSource | undefined;
  let sourceChanges: { dispose(): void } | undefined;
  let view: WebviewView | undefined;
  let viewSubscriptions: { dispose(): void }[] = [];
  /** True while the view's page is loaded and on screen. */
  let ready = false;
  let sent: Sent | undefined;
  let lists = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Those waiting to hear that the page is ready. */
  const waiting = new Set<(shown: boolean) => void>();

  function answer(shown: boolean): void {
    for (const done of [...waiting]) done(shown);
  }

  function show(): Promise<boolean> {
    return new Promise((resolve) => {
      const done = (shown: boolean): void => {
        clearTimeout(limit);
        waiting.delete(done);
        resolve(shown);
      };
      const limit = setTimeout(done, SHOW_LIMIT_MS, false);
      waiting.add(done);
      // VS Code makes this command for the view.
      Promise.resolve(commands.executeCommand("tulis.flags.focus")).then(
        () => {
          if (ready) done(true);
        },
        () => {
          done(false);
        },
      );
    });
  }

  function post(to: WebviewView, content: ToPanel): void {
    // The view may close before the message gets there.
    Promise.resolve(to.webview.postMessage(content)).catch(() => undefined);
  }

  /** Sends the page what it does not show yet. */
  function send(to: WebviewView, content: Content): void {
    if (content.kind === "message") {
      if (sent?.kind === "message" && sent.text === content.text) return;
      sent = content;
      post(to, content);
      return;
    }
    if (
      sent?.kind === "flags" &&
      sent.page === content.page &&
      sent.flags === content.flags &&
      sent.summary === content.summary
    ) {
      if (sent.current === content.current) return;
      const { list } = sent;
      sent = { ...content, list };
      post(to, { kind: "current", list, current: content.current });
      return;
    }
    lists += 1;
    sent = { ...content, list: lists };
    post(to, listMessage(lists, content));
  }

  function refresh(): void {
    clearTimeout(timer);
    timer = undefined;
    if (view === undefined) return;
    const content = contentFor(source);
    view.badge =
      content.kind === "flags" && content.flags.length > 0
        ? { value: content.flags.length, tooltip: content.summary }
        : undefined;
    if (ready) send(view, content);
  }

  function schedule(): void {
    timer ??= setTimeout(refresh, GATHER_MS);
  }

  /** True while a page's flags are still the ones listed. Any edit that moves them makes new ones. */
  function stillHolds({ page, flags }: Listing): boolean {
    return source?.flags(page) === flags;
  }

  /** Goes to a flag the writer chose, if the list it is from still holds. */
  async function go(list: number, index: number): Promise<void> {
    if (sent?.kind !== "flags" || sent.list !== list) {
      schedule();
      return;
    }
    const listing = sent;
    const { page, flags } = listing;
    const flag = flags.slice(0, MAX_PANEL_FLAGS)[index];
    if (flag === undefined || !stillHolds(listing)) {
      schedule();
      return;
    }
    if (page.isClosed) return;
    const address = page.uri.toString();
    // The active editor comes first, for a page that is on screen twice.
    const open = [window.activeTextEditor, ...window.visibleTextEditors].find(
      (editor) => editor?.document.uri.toString() === address,
    );
    const editor = await window.showTextDocument(
      open?.document ?? page,
      open?.viewColumn,
    );
    // Typing may have moved the flags while the page was being shown.
    if (!stillHolds(listing)) return;
    await showFlag(editor, flag);
  }

  function receive(value: unknown): void {
    const received = parseFromPanel(value);
    if (received === undefined) return;
    if (received.kind === "ready") {
      // A page that has just loaded shows nothing.
      ready = view?.visible === true;
      sent = undefined;
      refresh();
      if (ready) answer(true);
      return;
    }
    // Nothing is shown: an error could hold words from the page.
    go(received.list, received.index).catch(() => undefined);
  }

  function release(): void {
    for (const subscription of viewSubscriptions) subscription.dispose();
    viewSubscriptions = [];
    view = undefined;
    ready = false;
    sent = undefined;
    clearTimeout(timer);
    timer = undefined;
  }

  const provider: WebviewViewProvider = {
    resolveWebviewView(resolved) {
      release();
      view = resolved;
      const { webview } = resolved;
      webview.options = {
        enableScripts: true,
        enableForms: false,
        enableCommandUris: false,
        localResourceRoots: [folder],
      };
      viewSubscriptions = [
        webview.onDidReceiveMessage(receive),
        resolved.onDidChangeVisibility(() => {
          if (resolved.visible) return;
          // VS Code throws the page away, and loads it again when shown.
          ready = false;
          sent = undefined;
        }),
        resolved.onDidDispose(release),
        window.onDidChangeActiveTextEditor(schedule),
        window.onDidChangeTextEditorSelection(({ textEditor }) => {
          if (textEditor === window.activeTextEditor) schedule();
        }),
      ];
      // After the listeners, so the page's first message is not missed.
      webview.html = viewHtml(webview, folder);
      refresh();
    },
  };

  return {
    provider,
    start(started) {
      source = started;
      sourceChanges = started.onDidChange(schedule);
      schedule();
    },
    show,
    dispose() {
      answer(false);
      release();
      sourceChanges?.dispose();
      source = undefined;
    },
  };
}
