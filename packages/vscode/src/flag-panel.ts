// The side panel that lists the flags of the page being written. VS Code holds
// the view; this sends it what to show and acts on the flag the writer picks.
import {
  commands,
  Uri,
  window,
  workspace,
  type TextDocument,
  type TextEditor,
  type Webview,
  type WebviewView,
  type WebviewViewProvider,
} from "vscode";
import type { Dismissals } from "./dismiss-flag.js";
import type { EvidenceSource } from "./evidence-source.js";
import { flagsTouching } from "./hover.js";
import { moveToFlag, showFlag } from "./next-flag.js";
import type { ExampleOpener } from "./open-example.js";
import {
  createOpenFlagEvidence,
  type OpenFlag,
  type OpenFlagEvidence,
} from "./open-flag.js";
import type { PairQuestions } from "./pair-questions.js";
import {
  contentFor,
  listMessage,
  placeFor,
  type Content,
  type Listing,
  type PageResults,
} from "./panel-content.js";
import {
  MAX_PANEL_FLAGS,
  parseFromPanel,
  type FromPanel,
  type PanelEvidence,
  type PanelPairs,
  type ToPanel,
} from "./panel/panel-messages.js";
import { applyFix } from "./quick-fix.js";
import type { FixReview } from "./review-fixes.js";
import { FINDING_EXAMPLES } from "./validate-text.js";
import type { PageFlag } from "./worker/messages.js";

/** From the validator and highlights, once the folder is trusted. */
export interface FlagSource extends PageResults {
  readonly onDidChange: (listener: () => void) => { dispose(): void };
  readonly evidence: EvidenceSource;
  readonly openExample: ExampleOpener["open"];
  readonly dismiss: Dismissals["dismiss"];
  readonly fixes: Pick<FixReview, "fixCount" | "review"> & {
    /** Counts one fix that went in by itself. */
    readonly applied: (page: TextDocument, check: string | undefined) => void;
  };
  readonly pairs: Pick<PairQuestions, "show" | "answer">;
}

export interface FlagPanel {
  readonly provider: WebviewViewProvider;
  /** Until this is called the panel says Tulis is paused. */
  readonly start: (source: FlagSource) => void;
  /** Puts the word pairs below the flags. */
  readonly showPairs: (pairs: PanelPairs) => void;
  /** Opens the panel. True once its page says it is ready, false if it can't. */
  readonly show: () => Promise<boolean>;
  /**
   * What the hover's link runs, with the command's arguments: a page's address
   * and a flag's index. Opens the panel at that flag, and resolves with what
   * the panel was sent once the examples are there.
   */
  readonly showEvidence: (
    argument: unknown,
  ) => Promise<PanelEvidence | undefined>;
  readonly dispose: () => void;
}

/** What the view's page was last sent. */
type Sent =
  Extract<ToPanel, { kind: "message" }> | (Listing & { readonly list: number });

/** Changes that come close together are shown in one go. */
const GATHER_MS = 50;

/** How long showing the panel waits for its page. */
const SHOW_LIMIT_MS = 5_000;

/** How long the hover's link waits for the examples. */
const EXAMPLES_LIMIT_MS = 20_000;

/** The address and index of the hover's link, or undefined for anything else. */
function linkedFlag(
  argument: unknown,
): { readonly address: string; readonly index: number } | undefined {
  if (!Array.isArray(argument) || argument.length !== 2) return undefined;
  const [address, index] = argument as readonly unknown[];
  if (typeof address !== "string" || typeof index !== "number") {
    return undefined;
  }
  return Number.isSafeInteger(index) && index >= 0
    ? { address, index }
    : undefined;
}

/** Shows the page with focus, in the column it is in now. */
export function showPage(page: TextDocument): Thenable<TextEditor> {
  const address = page.uri.toString();
  // The active editor comes first, for a page that is on screen twice.
  const open = [window.activeTextEditor, ...window.visibleTextEditors].find(
    (editor) => editor?.document.uri.toString() === address,
  );
  return window.showTextDocument(open?.document ?? page, open?.viewColumn);
}

