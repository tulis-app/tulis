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

export class Uri implements Pick<
  vscode.Uri,
  "scheme" | "fsPath" | "path" | "query"
> {
  constructor(
    readonly scheme: string,
    readonly fsPath: string,
    readonly query = "",
  ) {}

  static from({
    scheme,
    path,
    query,
  }: Parameters<typeof vscode.Uri.from>[0]): Uri {
    return new Uri(scheme, path ?? "", query);
  }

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
    if (this.scheme === "file") return href;
    const query = this.query && `?${encodeURIComponent(this.query)}`;
    return `${this.scheme}:${pathname}${query}`;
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
  isTrusted?: Exclude<vscode.MarkdownString["isTrusted"], undefined>;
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
  /** Set for a change the writer has to tick. */
  readonly metadata?: vscode.WorkspaceEditEntryMetadata;
}

/** The change preview, with every row unticked. It stays open until answered. */
export interface Preview {
  readonly rows: readonly Replacement[];
  /** Ticks these rows and presses Apply. */
  apply(...ticked: number[]): void;
  discard(): void;
}

export class WorkspaceEdit {
  readonly replacements: Replacement[] = [];

  replace(
    uri: Uri,
    range: Range,
    newText: string,
    metadata?: vscode.WorkspaceEditEntryMetadata,
  ): void {
    this.replacements.push(
      metadata === undefined
        ? { uri, range, newText }
        : { uri, range, newText, metadata },
    );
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

export const ViewColumn = {
  Active: -1,
  Beside: -2,
  One: 1,
  Two: 2,
  Three: 3,
  Four: 4,
  Five: 5,
  Six: 6,
  Seven: 7,
  Eight: 8,
  Nine: 9,
} satisfies Record<keyof typeof vscode.ViewColumn, number>;

export interface ShowOptions {
  readonly viewColumn?: number;
  readonly preserveFocus?: boolean;
  readonly preview?: boolean;
  readonly selection?: Range;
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
  readonly options?: ShowOptions;
}[] = [];

/** The saved files that are not open, by path. */
export const files = new Map<string, string>();
type CancelState = Pick<vscode.CancellationToken, "isCancellationRequested">;

/** Calls its listeners in turn, until it is disposed. */
export class EventEmitter<T> implements Pick<
  vscode.EventEmitter<T>,
  "event" | "fire" | "dispose"
> {
  private readonly listeners = new Set<(value: T) => unknown>();

  readonly event = (listener: (value: T) => unknown): Disposable =>
    listen(this.listeners, listener);

  fire(value: T): void {
    for (const listener of [...this.listeners]) listener(value);
  }

  dispose(): void {
    this.listeners.clear();
  }
}

/** A content provider, as far as the stand-in calls it. */
interface ContentProvider {
  provideTextDocumentContent(
    uri: Uri,
    token: CancelState,
  ): vscode.ProviderResult<string>;
}

const NEVER_CANCELLED: CancelState = { isCancellationRequested: false };
const contentProviders = new Map<string, ContentProvider>();
/** Every change that was asked for, whether it was made or not. */
export const appliedEdits: WorkspaceEdit[] = [];
/** Every change preview that was opened, answered or not. */
export const previews: Preview[] = [];
/** Turns down the preview that is still open, when a new one takes its place. */
let dropPreview: (() => void) | undefined;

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
/** How often the writer was asked to pick a folder. */
export let folderPicks = 0;
const settingListeners = new Set<(change: SettingsChange) => void>();

interface SettingsChange {
  affectsConfiguration(section: string): boolean;
}

/** Says that these settings changed, after `state` was given their values. */
export function changeSettings(...names: string[]): void {
  const change = {
    affectsConfiguration: (section: string) => names.includes(section),
  };
  for (const listener of [...settingListeners]) listener(change);
}

export class Diagnostic {
  source: string | undefined;

  constructor(
    readonly range: Range,
    readonly message: string,
    readonly severity: number,
  ) {}
}

export const DiagnosticSeverity = {
  Error: 0,
  Warning: 1,
  Information: 2,
  Hint: 3,
} satisfies Record<keyof typeof vscode.DiagnosticSeverity, number>;

export interface DiagnosticsRecord {
  readonly name: string | undefined;
  /** What is listed now, by page address. */
  readonly listed: Map<string, readonly Diagnostic[]>;
  /** How many times a page's list was set or removed. */
  changes: number;
  disposed: boolean;
}

/** Each collection of diagnostics that was made. */
export const diagnosticCollections: DiagnosticsRecord[] = [];

/** Each quick pick that was shown. */
export const quickPicks: {
  readonly items: readonly vscode.QuickPickItem[];
  readonly options: vscode.QuickPickOptions;
}[] = [];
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
  /** Settings by their full name; a folder's own go in `folderSettings`. */
  settings: Record<string, unknown>;
  /** Settings of a folder, by its path. */
  folderSettings: Record<string, Record<string, unknown>>;
  /** The folder picked in the next folder pick; undefined closes it. */
  pickedFolder: FakeFolder | undefined;
  /** The row picked in the next quick pick; undefined closes it. */
  pick: number | undefined;
  /** When true, information messages are never closed. */
  silent: boolean;
  /** When true, information messages can't be shown. */
  failing: boolean;
  /** When true, changes to pages are turned down. */
  refusesEdits: boolean;
}

/** What a test sets before, or while, the extension runs. */
export const state: State = {
  trusted: true,
  folders: undefined,
  extension: undefined,
  answer: undefined,
  pick: undefined,
  settings: {},
  folderSettings: {},
  pickedFolder: undefined,
  silent: false,
  failing: false,
  refusesEdits: false,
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
  return addDocument(new Uri(scheme, resolve(name)), text);
}

function addDocument(uri: Uri, text: string): FakeDocument {
  const document: FakeDocument = {
    uri,
    get isClosed() {
      return !openDocuments.includes(document);
    },
    languageId: LANGUAGES[extname(uri.fsPath)] ?? "plaintext",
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
  const editors = documents.map((document, index) =>
    makeEditor(document, index + 1),
  );
  setVisibleEditors(editors);
  focusEditor(editors[0]);
  return editors;
}

function makeEditor(document: FakeDocument, viewColumn: number): FakeEditor {
  const editor: FakeEditor = {
    document,
    viewColumn,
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
}

function setVisibleEditors(editors: readonly FakeEditor[]): void {
  visibleEditors = editors;
  for (const listener of [...editorListeners]) listener(editors);
}

/**
 * Shows a page in one column and leaves the others as they are. "Beside" is
 * the column after the active one.
 */
function showInColumn(
  document: FakeDocument,
  { viewColumn, preserveFocus, selection }: ShowOptions,
): FakeEditor {
  const active = activeEditor?.viewColumn ?? 1;
  const column =
    viewColumn === ViewColumn.Beside ? active + 1 : (viewColumn ?? active);
  let editor = visibleEditors.find(
    (open) => open.document === document && open.viewColumn === column,
  );
  const wasOpen = editor !== undefined;
  if (editor === undefined) {
    editor = makeEditor(document, column);
    const others = visibleEditors.filter((open) => open.viewColumn !== column);
    setVisibleEditors([...others, editor]);
  }
  if (selection !== undefined) {
    const { start, end } = selection;
    editor.selection = new Selection(
      start.line,
      start.character,
      end.line,
      end.character,
    );
    // A new editor starts at its place; only one that was there moves to it.
    if (wasOpen) tellSelection(editor);
  }
  // Keeping the focus means keeping the column, whatever it shows now.
  const inActiveColumn = column === activeEditor?.viewColumn;
  if (preserveFocus !== true || (inActiveColumn && editor !== activeEditor)) {
    focusEditor(editor);
  }
  return editor;
}

/** Makes this the active editor, or none. */
export function focusEditor(editor: FakeEditor | undefined): void {
  activeEditor = editor;
  for (const listener of [...activeListeners]) listener(editor);
}

function tellSelection(editor: FakeEditor): void {
  for (const listener of [...selectionListeners]) {
    listener({ textEditor: editor });
  }
}

/** Puts the cursor at a place, as a click or an arrow key does. */
export function moveCursor(
  editor: FakeEditor,
  line: number,
  character: number,
): void {
  editor.selection = new Selection(line, character, line, character);
  tellSelection(editor);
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

/** A workspace's memory, which a test can keep from one start to the next. */
export function createMemento(saved = new Map<string, unknown>()) {
  return {
    saved,
    get: (key: string): unknown => saved.get(key),
    update: (key: string, value: unknown): Promise<void> => {
      saved.set(key, value);
      return Promise.resolve();
    },
  };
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
    appliedEdits,
    previews,
    quickPicks,
    diagnosticCollections,
    webviewPanels,
  ]) {
    list.length = 0;
  }
  Object.assign(state, {
    trusted: true,
    folders: undefined,
    extension: undefined,
    answer: undefined,
    pick: undefined,
    settings: {},
    folderSettings: {},
    pickedFolder: undefined,
    silent: false,
    failing: false,
    refusesEdits: false,
  } satisfies State);
  folderPicks = 0;
  serializers.clear();
  settingListeners.clear();
  files.clear();
  contentProviders.clear();
  dropPreview = undefined;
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
  showQuickPick<T extends vscode.QuickPickItem>(
    items: readonly T[],
    options: vscode.QuickPickOptions,
  ) {
    quickPicks.push({ items, options });
    return Promise.resolve(
      state.pick === undefined ? undefined : items[state.pick],
    );
  },
  createWebviewPanel(
    viewType: string,
    title: string,
    column: number,
    options: unknown,
  ) {
    const record = createPanel(viewType, title, column, options);
    webviewPanels.push(record);
    return record.panel;
  },
  registerWebviewPanelSerializer(viewType: string, serializer: unknown) {
    serializers.set(viewType, serializer);
    return {
      dispose: () => {
        serializers.delete(viewType);
      },
    };
  },
  showWorkspaceFolderPick() {
    folderPicks += 1;
    return Promise.resolve(state.pickedFolder);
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
  showTextDocument(document: FakeDocument, where?: number | ShowOptions) {
    if (typeof where === "object") {
      const column = where.viewColumn;
      shownDocuments.push({ document, column, options: where });
      return Promise.resolve(showInColumn(document, where));
    }
    const column = where;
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
  showQuickPick: <T extends vscode.QuickPickItem>(
    items: readonly T[],
    options: vscode.QuickPickOptions,
  ) => Thenable<T | undefined>;
  createWebviewPanel: (
    viewType: string,
    title: string,
    column: number,
    options: unknown,
  ) => FakeWebviewPanel;
  registerWebviewPanelSerializer: (
    viewType: string,
    serializer: unknown,
  ) => Disposable;
  showWorkspaceFolderPick: () => Thenable<FakeFolder | undefined>;
  activeTextEditor: FakeEditor | undefined;
  onDidChangeActiveTextEditor: (
    listener: (editor: FakeEditor | undefined) => void,
  ) => Disposable;
  onDidChangeTextEditorSelection: (listener: SelectionListener) => Disposable;
  showTextDocument: (
    document: FakeDocument,
    where?: number | ShowOptions,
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
  getConfiguration(section: string, scope?: Uri) {
    const folder = Object.keys(state.folderSettings).find((path) =>
      scope?.fsPath.startsWith(path + sep),
    );
    return {
      get(name: string): unknown {
        const key = `${section}.${name}`;
        const own =
          folder === undefined ? undefined : state.folderSettings[folder];
        return own !== undefined && key in own ? own[key] : state.settings[key];
      },
    };
  },
  onDidChangeConfiguration(listener: (change: SettingsChange) => void) {
    return listen(settingListeners, listener);
  },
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
  applyEdit(edit: WorkspaceEdit): Promise<boolean> {
    appliedEdits.push(edit);
    if (state.refusesEdits) return Promise.resolve(false);
    const confirm = edit.replacements.some(
      ({ metadata }) => metadata?.needsConfirmation === true,
    );
    if (confirm) return openPreview(edit.replacements);
    makeChanges(edit.replacements);
    return Promise.resolve(true);
  },
  /** The open page at this address, or else one opened for it. */
  async openTextDocument(uri: Uri): Promise<FakeDocument> {
    const address = uri.toString();
    const open = openDocuments.find(
      (document) => document.uri.toString() === address,
    );
    if (open !== undefined) return open;
    const text =
      uri.scheme === "file"
        ? files.get(uri.fsPath)
        : await contentProviders
            .get(uri.scheme)
            ?.provideTextDocumentContent(uri, NEVER_CANCELLED);
    if (typeof text !== "string") throw new Error("No such page.");
    return addDocument(uri, text);
  },
  registerTextDocumentContentProvider(
    scheme: string,
    provider: vscode.TextDocumentContentProvider,
  ): Disposable {
    contentProviders.set(scheme, provider);
    const changes = provider.onDidChange?.((uri) => {
      void refill(uri.toString(), provider);
    });
    return {
      dispose: () => {
        contentProviders.delete(scheme);
        changes?.dispose();
      },
    };
  },
};

function makeChanges(replacements: readonly Replacement[]): void {
  for (const document of openDocuments) {
    const address = document.uri.toString();
    const changes = replacements
      .filter(({ uri }) => uri.toString() === address)
      .map(({ range, newText }) => ({ range, text: newText }));
    if (changes.length > 0) editPage(document, changes);
  }
}

/**
 * As VS Code does it: Apply puts the ticked rows in as one change, and refuses
 * when a page has changed since the preview opened.
 */
function openPreview(rows: readonly Replacement[]): Promise<boolean> {
  dropPreview?.();
  const opened = openDocuments.map((document) => ({
    document,
    version: document.version,
  }));
  const changed = () =>
    opened.some(
      ({ document, version }) =>
        document.version !== version &&
        rows.some(({ uri }) => uri.toString() === document.uri.toString()),
    );
  return new Promise((resolve) => {
    dropPreview = () => {
      resolve(false);
    };
    previews.push({
      rows,
      apply(...ticked) {
        const chosen = rows.filter((_row, index) => ticked.includes(index));
        const refused = chosen.length === 0 || changed();
        if (!refused) makeChanges(chosen);
        resolve(!refused);
      },
      discard() {
        resolve(false);
      },
    });
  });
}

/**
 * Asks a provider again for a page that is open, and puts the new text in
 * later on, as VS Code does. A page that is not open is left alone.
 */
async function refill(
  address: string,
  provider: ContentProvider,
): Promise<void> {
  const document = openDocuments.find(({ uri }) => uri.toString() === address);
  if (document === undefined) return;
  const text = await provider.provideTextDocumentContent(
    document.uri,
    NEVER_CANCELLED,
  );
  await new Promise((resolve) => setTimeout(resolve));
  const before = document.getText();
  if (typeof text !== "string" || text === before) return;
  const { line, character } = placeAt(before, before.length);
  editPage(document, [{ range: new Range(0, 0, line, character), text }]);
}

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

export interface FakeWebviewPanel {
  title: string;
  iconPath: Uri | undefined;
  readonly webview: FakeWebview;
  readonly visible: boolean;
  reveal(): void;
  onDidChangeViewState(listener: () => void): Disposable;
  onDidDispose(listener: () => void): Disposable;
  dispose(): void;
}

export interface WebviewPanelRecord {
  readonly viewType: string;
  readonly column: number;
  readonly options: unknown;
  readonly panel: FakeWebviewPanel;
  /** Every message posted to the page. */
  readonly posted: unknown[];
  revealed: number;
  disposed: boolean;
  /** Says that the page sent a message. */
  receive(message: unknown): void;
  setVisible(visible: boolean): void;
}

export const webviewPanels: WebviewPanelRecord[] = [];
export const serializers = new Map<string, unknown>();

/** A page in the editor area, on screen. */
export function createPanel(
  viewType: string,
  title: string,
  column = 1,
  options: unknown = {},
): WebviewPanelRecord {
  const messageListeners = new Set<(message: unknown) => void>();
  const stateListeners = new Set<() => void>();
  const disposeListeners = new Set<() => void>();
  const posted: unknown[] = [];
  let visible = true;
  const record: WebviewPanelRecord = {
    viewType,
    column,
    options,
    posted,
    revealed: 0,
    disposed: false,
    panel: {
      title,
      iconPath: undefined,
      webview: {
        html: "",
        options: {},
        cspSource: "https://webview.test",
        asWebviewUri: (uri) => new Uri("webview", uri.fsPath),
        onDidReceiveMessage: (listener) => listen(messageListeners, listener),
        postMessage: (message) => {
          posted.push(message);
          return Promise.resolve(true);
        },
      },
      get visible() {
        return visible;
      },
      reveal: () => {
        record.revealed += 1;
        record.setVisible(true);
      },
      onDidChangeViewState: (listener) => listen(stateListeners, listener),
      onDidDispose: (listener) => listen(disposeListeners, listener),
      dispose: () => {
        if (record.disposed) return;
        record.disposed = true;
        visible = false;
        for (const listener of [...disposeListeners]) listener();
      },
    },
    receive(message) {
      for (const listener of [...messageListeners]) listener(message);
    },
    setVisible(next) {
      visible = next;
      for (const listener of [...stateListeners]) listener();
    },
  };
  return record;
}

export const languages = {
  createDiagnosticCollection(name?: string) {
    const record: DiagnosticsRecord = {
      name,
      listed: new Map(),
      changes: 0,
      disposed: false,
    };
    diagnosticCollections.push(record);
    return {
      set(uri: Uri, problems: readonly Diagnostic[]) {
        record.listed.set(uri.toString(), problems);
        record.changes += 1;
      },
      delete(uri: Uri) {
        record.listed.delete(uri.toString());
        record.changes += 1;
      },
      dispose() {
        record.listed.clear();
        record.disposed = true;
      },
    };
  },
  registerHoverProvider(selector, provider) {
    return addProvider("hover", selector, provider);
  },
  registerCodeActionsProvider(selector, provider, metadata) {
    return addProvider("code actions", selector, provider, metadata);
  },
} satisfies {
  createDiagnosticCollection: (name?: string) => unknown;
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
