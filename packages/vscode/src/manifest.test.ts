import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { Uri } from "vscode";
import { activate } from "./extension.js";
import { createMemento, registered, reset } from "./test-support/vscode.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error("Expected an object.");
  return value;
}

function records(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new Error("Expected a list.");
  return value.map(record);
}

const manifest = record(
  JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as unknown,
);
const contributes = record(manifest["contributes"]);

beforeEach(reset);

describe("the manifest", () => {
  it("names the extension", () => {
    expect(manifest).toMatchObject({
      name: "tulis",
      displayName: "Tulis",
      publisher: "tulis-app",
      description: "See where a page drifts from your docs' house style.",
      version: "0.0.0",
      private: true,
      license: "MIT",
      type: "module",
      main: "./dist/bundle/extension.js",
      categories: ["Linters"],
      extensionKind: ["workspace"],
    });
  });

  it("has no other fields, such as scripts or preview API requests", () => {
    expect(Object.keys(manifest).sort()).toEqual([
      "activationEvents",
      "capabilities",
      "categories",
      "contributes",
      "description",
      "devDependencies",
      "displayName",
      "engines",
      "extensionKind",
      "license",
      "main",
      "name",
      "private",
      "publisher",
      "type",
      "version",
    ]);
  });

  it("packs the engine in and needs nothing installed with it", () => {
    expect(manifest).not.toHaveProperty("exports");
    expect(manifest).not.toHaveProperty("dependencies");
    expect(manifest["devDependencies"]).toHaveProperty(["@tulis/pena"]);
  });

  it("starts only for Markdown and MDX pages", () => {
    expect(manifest["activationEvents"]).toEqual([
      "onLanguage:markdown",
      "onLanguage:mdx",
      "onWebviewPanel:tulis.report",
    ]);
  });

  it("says what works in untrusted and virtual folders", () => {
    expect(manifest["capabilities"]).toEqual({
      untrustedWorkspaces: {
        supported: "limited",
        description: "Tulis is paused until you trust this folder.",
      },
      virtualWorkspaces: {
        supported: false,
        description: "Tulis needs the folder and its git history on disk.",
      },
    });
  });

  it("contributes no keybindings", () => {
    expect(Object.keys(contributes).sort()).toEqual([
      "colors",
      "commands",
      "configuration",
      "languages",
      "menus",
      "views",
      "viewsContainers",
    ]);
  });

  it("has two settings, both off unless the writer says so", () => {
    expect(contributes["configuration"]).toEqual({
      title: "Tulis",
      properties: {
        "tulis.checkWholePage": {
          type: "boolean",
          default: false,
          scope: "resource",
          description: "Flag the whole page, not only the lines you changed.",
        },
        "tulis.showInProblems": {
          type: "boolean",
          default: false,
          scope: "window",
          description:
            "Also list flags in the Problems panel, where screen readers can announce them.",
        },
      },
    });
  });

  it("tells VS Code what an MDX page is", () => {
    expect(contributes["languages"]).toEqual([
      { id: "mdx", aliases: ["MDX"], extensions: [".mdx"] },
    ]);
  });

  it("contributes exactly the commands that activate registers", () => {
    expect(contributes["commands"]).toEqual([
      { command: "tulis.showLog", title: "Show Log", category: "Tulis" },
      {
        command: "tulis.validate",
        title: "Validate",
        category: "Tulis",
        icon: "$(checklist)",
      },
      { command: "tulis.nextDrift", title: "Next Drift", category: "Tulis" },
      {
        command: "tulis.previousDrift",
        title: "Previous Drift",
        category: "Tulis",
      },
      { command: "tulis.showFlags", title: "Show Flags", category: "Tulis" },
      {
        command: "tulis.reviewAllFixes",
        title: "Review All Fixes",
        category: "Tulis",
      },
      {
        command: "tulis.chooseTerm",
        title: "Choose a Term",
        category: "Tulis",
      },
      {
        command: "tulis.rebuildIndex",
        title: "Rebuild Index",
        category: "Tulis",
      },
      { command: "tulis.clearCache", title: "Clear Cache", category: "Tulis" },
      {
        command: "tulis.openReport",
        title: "Open House Style Report",
        category: "Tulis",
        icon: "$(book)",
      },
    ]);
    activate({
      subscriptions: [],
      extension: { packageJSON: manifest },
      extensionUri: Uri.file("installed/tulis"),
      workspaceState: createMemento(),
    });
    // The ones run by a quick fix and by a hover's link are left out, so no
    // menu shows them.
    expect(registered.map((command) => command.id).sort()).toEqual(
      [
        ...records(contributes["commands"]).map(
          (command) => command["command"],
        ),
        "tulis.recheckAfterFix",
        "tulis.showEvidence",
      ].sort(),
    );
  });

  it("offers its page commands only for trusted Markdown and MDX pages", () => {
    const schemes =
      "(resourceScheme == file || resourceScheme == untitled) && isWorkspaceTrusted";
    expect(contributes["menus"]).toEqual({
      "view/title": [
        {
          command: "tulis.openReport",
          when: "view == tulis.flags && isWorkspaceTrusted",
          group: "navigation",
        },
      ],
      "editor/title": [
        {
          command: "tulis.validate",
          when: `(resourceLangId == markdown || resourceLangId == mdx) && ${schemes}`,
          group: "navigation",
        },
      ],
      commandPalette: [
        ...[
          "tulis.validate",
          "tulis.nextDrift",
          "tulis.previousDrift",
          "tulis.reviewAllFixes",
        ].map((command) => ({
          command,
          when: `(editorLangId == markdown || editorLangId == mdx) && ${schemes}`,
        })),
        ...[
          "tulis.chooseTerm",
          "tulis.rebuildIndex",
          "tulis.clearCache",
          "tulis.openReport",
        ].map((command) => ({
          command,
          when: "isWorkspaceTrusted",
        })),
      ],
    });
  });

  it("adds one view of the flags, in its own place in the side bar", () => {
    expect(contributes["viewsContainers"]).toEqual({
      activitybar: [{ id: "tulis", title: "Tulis", icon: "media/tulis.svg" }],
    });
    expect(contributes["views"]).toEqual({
      tulis: [
        {
          type: "webview",
          id: "tulis.flags",
          name: "Flags",
          icon: "media/tulis.svg",
        },
      ],
    });
  });

  it("gives every colour a default for all four kinds of theme", () => {
    const colors = records(contributes["colors"]);
    expect(colors.length).toBeGreaterThan(0);
    for (const color of colors) {
      expect(Object.keys(record(color["defaults"])).sort()).toEqual([
        "dark",
        "highContrast",
        "highContrastLight",
        "light",
      ]);
    }
  });

  it("has the three house style colours", () => {
    expect(contributes["colors"]).toEqual([
      {
        id: "tulis.driftBackground",
        description: "Background of text that drifts from the house style.",
        defaults: {
          light: "#5B6B8C26",
          dark: "#9FB0D633",
          highContrast: "#9FB0D64D",
          highContrastLight: "#3B4F7A33",
        },
      },
      {
        id: "tulis.hintBorder",
        description: "Underline of text that may drift from the house style.",
        defaults: {
          light: "#5B6B8C",
          dark: "#9FB0D6",
          highContrast: "#FFFFFF",
          highContrastLight: "#1F2A44",
        },
      },
      {
        id: "tulis.driftBorder",
        description:
          "Border of text that drifts from the house style, for high contrast themes.",
        defaults: {
          light: "#00000000",
          dark: "#00000000",
          highContrast: "#FFFFFF",
          highContrastLight: "#1F2A44",
        },
      },
    ]);
  });

  it("supports no VS Code older than the API it is written against", () => {
    const types = record(manifest["devDependencies"])["@types/vscode"];
    expect(types).toBe("1.107.0");
    expect(manifest["engines"]).toEqual({ vscode: "^1.107.0" });
    expect(record(manifest["engines"])["vscode"]).toBe(`^${String(types)}`);
  });
});

