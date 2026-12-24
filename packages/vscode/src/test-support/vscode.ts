// A small stand-in for the parts of VS Code's API that the extension uses.
// Tests load it in place of "vscode". It offers nothing else, so code that
// reaches for more fails. Its types come from the real API, so the two can't
// drift apart unnoticed.
import type * as vscode from "vscode";

export type Disposable = Pick<vscode.Disposable, "dispose">;

export interface FakeChannel extends Pick<
  vscode.LogOutputChannel,
  "info" | "dispose"
> {
  // Written out, because the real one also has an outdated form.
  show(): void;
}

type CreateChannel = (
  ...args: Parameters<typeof vscode.window.createOutputChannel>
) => FakeChannel;

type RegisterCommand = (
  ...args: Parameters<typeof vscode.commands.registerCommand>
) => Disposable;

export interface ChannelRecord {
  readonly name: string;
  readonly options: unknown;
  readonly channel: FakeChannel;
  readonly lines: string[];
  shown: number;
  disposed: boolean;
}

export interface CommandRecord {
  readonly id: string;
  readonly run: () => unknown;
  readonly registration: Disposable;
  disposed: boolean;
}

export const channels: ChannelRecord[] = [];
export const registered: CommandRecord[] = [];

/** Forgets what earlier tests created. */
export function reset(): void {
  channels.length = 0;
  registered.length = 0;
}

export const window = {
  createOutputChannel(name, options) {
    const record: ChannelRecord = {
      name,
      options,
      lines: [],
      shown: 0,
      disposed: false,
      channel: {
        info: (...parts: unknown[]) => {
          record.lines.push(parts.map(String).join(" "));
        },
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
} satisfies { createOutputChannel: CreateChannel };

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
