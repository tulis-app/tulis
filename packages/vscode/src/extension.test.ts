import { beforeEach, describe, expect, it } from "vitest";
import { activate, type StartContext } from "./extension.js";
import {
  channels,
  registered,
  reset,
  type Disposable,
} from "./test-support/vscode.js";

/** A context that notes which of its parts were read. */
function start(packageJSON: unknown): {
  subscriptions: Disposable[];
  read: string[];
} {
  const subscriptions: Disposable[] = [];
  const read: string[] = [];
  const context: StartContext = {
    subscriptions,
    extension: { packageJSON },
  };
  activate(
    new Proxy(context, {
      get(target, key, receiver): unknown {
        read.push(String(key));
        return Reflect.get(target, key, receiver);
      },
    }),
  );
  return { subscriptions, read };
}

beforeEach(reset);

describe("activate", () => {
  it("makes one log channel and writes one line with the version", () => {
    start({ version: "1.2.3" });
    expect(channels).toHaveLength(1);
    expect(channels[0]).toMatchObject({
      name: "Tulis",
      options: { log: true },
      lines: ["Tulis 1.2.3 started"],
      shown: 0,
    });
  });

  it("registers one command, which shows the log", () => {
    start({ version: "1.2.3" });
    expect(registered.map((command) => command.id)).toEqual(["tulis.showLog"]);
    registered[0]?.run();
    expect(channels[0]?.shown).toBe(1);
    expect(channels).toHaveLength(1);
  });

  it("hands everything it creates to VS Code to dispose", () => {
    const { subscriptions } = start({ version: "1.2.3" });
    expect(subscriptions).toHaveLength(2);
    for (const subscription of subscriptions) subscription.dispose();
    expect(channels.map((channel) => channel.disposed)).toEqual([true]);
    expect(registered.map((command) => command.disposed)).toEqual([true]);
  });

  it("reads only the subscriptions and the manifest", () => {
    const { read } = start({ version: "1.2.3" });
    expect([...new Set(read)].sort()).toEqual(["extension", "subscriptions"]);
  });

  it.each(["0.0.0", "1.2.3-beta.1+build.5"])("shows version %s", (version) => {
    start({ version });
    expect(channels[0]?.lines).toEqual([`Tulis ${version} started`]);
  });

  it.each([
    ["no manifest", undefined],
    ["a manifest that is null", null],
    ["a manifest that is text", "1.2.3"],
    ["no version", {}],
    ["a number", { version: 2 }],
    ["an object", { version: { major: 1 } }],
    ["empty text", { version: "" }],
    ["two lines", { version: "1.0.0\nTulis stopped" }],
    ["very long text", { version: "1".repeat(100_000) }],
  ])("still starts with %s", (_name, manifest) => {
    start(manifest);
    expect(channels[0]?.lines).toEqual(["Tulis (unknown version) started"]);
    expect(registered).toHaveLength(1);
  });
});
