// The real worker on a real repo: the words on the report's page are those of
// the Markdown report.
import {
  buildIndex,
  createHouseStyleReport,
  renderReportMarkdown,
} from "@tulis/pena";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  FakeDocument,
  FakeElement,
  FakeWindow,
} from "./panel/test-support/dom.js";
import { createFolderTurns } from "./worker/folder-turns.js";
import { parseReply } from "./worker/messages.js";
import { openFolder } from "./worker/open-folder.js";
import { createReportBuilder } from "./worker/report-builder.js";
import { createReportPages } from "./report-page.js";
import { reset, state, Uri, webviewPanels } from "./test-support/vscode.js";
import { Uri as VsUri } from "vscode";

class ReportDocument extends FakeDocument {
  override getElementById(id: string): FakeElement | null {
    return id === "report" ? this.main : null;
  }
}

let repo: TestRepo | undefined;

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(() => {
  repo?.cleanup();
});

/** The text of an element, with its parts kept apart. */
function textOf(element: FakeElement): string {
  return element.nodes
    .map((node) => {
      if (typeof node === "string") return node;
      // Code stands inside a sentence, with no room of its own.
      return node.tag === "code" ? textOf(node) : ` ${textOf(node)} `;
    })
    .join("");
}

/** The words of plain Markdown as the report writes it. */
function markdownWords(markdown: string): string[] {
  return (
    markdown
      // An example shows the file's name, not its whole path.
      .replace(/\[[^\]]*?([^/\]]+ line \d+)\]\([^)]*\)(, (?=\[))?/g, "$1 ")
      .replace(/^\| --- .*$/gm, "")
      .replace(/^(#+|-) /gm, "")
      .replaceAll("|", " ")
      // A code span shows what is between its runs of backticks.
      .replace(/(`+) ?([^]*?) ?\1(?!`)/g, "$2")
      .replace(/\\(.)/g, "$1")
      .replaceAll(String.fromCodePoint(0x200b), "")
      .split(/\s+/)
      .filter((word) => word !== "")
  );
}

const PAGE = (number: number) =>
  `# Set up page ${String(number)}\n\n## Before you start\n\nTo begin, open the menu.\n\n1. Open the menu.\n2. Click **Save**.\n\n\`\`\`sh\n$ ls\n\`\`\`\n`;

const quiet = vi.fn<() => void>();

describe("the report's page and the Markdown report", () => {
  it("say the same words", { timeout: 60_000 }, async () => {
    repo = await createTestRepo({ branch: "main" });
    const files: Record<string, string> = {};
    for (let number = 1; number <= 6; number += 1) {
      files[`docs/guides/page-${String(number)}.md`] = PAGE(number);
    }
    await repo.commit({ message: "docs", files });

    const turns = createFolderTurns({ settled: () => Promise.resolve() });
    const builder = createReportBuilder({ gitPath: undefined }, turns);
    reset();
    state.folders = [{ name: "repo", uri: Uri.file(repo.dir) }];
    const pages = createReportPages(VsUri.file(repo.dir));
    const log = {
      warn: () => undefined,
      show: quiet,
    };
    pages.start({
      load: async (folder) => {
        const outcome = await builder.build(folder);
        const reply = { kind: "report-reply", id: 1, outcome };
        expect(parseReply(reply)).toStrictEqual(reply);
        return outcome;
      },
      openExample: () => Promise.resolve(),
      chooseBranch: () => undefined,
      showStopped: () => undefined,
      log,
    });
    const done = pages.open();
    await vi.waitFor(() => {
      expect(webviewPanels).toHaveLength(1);
    });
    webviewPanels[0]?.receive({ kind: "ready" });
    // Waits for the report to be sent, then answers as the page does.
    await vi.waitFor(
      () => {
        expect(webviewPanels[0]?.posted.at(-1)).toMatchObject({
          kind: "report",
        });
      },
      { timeout: 50_000 },
    );
    webviewPanels[0]?.receive({ kind: "shown", report: 1 });
    await expect(done).resolves.toBe(true);

    const page = new ReportDocument();
    const frame = new FakeWindow(page);
    vi.stubGlobal("document", page);
    vi.stubGlobal("window", frame);
    vi.stubGlobal("acquireVsCodeApi", () => ({
      postMessage: () => undefined,
      setState: () => undefined,
    }));
    vi.resetModules();
    await import("./report/report.js");
    frame.send(webviewPanels[0]?.posted.at(-1));

    const opened = await openFolder({ gitPath: undefined }, repo.dir);
    if (opened === undefined) throw new Error("No repo.");
    const { runner, config, groups } = opened.repo;
    const index = await buildIndex({ runner, config, groups });
    const markdown = renderReportMarkdown(
      await createHouseStyleReport({ runner, groups, index, config }),
    );

    const shown = textOf(page.main)
      .split(/\s+/)
      .filter((word) => word !== "");
    expect(shown).toContain("Examples");
    expect(shown.join(" ")).toBe(markdownWords(markdown).join(" "));
    pages.dispose();
  });
});
