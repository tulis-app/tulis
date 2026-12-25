// A small stand-in for the parts of VS Code's API that the extension uses.
// Tests load it in place of "vscode". It offers nothing else, so code that
// reaches for more fails. Its types come from the real API, so the two can't
// drift apart unnoticed.
import type * as vscode from "vscode";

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
  readonly run: () => unknown;
  readonly registration: Disposable;
  disposed: boolean;
}

export type FakeStatusBarItem = Pick<
  vscode.StatusBarItem,
  "name" | "text" | "tooltip" | "command" | "show" | "dispose"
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

export interface ErrorMessageRecord {
  readonly message: string;
  readonly buttons: readonly string[];
}

export const channels: ChannelRecord[] = [];
export const registered: CommandRecord[] = [];
export const statusBarItems: StatusBarRecord[] = [];
export const errorMessages: ErrorMessageRecord[] = [];
/** The extensions that were looked up. */
export const lookups: string[] = [];
/** Each time the list of open folders was read. */
export const folderReads: string[] = [];

interface State {
  trusted: boolean;
  folders: readonly FakeFolder[] | undefined;
  extension: FakeExtension | undefined;
  /** The button "pressed" on the next error message. */
  answer: string | undefined;
}

/** What a test sets before, or while, the extension runs. */
export const state: State = {
  trusted: true,
  folders: undefined,
  extension: undefined,
  answer: undefined,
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

/** Forgets what earlier tests created. */
export function reset(): void {
  for (const list of [
    channels,
    registered,
    statusBarItems,
    errorMessages,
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
  } satisfies State);
  trustListeners.clear();
  folderListeners.clear();
  extensionListeners.clear();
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
        show: () => {
          record.shown = true;
        },
        dispose: () => {
          record.disposed = true;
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
} satisfies {
  createOutputChannel: CreateChannel;
  createStatusBarItem: CreateStatusBarItem;
  showErrorMessage: (
    message: string,
    ...buttons: string[]
  ) => Thenable<string | undefined>;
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
  onDidGrantWorkspaceTrust(listener: () => void) {
    return listen(trustListeners, listener);
  },
  onDidChangeWorkspaceFolders(listener: (change: FolderChange) => void) {
    return listen(folderListeners, listener);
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
