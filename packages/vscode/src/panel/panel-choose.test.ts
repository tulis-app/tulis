// The keyboard on Choose a term while the panel is filled again.
import { afterEach, expect, it, vi } from "vitest";
import { FakeDocument, FakeWindow } from "./test-support/dom.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

const FLAGS = {
  kind: "flags",
  page: "guide.md",
  summary: "2 flags",
  notes: [],
  flags: ["One", "Two"].map((name) => ({
    name,
    about: "line 1",
    rows: [{ label: "You wrote", text: "login" }],
  })),
  current: 1,
};
const evidence = (list: number) => ({
  kind: "evidence",
  list,
  index: 1,
  evidence: {
    apply: "Apply",
    dismiss: "Dismiss",
    choose: "Choose a term",
    counts: { heading: "Your docs", rows: [] },
    examples: { heading: "Examples", note: undefined, lines: [] },
  },
});

it("stays there when the same flag is listed again", async () => {
  const page = new FakeDocument();
  const frame = new FakeWindow(page);
  vi.stubGlobal("document", page);
  vi.stubGlobal("window", frame);
  vi.stubGlobal("acquireVsCodeApi", () => ({ postMessage: () => undefined }));
  vi.resetModules();
  await import("./panel.js");
  const button = () =>
    page.main.all().find((element) => element.className === "choose");

  frame.send({ ...FLAGS, list: 1 });
  frame.send(evidence(1));
  expect(button()).toBeDefined();
  button()?.focus();
  frame.send({ ...FLAGS, list: 2 });
  frame.send(evidence(2));
  expect(page.activeElement?.className).toBe("choose");
  expect(page.activeElement).toBe(button());
});
