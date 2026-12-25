// A small stand-in for the parts of VS Code's API that the extension uses.
// Tests load it in place of "vscode". It offers nothing else, so code that
// reaches for more fails. Its types come from the real API, so the two can't
// drift apart unnoticed.
import { extname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type * as vscode from "vscode";
import type { TextChange } from "../move-flags.js";
import type { PagePlace } from "../worker/messages.js";

export type Disposable = Pick<vscode.Disposable, "dispose">;

export interface FakeChannel extends Pick<
  vscode.LogOutputChannel,
  "info" | "warn" | "error" | "dispose"
> {
  // Written out, because the real one also has an outdated form.
  show(): void;
}

type CreateChannel = (
  ...args: Parameters<typeof vscode.window.createOutputChannel>
) => FakeChannel;

type CreateStatusBarItem = (
  ...args: Parameters<typeof vscode.window.createStatusBarItem>
) => FakeStatusBarItem;

type OnDidChangeExtensions = (
  ...args: Parameters<typeof vscode.extensions.onDidChange>
) => Disposable;

type RegisterCommand = (
  ...args: Parameters<typeof vscode.commands.registerCommand>
) => Disposable;

export interface ChannelRecord {
  readonly name: string;
  readonly options: unknown;
  readonly channel: FakeChannel;
  /** Every line, whatever its level. */
  readonly lines: string[];
  /** Every line with its level in front, as "warn: text". */
  readonly levels: string[];
  shown: number;
  disposed: boolean;
}

export interface CommandRecord {
  readonly id: string;
  readonly run: (...args: readonly unknown[]) => unknown;
  readonly registration: Disposable;
  disposed: boolean;
}

export type FakeStatusBarItem = Pick<
  vscode.StatusBarItem,
  | "name"
  | "text"
  | "tooltip"
  | "command"
  | "accessibilityInformation"
  | "show"
  | "hide"
  | "dispose"
>;

export interface StatusBarRecord {
  readonly alignment: vscode.StatusBarAlignment | undefined;
  readonly item: FakeStatusBarItem;
  shown: boolean;
  disposed: boolean;
}

export interface FakeFolder extends Pick<vscode.WorkspaceFolder, "name"> {
  readonly uri: Pick<vscode.Uri, "scheme" | "fsPath">;
}

export interface FolderChange {
  readonly added: readonly FakeFolder[];
  readonly removed: readonly FakeFolder[];
}

export type FakeExtension = Pick<
  vscode.Extension<unknown>,
  "isActive" | "exports" | "activate"
>;

export class Uri implements Pick<vscode.Uri, "scheme" | "fsPath" | "path"> {
  constructor(
    readonly scheme: string,
    readonly fsPath: string,
  ) {}

  static file(path: string): Uri {
    return new Uri("file", path);
  }

  static joinPath(base: Uri, ...parts: string[]): Uri {
    return new Uri(base.scheme, join(base.fsPath, ...parts));
  }

  /** The path with forward slashes, on every system. */
  get path(): string {
    return this.fsPath.split(sep).join("/");
  }

  toString(): string {
    const { href, pathname } = pathToFileURL(this.fsPath);
    return this.scheme === "file" ? href : `${this.scheme}:${pathname}`;
  }
}

export interface ErrorMessageRecord {
  readonly message: string;
  readonly buttons: readonly string[];
}

export class Position implements Pick<vscode.Position, "line" | "character"> {
  constructor(
    readonly line: number,
    readonly character: number,
  ) {}
}

export class Range {
  readonly start: Position;
  readonly end: Position;

  constructor(
    startLine: number,
    startCharacter: number,
    endLine: number,
    endCharacter: number,
  ) {
    this.start = new Position(startLine, startCharacter);
    this.end = new Position(endLine, endCharacter);
  }
}

/** A selection from the anchor to the cursor, which may run backwards. */
export class Selection extends Range {
  readonly anchor: Position;
  readonly active: Position;

  constructor(
    anchorLine: number,
    anchorCharacter: number,
    activeLine: number,
    activeCharacter: number,
  ) {
    const backwards =
      activeLine < anchorLine ||
      (activeLine === anchorLine && activeCharacter < anchorCharacter);
    if (backwards) {
      super(activeLine, activeCharacter, anchorLine, anchorCharacter);
    } else {
      super(anchorLine, anchorCharacter, activeLine, activeCharacter);
    }
    this.anchor = new Position(anchorLine, anchorCharacter);
    this.active = new Position(activeLine, activeCharacter);
  }
}

export const EndOfLine = {
  LF: 1,
  CRLF: 2,
} satisfies Record<keyof typeof vscode.EndOfLine, number>;

export const TextEditorRevealType = {
  Default: 0,
  InCenter: 1,
  InCenterIfOutsideViewport: 2,
  AtTop: 3,
} satisfies Record<keyof typeof vscode.TextEditorRevealType, number>;

/** Trusts nothing, as a real one does unless told otherwise. */
export class MarkdownString implements Pick<
  vscode.MarkdownString,
  "value" | "isTrusted" | "supportHtml" | "supportThemeIcons"
> {
  isTrusted?: boolean;
  supportHtml = false;
  supportThemeIcons = false;

  constructor(public value = "") {}
}

export class Hover {
  constructor(
    readonly contents: readonly MarkdownString[],
    readonly range?: Range,
  ) {}
}

export interface WebviewProviderRecord {
  readonly id: string;
  readonly provider: unknown;
  disposed: boolean;
}

export const webviewProviders: WebviewProviderRecord[] = [];

export class CodeActionKind implements Pick<vscode.CodeActionKind, "value"> {
  static readonly Empty = new CodeActionKind("");
  static readonly QuickFix = new CodeActionKind("quickfix");
  static readonly Refactor = new CodeActionKind("refactor");
  static readonly Source = new CodeActionKind("source");

  constructor(readonly value: string) {}

  contains(other: CodeActionKind): boolean {
    return (
      this.value === "" ||
      other.value === this.value ||
      other.value.startsWith(`${this.value}.`)
    );
  }
}

export interface Replacement {
  readonly uri: Uri;
  readonly range: Range;
  readonly newText: string;
}

export class WorkspaceEdit {
  readonly replacements: Replacement[] = [];

  replace(uri: Uri, range: Range, newText: string): void {
    this.replacements.push({ uri, range, newText });
  }
}

export class CodeAction implements Pick<vscode.CodeAction, "title"> {
  edit: WorkspaceEdit | undefined;
  command: vscode.Command | undefined;

  constructor(
    readonly title: string,
    readonly kind?: CodeActionKind,
  ) {}
}

export class ThemeColor {
  constructor(readonly id: string) {}
}

export const OverviewRulerLane = {
  Left: 1,
  Center: 2,
  Right: 4,
  Full: 7,
} satisfies Record<keyof typeof vscode.OverviewRulerLane, number>;

export const DecorationRangeBehavior = {
  OpenOpen: 0,
  ClosedClosed: 1,
  OpenClosed: 2,
  ClosedOpen: 3,
} satisfies Record<keyof typeof vscode.DecorationRangeBehavior, number>;

export type FakeDecorationType = Pick<
  vscode.TextEditorDecorationType,
  "key" | "dispose"
>;

export interface DecorationRecord {
  readonly options: vscode.DecorationRenderOptions;
  readonly type: FakeDecorationType;
  disposed: boolean;
}

/** An open page. Its text changes as it is edited, as a real one does. */
export interface FakeDocument extends Pick<
  vscode.TextDocument,
  "getText" | "isClosed" | "languageId" | "version"
> {
  readonly uri: Uri;
  /** As vscode.EndOfLine: 1 for \n, 2 for \r\n. */
  readonly eol: number;
}

export interface FakeEditor {
  readonly document: FakeDocument;
  /** As vscode.ViewColumn: 1 for the first. */
  readonly viewColumn: number | undefined;
  /** What is drawn in this editor now. */
  readonly drawn: Map<FakeDecorationType, readonly Range[]>;
  /** How many times anything was drawn. */
  draws: number;
  setDecorations(type: FakeDecorationType, ranges: readonly Range[]): void;
  /** The cursor, at the top of the page to begin with. */
  selection: Selection;
  /** Each time a part of the page was scrolled to. */
  readonly reveals: {
    readonly range: Range;
    readonly type: number | undefined;
  }[];
  revealRange(range: Range, type?: number): void;
}

export interface FakeTextChangeEvent {
  readonly document: FakeDocument;
  readonly contentChanges: readonly (TextChange &
    Pick<
      vscode.TextDocumentContentChangeEvent,
      "rangeOffset" | "rangeLength"
    >)[];
  /** As vscode.TextDocumentChangeReason: 1 for undo, 2 for redo. */
  readonly reason: number | undefined;
}

export const decorationTypes: DecorationRecord[] = [];
let visibleEditors: readonly FakeEditor[] = [];
const editorListeners = new Set<(editors: readonly FakeEditor[]) => void>();
const textListeners = new Set<(event: FakeTextChangeEvent) => void>();
const closeListeners = new Set<(document: FakeDocument) => void>();
const texts = new WeakMap<FakeDocument, string>();
const versions = new WeakMap<FakeDocument, number>();
let activeEditor: FakeEditor | undefined;
const activeListeners = new Set<(editor: FakeEditor | undefined) => void>();
type SelectionListener = (event: { readonly textEditor: FakeEditor }) => void;
const selectionListeners = new Set<SelectionListener>();
/** Each page that was asked to be shown, and where. */
export const shownDocuments: {
  readonly document: FakeDocument;
  readonly column: number | undefined;
}[] = [];

export const channels: ChannelRecord[] = [];
export const registered: CommandRecord[] = [];
export interface ProviderRecord {
  readonly kind: "hover" | "code actions";
  readonly selector: vscode.DocumentSelector;
  readonly provider: unknown;
  readonly metadata: unknown;
  disposed: boolean;
}

export const providers: ProviderRecord[] = [];
let openDocuments: FakeDocument[] = [];
/** The commands that were run by name, with what each was given. */
export const executed: {
  readonly id: string;
  readonly args: readonly unknown[];
}[] = [];
export const statusBarItems: StatusBarRecord[] = [];
export const errorMessages: ErrorMessageRecord[] = [];
export const informationMessages: ErrorMessageRecord[] = [];
/** The extensions that were looked up. */
export const lookups: string[] = [];
/** Each time the list of open folders was read. */
export const folderReads: string[] = [];

interface State {
  trusted: boolean;
  folders: readonly FakeFolder[] | undefined;
  extension: FakeExtension | undefined;
  /** The button "pressed" on the next message. */
  answer: string | undefined;
  /** When true, information messages are never closed. */
  silent: boolean;
  /** When true, information messages can't be shown. */
  failing: boolean;
}

/** What a test sets before, or while, the extension runs. */
export const state: State = {
  trusted: true,
  folders: undefined,
  extension: undefined,
  answer: undefined,
  silent: false,
  failing: false,
};

const trustListeners = new Set<() => void>();
const extensionListeners = new Set<() => void>();
const folderListeners = new Set<(change: FolderChange) => void>();

function listen<T>(listeners: Set<T>, listener: T): Disposable {
  listeners.add(listener);
  return {
    dispose: () => {
      listeners.delete(listener);
    },
  };
}

export function grantTrust(): void {
  state.trusted = true;
  for (const listener of [...trustListeners]) listener();
}

/** Says that the list of extensions changed. */
export function changeExtensions(): void {
  for (const listener of [...extensionListeners]) listener();
}

export function extensionListenerCount(): number {
  return extensionListeners.size;
}

export function changeFolders(change: Partial<FolderChange>): void {
  const added = change.added ?? [];
  const removed = change.removed ?? [];
  state.folders = [
    ...(state.folders ?? []).filter((folder) => !removed.includes(folder)),
    ...added,
  ];
  for (const listener of [...folderListeners]) listener({ added, removed });
}

const LINE_BREAKS = /\r\n|\r|\n/g;

function lineStarts(text: string): number[] {
  const breaks = [...text.matchAll(LINE_BREAKS)];
  return [0, ...breaks.map((found) => found.index + found[0].length)];
}

/** The place of an offset in a text, as VS Code counts it. */
export function placeAt(text: string, offset: number): Position {
  const starts = lineStarts(text);
  const line = starts.findLastIndex((start) => start <= offset);
  return new Position(line, offset - (starts[line] ?? 0));
}

/** The offset of a place in a text. Throws for a place that is not in it. */
export function offsetAt(text: string, place: PagePlace): number {
  const start = lineStarts(text)[place.line];
  const length = text.split(LINE_BREAKS)[place.line]?.length;
  if (start === undefined || length === undefined || place.character > length) {
    throw new Error("No such place in the text.");
  }
  return start + place.character;
}

/** As VS Code reads a place: one past the end of a line or page is at the end. */
function clampedOffset(text: string, place: PagePlace): number {
  const start = lineStarts(text)[place.line];
  const line = text.split(LINE_BREAKS)[place.line];
  if (start === undefined || line === undefined) return text.length;
  return start + Math.min(place.character, line.length);
}

const LANGUAGES: Readonly<Record<string, string>> = {
  ".md": "markdown",
  ".mdx": "mdx",
};

export function openPage(
  text: string,
  name = "page.md",
  { scheme = "file" }: { readonly scheme?: string } = {},
): FakeDocument {
  const document: FakeDocument = {
    uri: new Uri(scheme, resolve(name)),
    get isClosed() {
      return !openDocuments.includes(document);
    },
    languageId: LANGUAGES[extname(name)] ?? "plaintext",
    get version() {
      return versions.get(document) ?? 1;
    },
    getText: (range) => {
      const whole = texts.get(document) ?? "";
      if (range === undefined) return whole;
      return whole.slice(
        clampedOffset(whole, range.start),
        clampedOffset(whole, range.end),
      );
    },
    get eol() {
      return document.getText().includes("\r\n") ? 2 : 1;
    },
  };
  texts.set(document, text);
  openDocuments.push(document);
  return document;
}

/**
 * Makes these the visible editors, one new editor each, as switching tabs
 * does. Name a page twice for a split editor, and none to hide every page.
 */
export function showPages(...documents: FakeDocument[]): FakeEditor[] {
  const editors = documents.map((document, index) => {
    const editor: FakeEditor = {
      document,
      viewColumn: index + 1,
      drawn: new Map(),
      draws: 0,
      setDecorations: (type, ranges) => {
        editor.drawn.set(type, ranges);
        editor.draws += 1;
      },
      selection: new Selection(0, 0, 0, 0),
      reveals: [],
      revealRange: (range, type) => {
        editor.reveals.push({ range, type });
      },
    };
    return editor;
  });
  visibleEditors = editors;
  for (const listener of [...editorListeners]) listener(editors);
  focusEditor(editors[0]);
  return editors;
}

/** Makes this the active editor, or none. */
export function focusEditor(editor: FakeEditor | undefined): void {
  activeEditor = editor;
  for (const listener of [...activeListeners]) listener(editor);
}

/** Puts the cursor at a place, as a click or an arrow key does. */
export function moveCursor(
  editor: FakeEditor,
  line: number,
  character: number,
): void {
  editor.selection = new Selection(line, character, line, character);
  for (const listener of [...selectionListeners]) {
    listener({ textEditor: editor });
  }
}

export interface FakeWebview extends Pick<
  vscode.Webview,
  "html" | "options" | "cspSource"
> {
  asWebviewUri(uri: Uri): Uri;
  onDidReceiveMessage(listener: (message: unknown) => void): Disposable;
  postMessage(message: unknown): Thenable<boolean>;
}

export interface FakeWebviewView {
  readonly webview: FakeWebview;
  readonly visible: boolean;
  badge?: vscode.ViewBadge | undefined;
  onDidChangeVisibility(listener: () => void): Disposable;
  onDidDispose(listener: () => void): Disposable;
}

export interface WebviewViewRecord {
  readonly view: FakeWebviewView;
  /** Every message posted to the page, seen or not. */
  readonly posted: unknown[];
  /** Says that the page sent a message. */
  receive(message: unknown): void;
  setVisible(visible: boolean): void;
  dispose(): void;
  listenerCount(): number;
}

/** A side panel view that is on screen. */
export function createWebviewView(): WebviewViewRecord {
  const messageListeners = new Set<(message: unknown) => void>();
  const visibilityListeners = new Set<() => void>();
  const disposeListeners = new Set<() => void>();
  const posted: unknown[] = [];
  let visible = true;
  const view: FakeWebviewView = {
    webview: {
      html: "",
      options: {},
      cspSource: "https://webview.test",
      asWebviewUri: (uri) => new Uri("webview", uri.fsPath),
      onDidReceiveMessage: (listener) => listen(messageListeners, listener),
      postMessage: (message) => {
        posted.push(message);
        return Promise.resolve(visible);
      },
    },
    get visible() {
      return visible;
    },
    badge: undefined,
    onDidChangeVisibility: (listener) => listen(visibilityListeners, listener),
    onDidDispose: (listener) => listen(disposeListeners, listener),
  };
  return {
    view,
    posted,
    receive(message) {
      for (const listener of [...messageListeners]) listener(message);
    },
    setVisible(next) {
      visible = next;
      for (const listener of [...visibilityListeners]) listener();
    },
    dispose() {
      visible = false;
      for (const listener of [...disposeListeners]) listener();
    },
    listenerCount: () =>
      messageListeners.size + visibilityListeners.size + disposeListeners.size,
  };
}

/**
 * Makes changes to a page in one event. Every range is in the text before the
 * event. Line breaks in new text become the page's own, as in VS Code.
 */
export function editPage(
  document: FakeDocument,
  changes: readonly TextChange[],
  reason?: number,
): void {
  const before = document.getText();
  const lineEnding = before.includes("\r\n") ? "\r\n" : "\n";
  const contentChanges = changes.map(({ range, text }) => {
    const rangeOffset = offsetAt(before, range.start);
    return {
      range,
      rangeOffset,
      rangeLength: offsetAt(before, range.end) - rangeOffset,
      text: text.replace(LINE_BREAKS, lineEnding),
    };
  });
  // From the last to the first, so that earlier offsets stay right.
  const ordered = [...contentChanges].sort(
    (first, second) =>
      second.rangeOffset - first.rangeOffset ||
      second.rangeLength - first.rangeLength,
  );
  let after = before;
  let limit = before.length;
  for (const { rangeOffset, rangeLength, text } of ordered) {
    if (rangeOffset + rangeLength > limit) {
      throw new Error("The changes overlap.");
    }
    limit = rangeOffset;
    after =
      after.slice(0, rangeOffset) +
      text +
      after.slice(rangeOffset + rangeLength);
  }
  texts.set(document, after);
  versions.set(document, document.version + 1);
  for (const listener of [...textListeners]) {
    listener({ document, contentChanges, reason });
  }
}

/**
 * Switches the page between \n and \r\n. As in VS Code, the event holds one
 * change that replaces the whole page. `text` is the page's new text, for a
 * page whose words change in the same event.
 */
export function changeLineEndings(
  document: FakeDocument,
  text = document.getText(),
): void {
  const before = document.getText();
  const lineEnding = before.includes("\r\n") ? "\n" : "\r\n";
  const after = text.replace(LINE_BREAKS, lineEnding);
  const { line, character } = placeAt(before, before.length);
  const change = {
    range: new Range(0, 0, line, character),
    rangeOffset: 0,
    rangeLength: before.length,
    text: after,
  };
  texts.set(document, after);
  versions.set(document, document.version + 1);
  for (const listener of [...textListeners]) {
    listener({ document, contentChanges: [change], reason: undefined });
  }
}

/** Says that VS Code closed the page. Its editors are left as they are. */
export function closePage(document: FakeDocument): void {
  openDocuments = openDocuments.filter((open) => open !== document);
  for (const listener of [...closeListeners]) listener(document);
}

export function pageListenerCount(): number {
  return (
    editorListeners.size +
    activeListeners.size +
    selectionListeners.size +
    textListeners.size +
    closeListeners.size
  );
}

/** Forgets what earlier tests created. */
export function reset(): void {
  for (const list of [
    channels,
    registered,
    executed,
    providers,
    statusBarItems,
    errorMessages,
    informationMessages,
    lookups,
    folderReads,
    shownDocuments,
    webviewProviders,
  ]) {
    list.length = 0;
  }
  Object.assign(state, {
    trusted: true,
    folders: undefined,
    extension: undefined,
    answer: undefined,
    silent: false,
    failing: false,
  } satisfies State);
  trustListeners.clear();
  folderListeners.clear();
  extensionListeners.clear();
  decorationTypes.length = 0;
  visibleEditors = [];
  openDocuments = [];
  editorListeners.clear();
  textListeners.clear();
  closeListeners.clear();
  activeEditor = undefined;
  activeListeners.clear();
  selectionListeners.clear();
}

export const StatusBarAlignment = {
  Left: 1,
  Right: 2,
} satisfies Record<keyof typeof vscode.StatusBarAlignment, number>;

export const window = {
  createOutputChannel(name, options) {
    const write =
      (level: string) =>
      (...parts: unknown[]) => {
        const line = parts.map(String).join(" ");
        record.lines.push(line);
        record.levels.push(`${level}: ${line}`);
      };
    const record: ChannelRecord = {
      name,
      options,
      lines: [],
      levels: [],
      shown: 0,
      disposed: false,
      channel: {
        info: write("info"),
        warn: write("warn"),
        error: write("error"),
        show: () => {
          record.shown += 1;
        },
        dispose: () => {
          record.disposed = true;
        },
      },
    };
    channels.push(record);
    return record.channel;
  },
  createStatusBarItem(...[first]) {
    // Without an id, the first argument is the side.
    const alignment = typeof first === "number" ? first : undefined;
    const record: StatusBarRecord = {
      alignment,
      shown: false,
      disposed: false,
      item: {
        name: undefined,
        text: "",
        tooltip: undefined,
        command: undefined,
        accessibilityInformation: undefined,
        show: () => {
          record.shown = true;
        },
        hide: () => {
          record.shown = false;
        },
        dispose: () => {
          record.disposed = true;
          record.shown = false;
        },
      },
    };
    statusBarItems.push(record);
    return record.item;
  },
  showErrorMessage(message: string, ...buttons: string[]) {
    errorMessages.push({ message, buttons });
    return Promise.resolve(state.answer);
  },
  showInformationMessage(message: string, ...buttons: string[]) {
    informationMessages.push({ message, buttons });
    if (state.failing) return Promise.reject(new Error("closed"));
    return state.silent
      ? new Promise<string | undefined>(() => undefined)
      : Promise.resolve(state.answer);
  },
  get activeTextEditor() {
    return activeEditor;
  },
  onDidChangeActiveTextEditor(
    listener: (editor: FakeEditor | undefined) => void,
  ) {
    return listen(activeListeners, listener);
  },
  onDidChangeTextEditorSelection(listener: SelectionListener) {
    return listen(selectionListeners, listener);
  },
  /** Focuses the page where it is on screen, or else opens it. */
  showTextDocument(document: FakeDocument, column?: number) {
    shownDocuments.push({ document, column });
    const open = visibleEditors.find(
      (editor) =>
        editor.document === document &&
        (column === undefined || editor.viewColumn === column),
    );
    if (open !== undefined) {
      focusEditor(open);
      return Promise.resolve(open);
    }
    const [editor] = showPages(document);
    return editor === undefined
      ? Promise.reject(new Error("No editor."))
      : Promise.resolve(editor);
  },
  registerWebviewViewProvider(id, provider) {
    const record: WebviewProviderRecord = { id, provider, disposed: false };
    webviewProviders.push(record);
    return {
      dispose: () => {
        record.disposed = true;
      },
    };
  },
  createTextEditorDecorationType(options) {
    const record: DecorationRecord = {
      options,
      disposed: false,
      type: {
        key: `decoration-${String(decorationTypes.length)}`,
        dispose: () => {
          record.disposed = true;
        },
      },
    };
    decorationTypes.push(record);
    return record.type;
  },
  get visibleTextEditors() {
    return visibleEditors;
  },
  onDidChangeVisibleTextEditors(
    listener: (editors: readonly FakeEditor[]) => void,
  ) {
    return listen(editorListeners, listener);
  },
} satisfies {
  createOutputChannel: CreateChannel;
  createStatusBarItem: CreateStatusBarItem;
  showErrorMessage: (
    message: string,
    ...buttons: string[]
  ) => Thenable<string | undefined>;
  showInformationMessage: (
    message: string,
    ...buttons: string[]
  ) => Thenable<string | undefined>;
  activeTextEditor: FakeEditor | undefined;
  onDidChangeActiveTextEditor: (
    listener: (editor: FakeEditor | undefined) => void,
  ) => Disposable;
  onDidChangeTextEditorSelection: (listener: SelectionListener) => Disposable;
  showTextDocument: (
    document: FakeDocument,
    column?: number,
  ) => Thenable<FakeEditor>;
  registerWebviewViewProvider: (
    ...args: Parameters<typeof vscode.window.registerWebviewViewProvider>
  ) => Disposable;
  createTextEditorDecorationType: (
    ...args: Parameters<typeof vscode.window.createTextEditorDecorationType>
  ) => FakeDecorationType;
  visibleTextEditors: readonly FakeEditor[];
  onDidChangeVisibleTextEditors: (
    listener: (editors: readonly FakeEditor[]) => void,
  ) => Disposable;
};

export const commands = {
  registerCommand(id, run) {
    const record: CommandRecord = {
      id,
      run,
      disposed: false,
      registration: {
        dispose: () => {
          record.disposed = true;
        },
      },
    };
    registered.push(record);
    return record.registration;
  },
  executeCommand(id: string, ...args: unknown[]) {
    executed.push({ id, args });
    return Promise.resolve(undefined);
  },
} satisfies {
  registerCommand: RegisterCommand;
  executeCommand: (id: string, ...args: unknown[]) => Thenable<unknown>;
};

export const workspace = {
  get isTrusted() {
    return state.trusted;
  },
  get workspaceFolders() {
    folderReads.push("workspaceFolders");
    return state.folders;
  },
  /** The deepest open folder that holds the address, as in VS Code. */
  getWorkspaceFolder(uri: Uri): FakeFolder | undefined {
    folderReads.push("getWorkspaceFolder");
    const holding = (state.folders ?? []).filter(
      (folder) =>
        folder.uri.scheme === uri.scheme &&
        uri.fsPath.startsWith(folder.uri.fsPath + sep),
    );
    return holding.sort(
      (first, second) => second.uri.fsPath.length - first.uri.fsPath.length,
    )[0];
  },
  onDidGrantWorkspaceTrust(listener: () => void) {
    return listen(trustListeners, listener);
  },
  onDidChangeWorkspaceFolders(listener: (change: FolderChange) => void) {
    return listen(folderListeners, listener);
  },
  onDidChangeTextDocument(listener: (event: FakeTextChangeEvent) => void) {
    return listen(textListeners, listener);
  },
  onDidCloseTextDocument(listener: (document: FakeDocument) => void) {
    return listen(closeListeners, listener);
  },
  get textDocuments(): readonly FakeDocument[] {
    return openDocuments;
  },
};

function addProvider(
  kind: ProviderRecord["kind"],
  selector: vscode.DocumentSelector,
  provider: unknown,
  metadata?: unknown,
): Disposable {
  const record = { kind, selector, provider, metadata, disposed: false };
  providers.push(record);
  return {
    dispose: () => {
      record.disposed = true;
    },
  };
}

export const languages = {
  registerHoverProvider(selector, provider) {
    return addProvider("hover", selector, provider);
  },
  registerCodeActionsProvider(selector, provider, metadata) {
    return addProvider("code actions", selector, provider, metadata);
  },
} satisfies {
  registerHoverProvider: (
    ...args: Parameters<typeof vscode.languages.registerHoverProvider>
  ) => Disposable;
  registerCodeActionsProvider: (
    ...args: Parameters<typeof vscode.languages.registerCodeActionsProvider>
  ) => Disposable;
};

export const extensions = {
  getExtension(id: string) {
    lookups.push(id);
    return state.extension;
  },
  onDidChange(listener: () => void) {
    return listen(extensionListeners, listener);
  },
} satisfies {
  getExtension: (id: string) => FakeExtension | undefined;
  onDidChange: OnDidChangeExtensions;
};
