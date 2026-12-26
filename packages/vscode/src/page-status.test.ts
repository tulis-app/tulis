import { beforeEach, describe, expect, it } from "vitest";
import { createPageStatus } from "./page-status.js";
import {
  focusEditor,
  openPage,
  pageListenerCount,
  reset,
  showPages,
  StatusBarAlignment,
  statusBarItems,
} from "./test-support/vscode.js";

beforeEach(reset);

/** A status that has a text for each named page. */
function statusWith(texts: Map<string, string>) {
  return createPageStatus((page) => texts.get(page.uri.toString()));
}

describe("createPageStatus", () => {
  it("makes no item while there is nothing to say", () => {
    const status = statusWith(new Map());
    status.refresh();
    showPages(openPage("text"));
    status.refresh();
    expect(statusBarItems).toEqual([]);
  });

  it("shows the active page's text on the left, and opens the flag panel", () => {
    const page = openPage("text");
    showPages(page);
    const texts = new Map([[page.uri.toString(), "Tulis: checking..."]]);
    statusWith(texts).refresh();
    expect(statusBarItems).toHaveLength(1);
    expect(statusBarItems[0]).toMatchObject({
      alignment: StatusBarAlignment.Left,
      shown: true,
      item: {
        text: "Tulis: checking...",
        tooltip: "List this page's flags",
        command: "tulis.showFlags",
        accessibilityInformation: { label: "Tulis: checking..." },
      },
    });
  });

  it("follows the writer from page to page", () => {
    const first = openPage("one", "one.md");
    const second = openPage("two", "two.md");
    const texts = new Map([[first.uri.toString(), "first"]]);
    const status = statusWith(texts);
    showPages(first);
    expect(statusBarItems[0]?.shown).toBe(true);
    const [other] = showPages(second);
    expect(statusBarItems[0]?.shown).toBe(false);
    texts.set(second.uri.toString(), "second");
    status.refresh();
    expect(statusBarItems[0]?.item.text).toBe("second");
    expect(statusBarItems[0]?.item.accessibilityInformation?.label).toBe(
      "second",
    );
    focusEditor(undefined);
    expect(statusBarItems[0]?.shown).toBe(false);
    focusEditor(other);
    expect(statusBarItems[0]?.shown).toBe(true);
    expect(statusBarItems).toHaveLength(1);
  });

  it("gives a screen reader the steady text, and only when it changes", () => {
    const page = openPage("text");
    showPages(page);
    let done = 1;
    const status = createPageStatus(
      () => `learning (${String(done)})`,
      () => "learning",
    );
    status.refresh();
    const first = statusBarItems[0]?.item.accessibilityInformation;
    done = 2;
    status.refresh();
    expect(statusBarItems[0]?.item.text).toBe("learning (2)");
    expect(statusBarItems[0]?.item.accessibilityInformation).toBe(first);
    expect(first).toEqual({ label: "learning" });
  });

  it("stops listening and removes its item when disposed", () => {
    const page = openPage("text");
    const status = statusWith(new Map([[page.uri.toString(), "text"]]));
    showPages(page);
    status.dispose();
    expect(statusBarItems[0]?.disposed).toBe(true);
    expect(pageListenerCount()).toBe(0);
  });
});