describe("the icon", () => {
  const icon = readFileSync(new URL("../media/tulis.svg", import.meta.url));
  const text = icon.toString("utf8");

  // Everything the file may hold. An element or attribute not listed here, such
  // as a script, a style or a link, fails the test.
  const allowed = new Map<string, ReadonlyMap<string, RegExp>>([
    [
      "svg",
      new Map([
        ["xmlns", /^http:\/\/www\.w3\.org\/2000\/svg$/],
        ["viewBox", /^0 0 24 24$/],
        ["fill", /^currentColor$/],
      ]),
    ],
    ["path", new Map([["d", /^[MmLlHhVvCcSsZz0-9 .-]+$/]])],
  ]);

  /** What in the file is not on the list above. */
  function notAllowed(svg: string): string[] {
    const found: string[] = [];
    const between = svg.split(/<[^<>]*>/).filter((part) => part.trim() !== "");
    found.push(...between);
    for (const [tag] of svg.matchAll(/<[^<>]*>/g)) {
      const parts = /^<\/?([a-z]+)((?:\s+[a-zA-Z:]+="[^"]*")*)\s*\/?>$/.exec(
        tag,
      );
      const attributes = allowed.get(parts?.[1] ?? "");
      if (parts === null || attributes === undefined) {
        found.push(tag);
        continue;
      }
      for (const [, name = "", value = ""] of (parts[2] ?? "").matchAll(
        /([a-zA-Z:]+)="([^"]*)"/g,
      )) {
        if (attributes.get(name)?.test(value) !== true) found.push(name);
      }
    }
    return found;
  }

  it("is small and holds only a drawing in one colour", () => {
    expect(icon.length).toBeLessThan(1_536);
    expect(text).toContain('viewBox="0 0 24 24"');
    expect(text).toContain('fill="currentColor"');
    expect(text).toContain("<path ");
    expect(notAllowed(text)).toEqual([]);
  });

  it("would be refused with anything else in it", () => {
    const planted = [
      "<script>a()</script>",
      "<style>path{}</style>",
      '<a href="https://example.com"></a>',
      "<metadata></metadata>",
      "<!-- note -->",
      '<path id="a" d="M0 0"/>',
      '<path onload="a()" d="M0 0"/>',
      '<path fill="url(#a)" d="M0 0"/>',
      "words",
    ];
    for (const extra of planted) {
      const changed = text.replace("</svg>", () => `${extra}</svg>`);
      expect(notAllowed(changed), extra).not.toEqual([]);
    }
  });
});