/** True when the cursor is on the flag. */
function isOn(editor: TextEditor, flag: PageFlag): boolean {
  const cursor = editor.selection.active;
  return flagsTouching([flag], cursor, cursor).length > 0;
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
  /** The flag the writer chose last, in the panel or from a hover. */
  let chosen: PageFlag | undefined;
  let openFlag: OpenFlagEvidence | undefined;
  /** Those waiting for a flag's examples, told after each thing sent. */
  const watching = new Set<() => void>();
  /** The word pairs the page was last sent; undefined for a new page. */
  let sentPairs: PanelPairs | undefined;
  /** True while a fix is going into the page, so it can't go in twice. */
  let applying = false;

  function watch(): void {
    for (const look of [...watching]) look();
  }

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

  function showPairs(pairs: PanelPairs): void {
    if (view === undefined) return;
    sentPairs = pairs;
    post(view, { kind: "pairs", pairs });
  }

  /** Takes the word pairs away when no one folder is meant. */
  function clearPairs(): void {
    if (sentPairs === undefined || sentPairs.pairs.length === 0) return;
    const { heading } = sentPairs.question;
    const question = { heading, pair: undefined };
    showPairs({ ...sentPairs, question, pairs: [] });
  }

  /** The open flag of what the page shows now. */
  function opened(): OpenFlag | undefined {
    if (sent?.kind !== "flags" || sent.current === undefined) return undefined;
    const { list, page, flags, current } = sent;
    const flag = flags[current];
    return flag === undefined
      ? undefined
      : { list, index: current, page, flag };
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
    const { page, flags } = content;
    const fixes = source?.fixes.fixCount(page, flags) ?? 0;
    post(to, listMessage(lists, content, fixes));
  }

  function refresh(): void {
    clearTimeout(timer);
    timer = undefined;
    if (view === undefined) return;
    const content = contentFor(source, chosen);
    view.badge =
      content.kind === "flags" && content.flags.length > 0
        ? { value: content.flags.length, tooltip: content.summary }
        : undefined;
    if (ready) {
      send(view, content);
      openFlag?.show(opened());
      const place = source && placeFor(source);
      source?.pairs.show(place);
      if (place === undefined) clearPairs();
    }
    watch();
  }

  function schedule(): void {
    timer ??= setTimeout(refresh, GATHER_MS);
  }

  /** True while a page's flags are still the ones listed. Any edit that moves them makes new ones. */
  function stillHolds({ page, flags }: Listing): boolean {
    return source?.flags(page) === flags;
  }

  /**
   * What a click in the panel is about. Undefined, with the panel brought up to
   * date, when the list it came from no longer holds.
   */
  function clicked(list: number, index: number) {
    if (sent?.kind === "flags" && sent.list === list) {
      const listing = sent;
      const flag = listing.flags.slice(0, MAX_PANEL_FLAGS)[index];
      if (flag !== undefined && stillHolds(listing)) return { listing, flag };
    }
    schedule();
    return undefined;
  }

  /** Goes to a flag the writer chose. */
  async function go(list: number, index: number): Promise<void> {
    const click = clicked(list, index);
    if (click === undefined || click.listing.page.isClosed) return;
    const { listing, flag } = click;
    const editor = await showPage(listing.page);
    // Typing may have moved the flags while the page was being shown.
    if (!stillHolds(listing)) return;
    chosen = flag;
    // The cursor may be there already, and then nothing else says to look.
    schedule();
    await showFlag(editor, flag);
  }

  /** As clicked, for the buttons that only the open flag has. */
  function clickedOpen(list: number, index: number) {
    const click = clicked(list, index);
    if (click === undefined || click.listing.page.isClosed) return undefined;
    return click.listing.current === index ? click : undefined;
  }

  /** Opens the preview of all fixes, which may never be answered. */
  function review(list: number): Promise<void> {
    if (sent?.kind !== "flags" || sent.list !== list || !stillHolds(sent)) {
      schedule();
      return Promise.resolve();
    }
    if (sent.page.isClosed) return Promise.resolve();
    return source?.fixes.review(sent.page) ?? Promise.resolve();
  }

  async function apply(list: number, index: number): Promise<void> {
    const click = clickedOpen(list, index);
    if (click === undefined || applying) return;
    const { page } = click.listing;
    applying = true;
    try {
      const { fix } = click.flag;
      const count = (): void => {
        if (fix.kind === "edits") source?.fixes.applied(page, fix.check);
      };
      if (!(await applyFix(page, fix, count))) {
        schedule();
        return;
      }
    } finally {
      applying = false;
    }
    // So that the next undo key goes to the page.
    await showPage(page);
  }

  async function dismiss(list: number, index: number): Promise<void> {
    const click = clickedOpen(list, index);
    // The keyboard stays in the panel, for the writer to go on down the list.
    if (click !== undefined) {
      await source?.dismiss(click.listing.page, click.flag);
    }
  }

  async function openExample(
    list: number,
    index: number,
    number: number,
  ): Promise<void> {
    const click = clickedOpen(list, index);
    const example = openFlag?.example(number);
    if (click === undefined || example === undefined) return;
    const folder = workspace.getWorkspaceFolder(click.listing.page.uri);
    if (folder !== undefined) {
      await source?.openExample(folder.uri.fsPath, example);
    }
  }

  function act(received: Exclude<FromPanel, { kind: "ready" }>): Promise<void> {
    if (received.kind === "answer") {
      const { set, pair } = received;
      return (
        source?.pairs.answer(set, pair, received.answer) ?? Promise.resolve()
      );
    }
    if (received.kind === "review") return review(received.list);
    const { list, index } = received;
    switch (received.kind) {
      case "dismiss":
        return dismiss(list, index);
      case "go":
        return go(list, index);
      case "apply":
        return apply(list, index);
      case "open":
        return openExample(list, index, received.example);
    }
  }

  /**
   * Resolves with what the panel shows for the flag once its examples are
   * there, or with undefined when that won't happen.
   */
  function examplesOf(
    page: TextDocument,
    flag: PageFlag,
  ): Promise<PanelEvidence | undefined> {
    return new Promise((resolve) => {
      let wasOpen = false;
      const done = (evidence: PanelEvidence | undefined): void => {
        clearTimeout(limit);
        watching.delete(look);
        resolve(evidence);
      };
      const look = (): void => {
        if (source?.flags(page)?.includes(flag) !== true) {
          done(undefined);
          return;
        }
        if (opened()?.flag === flag) {
          wasOpen = true;
          const evidence = openFlag?.sentFor(flag);
          if (
            evidence !== undefined &&
            evidence.examples.note !== FINDING_EXAMPLES
          ) {
            done(evidence);
          }
          return;
        }
        // VS Code may not have said yet that the page is the active one, so
        // only a cursor seen elsewhere in it counts before the flag was open.
        const editor = window.activeTextEditor;
        if (wasOpen || (editor?.document === page && !isOn(editor, flag))) {
          done(undefined);
        }
      };
      const limit = setTimeout(done, EXAMPLES_LIMIT_MS, undefined);
      watching.add(look);
      refresh();
    });
  }

  async function reveal(argument: unknown): Promise<PanelEvidence | undefined> {
    const link = linkedFlag(argument);
    if (source === undefined || link === undefined) return undefined;
    const { address, index } = link;
    const page = workspace.textDocuments.find(
      (document) => document.uri.toString() === address,
    );
    if (page === undefined) return undefined;
    const flag = source.flags(page)?.[index];
    if (flag === undefined) return undefined;
    // Typing may move the flags, or Tulis be closed, while the page is shown.
    const stillThere = (): boolean => source?.flags(page)?.[index] === flag;
    const editor = await showPage(page);
    if (!stillThere()) return undefined;
    if (!isOn(editor, flag)) moveToFlag(editor, flag);
    chosen = flag;
    // A flag past the most that are listed can't be opened.
    if (!(await show()) || index >= MAX_PANEL_FLAGS) return undefined;
    return examplesOf(page, flag);
  }

  function receive(value: unknown): void {
    const received = parseFromPanel(value);
    if (received === undefined) return;
    if (received.kind === "ready") {
      // A page that has just loaded shows nothing.
      ready = view?.visible === true;
      sent = undefined;
      sentPairs = undefined;
      source?.pairs.show(undefined);
      refresh();
      if (ready) answer(true);
      return;
    }
    // Nothing is shown: an error could hold words from the page.
    act(received).catch(() => undefined);
  }

  function release(): void {
    for (const subscription of viewSubscriptions) subscription.dispose();
    viewSubscriptions = [];
    view = undefined;
    ready = false;
    sent = undefined;
    clearTimeout(timer);
    timer = undefined;
    openFlag?.show(undefined);
    source?.pairs.show(undefined);
    watch();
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
          openFlag?.show(undefined);
          source?.pairs.show(undefined);
          watch();
        }),
        resolved.onDidDispose(release),
        window.onDidChangeActiveTextEditor(schedule),
        // The word pairs are the open folder's, also with no page on screen.
        workspace.onDidChangeWorkspaceFolders(schedule),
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
      openFlag = createOpenFlagEvidence(
        started.evidence,
        (list, index, evidence) => {
          if (view !== undefined) {
            post(view, { kind: "evidence", list, index, evidence });
          }
          watch();
        },
      );
      schedule();
    },
    showPairs,
    show,
    // Nothing is shown: an error could hold words from the page.
    showEvidence: (argument) => reveal(argument).catch(() => undefined),
    dispose() {
      answer(false);
      source = undefined;
      release();
      sourceChanges?.dispose();
      openFlag?.dispose();
    },
  };
}
