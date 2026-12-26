import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const folder = fileURLToPath(new URL(".", import.meta.url));
const read = (name: string) => readFileSync(join(folder, name), "utf8");

// Ways to build markup or style from a string.
const MARKUP =
  /innerHTML|outerHTML|insertAdjacentHTML|setHTML|document\s*\.\s*write|createContextualFragment|DOMParser|\.style\b|\.on[a-z]+\s*=[^=]|setAttribute\(\s*["'`](?:style|on)/;

describe("the panel's source", () => {
  it("never builds markup or style from a string", () => {
    const sources = readdirSync(folder).filter(
      (name) => name.endsWith(".ts") && !name.endsWith(".test.ts"),
    );
    expect(sources).toContain("panel-list.ts");
    expect(sources).toContain("panel-evidence.ts");
    expect(sources).toContain("panel-pairs.ts");
    expect(sources.filter((name) => MARKUP.test(read(name)))).toEqual([]);
  });

  it.each([
    "a.innerHTML = x",
    "a.outerHTML = x",
    'a.insertAdjacentHTML("beforeend", x)',
    "a.setHTMLUnsafe(x)",
    "document.write(x)",
    'a.style.color = "red"',
    "a.onclick = run",
    'a.setAttribute("onclick", x)',
    'a.setAttribute("style", x)',
  ])("would notice %s", (code) => {
    expect(MARKUP.test(code)).toBe(true);
  });

  const css = read("panel.css");

  it("takes every colour and the font from the theme", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3}|rgb|hsl|url\(|@import|@font-face/i);
    expect(css).not.toMatch(/animation|transition|scroll-behavior/);
    const names = [...css.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1]);
    expect(names.filter((name) => !name?.startsWith("--vscode-"))).toEqual([]);
    expect(css).toContain("font-family: var(--vscode-font-family);");
    expect(css).toContain("font-size: var(--vscode-font-size);");
  });

  it("marks hover, the current flag and focus, and keeps words apart", () => {
    for (const part of [
      "var(--vscode-list-hoverBackground)",
      "var(--vscode-list-inactiveSelectionBackground)",
      "border-left: 3px solid",
      "outline: 1px solid var(--vscode-focusBorder)",
      "outline-offset: -1px",
      "--vscode-contrastBorder,",
      "--vscode-contrastActiveBorder,",
      "overflow-wrap: anywhere",
    ]) {
      expect(css).toContain(part);
    }
  });

  it("styles the fix button and the examples from the theme", () => {
    for (const part of [
      "background: var(--vscode-button-background)",
      "color: var(--vscode-button-foreground)",
      "background: var(--vscode-button-hoverBackground)",
      "border: 1px solid var(--vscode-contrastBorder, transparent)",
      "color: var(--vscode-textLink-foreground)",
    ]) {
      expect(css).toContain(part);
    }
  });

  it("gives Dismiss and the answers the quieter button colours", () => {
    for (const part of [
      "background: var(--vscode-button-secondaryBackground)",
      "color: var(--vscode-button-secondaryForeground)",
      "background: var(--vscode-button-secondaryHoverBackground)",
    ]) {
      expect(css).toContain(part);
    }
  });

  it("gives the flag buttons' look to them only", () => {
    // A rule for every button would reach the fix button and the examples.
    const shared = /(?:^|\n)button \{([^}]*)\}/.exec(css)?.[1];
    expect(shared).toBeDefined();
    expect(shared).not.toMatch(/width|padding|border|background|display/);
  });

  it("keeps the direction of each text from the page or repo to itself", () => {
    const isolated = /([^{}]*)\{\s*unicode-bidi: isolate;\s*\}/.exec(css)?.[1];
    expect(isolated?.split(",").map((name) => name.trim())).toEqual([
      ".page",
      ".name",
      ".about",
      ".label",
      ".text",
      ".heading",
      ".examples-note",
      ".fix",
      ".value",
      ".count",
      ".place",
      ".folder",
      ".snippet",
      ".notes li",
      ".dismiss",
      ".choose",
      ".answer",
      ".words",
      ".seen",
      ".sample",
      "summary",
    ]);
  });
});
