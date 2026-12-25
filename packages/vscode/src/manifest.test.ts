import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { activate } from "./extension.js";
import { registered, reset } from "./test-support/vscode.js";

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

  it("contributes no settings or keybindings", () => {
    expect(Object.keys(contributes).sort()).toEqual([
      "colors",
      "commands",
      "languages",
      "menus",
    ]);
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
    ]);
    activate({ subscriptions: [], extension: { packageJSON: manifest } });
    // The one that follows a quick fix is left out, so no menu shows it.
    expect(registered.map((command) => command.id).sort()).toEqual(
      [
        ...records(contributes["commands"]).map(
          (command) => command["command"],
        ),
        "tulis.recheckAfterFix",
      ].sort(),
    );
  });

  it("offers its page commands only for trusted Markdown and MDX pages", () => {
    const schemes =
      "(resourceScheme == file || resourceScheme == untitled) && isWorkspaceTrusted";
    expect(contributes["menus"]).toEqual({
      "editor/title": [
        {
          command: "tulis.validate",
          when: `(resourceLangId == markdown || resourceLangId == mdx) && ${schemes}`,
          group: "navigation",
        },
      ],
      commandPalette: [
        "tulis.validate",
        "tulis.nextDrift",
        "tulis.previousDrift",
      ].map((command) => ({
        command,
        when: `(editorLangId == markdown || editorLangId == mdx) && ${schemes}`,
      })),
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
