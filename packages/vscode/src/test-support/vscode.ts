// A small stand-in for the parts of VS Code's API that the extension uses.
// Tests load it in place of "vscode". It offers nothing else, so code that
// reaches for more fails. Its types come from the real API, so the two can't
// drift apart unnoticed.
import { extname, resolve, sep } from "node:path";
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

export class Uri implements Pick<vscode.Uri, "scheme" | "fsPath"> {
  constructor(
    readonly scheme: string,
    readonly fsPath: string,
  ) {}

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
  "getText" | "languageId" | "version"
> {
  readonly uri: Uri;
  /** As vscode.EndOfLine: 1 for \n, 2 for \r\n. */
  readonly eol: number;
}

export interface FakeEditor {
  readonly document: FakeDocument;
  /** What is drawn in this editor now. */
  readonly drawn: Map<FakeDecorationType, readonly Range[]>;
  /** How many times anything was drawn. */
  draws: number;
  setDecorations(type: FakeDecorationType, ranges: readonly Range[]): void;
}

export interface FakeTextChangeEvent {
  readonly document: FakeDocument;
  readonly contentChanges: readonly (TextChange &
    Pick<
      vscode.TextDocumentContentChangeEvent,
      "rangeOffset" | "rangeLength"
    >)[];
  readonly reason: vscode.TextDocumentChangeReason | undefined;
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

export const channels: ChannelRecord[] = [];
export const registered: CommandRecord[] = [];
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
    languageId: LANGUAGES[extname(name)] ?? "plaintext",
    get version() {
      return versions.get(document) ?? 1;
    },
    getText: () => texts.get(document) ?? "",
    get eol() {
      return document.getText().includes("\r\n") ? 2 : 1;
    },
  };
  texts.set(document, text);
  return document;
}

/**
 * Makes these the visible editors, one new editor each, as switching tabs
 * does. Name a page twice for a split editor, and none to hide every page.
 */
export function showPages(...documents: FakeDocument[]): FakeEditor[] {
  const editors = documents.map((document) => {
    const editor: FakeEditor = {
      document,
      drawn: new Map(),
      draws: 0,
      setDecorations: (type, ranges) => {
        editor.drawn.set(type, ranges);
        editor.draws += 1;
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

/**
 * Makes changes to a page in one event. Every range is in the text before the
 * event. Line breaks in new text become the page's own, as in VS Code.
 */
export function editPage(
  document: FakeDocument,
  changes: readonly TextChange[],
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
    listener({ document, contentChanges, reason: undefined });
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
  for (const listener of [...closeListeners]) listener(document);
}

export function pageListenerCount(): number {
  return (
    editorListeners.size +
    activeListeners.size +
    textListeners.size +
    closeListeners.size
  );
}

/** Forgets what earlier tests created. */
export function reset(): void {
  for (const list of [
    channels,
    registered,
    statusBarItems,
    errorMessages,
    informationMessages,
    lookups,
    folderReads,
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
  editorListeners.clear();
  textListeners.clear();
  closeListeners.clear();
  activeEditor = undefined;
  activeListeners.clear();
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
} satisfies { registerCommand: RegisterCommand };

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
