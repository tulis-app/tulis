import { beforeEach, describe, expect, it } from "vitest";
import {
  grantTrust,
  reset,
  state,
  statusBarItems,
  StatusBarAlignment,
  type Disposable,
} from "./test-support/vscode.js";
import { startWhenTrusted } from "./trust-gate.js";

function gate(): {
  subscriptions: Disposable[];
  lines: string[];
  starts: () => number;
} {
  const subscriptions: Disposable[] = [];
  const lines: string[] = [];
  let starts = 0;
  startWhenTrusted(
    subscriptions,
    { info: (line: string) => lines.push(line) },
    () => {
      starts += 1;
    },
  );
  return { subscriptions, lines, starts: () => starts };
}

beforeEach(reset);

describe("startWhenTrusted", () => {
  it("starts at once in a trusted folder, with no status bar item", () => {
    const { starts, lines } = gate();
    expect(starts()).toBe(1);
    expect(statusBarItems).toEqual([]);
    expect(lines).toEqual([]);
  });

  it("shows why it waits in an untrusted folder", () => {
    state.trusted = false;
    const { starts, lines } = gate();
    expect(starts()).toBe(0);
    expect(lines).toEqual(["Paused until you trust this folder."]);
    expect(statusBarItems).toHaveLength(1);
    expect(statusBarItems[0]).toMatchObject({
      alignment: StatusBarAlignment.Left,
      shown: true,
      disposed: false,
      item: {
        name: "Tulis",
        text: "Tulis is paused until you trust this folder",
        tooltip: "Click to choose whether you trust this folder",
        command: "workbench.trust.manage",
      },
    });
  });

  it("removes the item and starts once when trust is given", () => {
    state.trusted = false;
    const { starts } = gate();
    grantTrust();
    grantTrust();
    expect(starts()).toBe(1);
    expect(statusBarItems[0]?.disposed).toBe(true);
  });

  it("does not start after it was disposed", () => {
    state.trusted = false;
    const { starts, subscriptions } = gate();
    for (const subscription of subscriptions) subscription.dispose();
    grantTrust();
    expect(starts()).toBe(0);
    expect(statusBarItems[0]?.disposed).toBe(true);
  });
});
