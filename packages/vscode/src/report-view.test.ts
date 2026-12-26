import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FakeDocument,
  FakeElement,
  FakeWindow,
  type KeyPress,
} from "./panel/test-support/dom.js";

class ReportDocument extends FakeDocument {
  override getElementById(id: string): FakeElement | null {
    return id === "report" ? this.main : null;
  }
}

async function openPage() {
  const page = new ReportDocument();
  const frame = new FakeWindow(page);
  const posted: unknown[] = [];
  const states: unknown[] = [];
  vi.stubGlobal("document", page);
  vi.stubGlobal("window", frame);
  vi.stubGlobal("acquireVsCodeApi", () => ({
    postMessage: (message: unknown) => posted.push(message),
    setState: (state: unknown) => states.push(state),
  }));
  vi.resetModules();
  await import("./report/report.js");
  return {
    page,
    posted,
    states,
    all: (tag: string) =>
      page.main.all().filter((element) => element.tag === tag),
    send: (data: unknown) => {
      frame.send(data);
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const example = (index: number) => ({
  example: { index, label: `a.md line ${String(index)}`, path: "docs/a.md" },
});
const text = (value: string) => ({ text: value });

function report(blocks: unknown[], number = 1) {
  return { kind: "report", folder: "file:///a", report: number, blocks };
}

const TABLE = {
  kind: "table",
  header: [[text("What")], [text("Share")], [text("Examples")]],
  rows: [[[text("Case")], [text("90%")], [example(0), text(", "), example(1)]]],
};

describe("the report's page", () => {
  it("says it is ready", async () => {
    const page = await openPage();
    expect(page.posted).toEqual([{ kind: "ready" }]);
  });

  it("keeps only the folder's address", async () => {
    const page = await openPage();
    page.send(report([]));
    page.send({ kind: "message", folder: "file:///a", text: "x" });
    expect(page.states).toEqual([
      { folder: "file:///a" },
      { folder: "file:///a" },
    ]);
  });

  it("draws headings, a named table with its column heads, and lists", async () => {
    const page = await openPage();
    page.send(
      report([
        { kind: "heading", level: 1, parts: [text("Report")] },
        { kind: "heading", level: 2, parts: [text("Headings")] },
        TABLE,
        { kind: "heading", level: 3, parts: [text("Guide")] },
        { kind: "list", items: [[text("one")], [{ code: "sh" }]] },
      ]),
    );
    expect(page.all("h1").map((h) => h.textContent)).toEqual(["Report"]);
    expect(page.all("h3").map((h) => h.textContent)).toEqual(["Guide"]);
    const [table] = page.all("table");
    expect(table?.attributes.get("aria-labelledby")).toBe(
      page.all("h2")[0]?.attributes.get("id"),
    );
    expect(page.all("th").map((th) => th.attributes.get("scope"))).toEqual([
      "col",
      "col",
      "col",
    ]);
    expect(page.all("td").map((td) => td.className)).toEqual([
      "",
      "number",
      "",
    ]);
    // The comma between two examples goes, as they stand under each other.
    expect(page.all("td")[2]?.textContent).toBe("a.md line 0a.md line 1");
    expect(page.all("li").map((li) => li.textContent)).toEqual(["one", "sh"]);
    expect(page.all("code").map((code) => code.textContent)).toEqual(["sh"]);
  });

  it("says when it has drawn a report, and only then", async () => {
    const page = await openPage();
    page.send({ kind: "message", folder: "", text: "x" });
    page.send(report([], 3));
    expect(page.posted.slice(1)).toEqual([{ kind: "shown", report: 3 }]);
  });

  it("gives the examples a column of their own width", async () => {
    const page = await openPage();
    page.send(report([TABLE]));
    const wide = page.page.main
      .all()
      .filter((element) => element.className === "examples");
    expect(wide.map((element) => element.parent?.tag)).toEqual(["th", "td"]);
    expect(wide[1]?.children.map((child) => child.tag)).toEqual([
      "button",
      "button",
    ]);
  });

  it("has a button for each example, with the whole path", async () => {
    const page = await openPage();
    page.send(report([TABLE], 7));
    const [first, second] = page.all("button");
    expect(first?.textContent).toBe("a.md line 0");
    expect(first?.attributes.get("title")).toBe("docs/a.md");
    expect(first?.attributes.get("aria-description")).toBe("docs/a.md");
    second?.fire("click");
    expect(page.posted.at(-1)).toEqual({
      kind: "example",
      report: 7,
      example: 1,
    });
  });

  it("asks once for a double click and for a held key", async () => {
    const page = await openPage();
    page.send(report([TABLE]));
    const [button] = page.all("button");
    const click = (detail: number): KeyPress & { detail: number } => ({
      key: "",
      detail,
    });
    button?.fire("click", click(1));
    button?.fire("click", click(2));
    // Ready, the report drawn, and one click.
    expect(page.posted).toHaveLength(3);
    expect(button?.fire("keydown", { key: "Enter", repeat: true })).toBe(true);
    expect(button?.fire("keydown", { key: " ", repeat: true })).toBe(true);
    expect(button?.fire("keydown", { key: "Enter" })).toBe(false);
  });

  it("puts hostile words in as text, in every place", async () => {
    const hostile = `<img src=x onerror=alert(1)><script>x</script>[a](command:b)${String.fromCodePoint(0x202e)}`;
    const page = await openPage();
    page.send(
      report([
        { kind: "heading", level: 1, parts: [text(hostile)] },
        { kind: "paragraph", parts: [text(hostile), { code: hostile }] },
        { kind: "list", items: [[text(hostile)]] },
        {
          kind: "table",
          header: [[text(hostile)]],
          rows: [[[{ example: { index: 0, label: hostile, path: hostile } }]]],
        },
      ]),
    );
    const tags = new Set(page.page.main.all().map((element) => element.tag));
    expect(tags.has("img") || tags.has("script") || tags.has("a")).toBe(false);
    for (const tag of ["h1", "p", "li", "th", "button"]) {
      expect(page.all(tag)[0]?.textContent, tag).toContain(hostile);
    }
  });

  it("stays where it was when it is read again", async () => {
    const page = await openPage();
    page.send(report([TABLE]));
    page.page.scrollY = 120;
    page.send(report([TABLE], 2));
    expect(page.page.scrollY).toBe(120);
    expect(page.all("table")).toHaveLength(1);
  });

  it("keeps the keyboard on the example that had it", async () => {
    const page = await openPage();
    const twice = {
      ...TABLE,
      rows: [
        [[text("A")], [text("90%")], [example(0)]],
        [[text("B")], [text("90%")], [example(1)]],
        [[text("C")], [text("90%")], [example(1)]],
      ],
    };
    page.send(report([twice]));
    page.all("button")[2]?.focus();
    page.send(report([twice], 2));
    const [first, second, third] = page.all("button");
    expect(page.page.activeElement).toBe(third);
    expect(third?.focuses).toEqual([{ preventScroll: true }]);
    first?.focus();
    page.send(report([{ ...twice, rows: twice.rows.slice(1) }], 3));
    expect(page.page.activeElement).toBeNull();
    expect(second?.focuses).toEqual([]);
  });

  it("does not take the keyboard", async () => {
    const page = await openPage();
    page.send(report([TABLE]));
    page.send(report([TABLE], 2));
    expect(page.page.activeElement).toBeNull();
  });

  it("changes the words in place, so that they are read out", async () => {
    const page = await openPage();
    page.send({ kind: "message", folder: "a", text: "Reading your docs..." });
    const [status] = page.all("p");
    expect(status?.attributes.get("role")).toBe("status");
    page.send({ kind: "message", folder: "a", text: "No report: x" });
    expect(page.all("p")).toEqual([status]);
    expect(status?.textContent).toBe("No report: x");
    page.send(report([TABLE]));
    expect(page.all("p")).toEqual([]);
    page.send({ kind: "message", folder: "a", text: "No report: y" });
    expect(page.all("p").map((p) => p.textContent)).toEqual(["No report: y"]);
  });

  it("shows words in place of the report", async () => {
    const page = await openPage();
    page.send(report([TABLE]));
    page.send({ kind: "message", folder: "a", text: "No report: <b>" });
    expect(page.all("table")).toEqual([]);
    expect(page.all("p").map((p) => p.textContent)).toEqual(["No report: <b>"]);
  });
});

describe("the report page's source and style", () => {
  const folder = fileURLToPath(new URL("report/", import.meta.url));
  const read = (name: string) => readFileSync(`${folder}${name}`, "utf8");

  it("never builds markup or style from a string", () => {
    const markup =
      /innerHTML|outerHTML|insertAdjacentHTML|setHTML|document\s*\.\s*write|createContextualFragment|DOMParser|\.style\b/;
    const sources = readdirSync(folder).filter(
      (name) => name.endsWith(".ts") && !name.endsWith(".test.ts"),
    );
    expect(sources).toContain("report-view.ts");
    expect(sources.filter((name) => markup.test(read(name)))).toEqual([]);
  });

  it("never wraps the numbers, and keeps the examples apart", () => {
    const css = read("report.css");
    expect(css).toMatch(/\.number \{[^}]*white-space: nowrap;/);
    expect(css).toMatch(/\.examples \{[^}]*min-width: 18em;/);
    expect(css).toMatch(/\.examples \{[^}]*gap: 0\.35em;/);
  });

  it("takes every colour from the theme", () => {
    const css = read("report.css");
    expect(css).not.toMatch(/#[0-9a-f]{3}|rgb|hsl|url\(|@import|@font-face/i);
    const names = [...css.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1]);
    expect(names.filter((name) => !name?.startsWith("--vscode-"))).toEqual([]);
    // Each colour for code needs the other one in high contrast themes.
    expect(css).toContain("background: var(--vscode-textPreformat-background)");
  });
});
