import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const folder = fileURLToPath(new URL(".", import.meta.url));
const read = (name: string) => readFileSync(join(folder, name), "utf8");

// Ways to build markup or style from a string.
const MARKUP =
  /innerHTML|outerHTML|insertAdjacentHTML|document\s*\.\s*write|createContextualFragment|DOMParser|\.style\b|\.on[a-z]+\s*=[^=]|setAttribute\(\s*["'`](?:style|on)/;

describe("the panel's source", () => {
  it("never builds markup or style from a string", () => {
    const sources = readdirSync(folder).filter(
      (name) => name.endsWith(".ts") && !name.endsWith(".test.ts"),
    );
    expect(sources).toContain("panel-list.ts");
    expect(sources.filter((name) => MARKUP.test(read(name)))).toEqual([]);
  });

  it.each([
    "a.innerHTML = x",
    "a.outerHTML = x",
    'a.insertAdjacentHTML("beforeend", x)',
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

  it("keeps the direction of each text from the page or repo to itself", () => {
    const isolated = /([^{}]*)\{\s*unicode-bidi: isolate;\s*\}/.exec(css)?.[1];
    expect(isolated?.split(",").map((name) => name.trim())).toEqual([
      ".page",
      ".name",
      ".about",
      ".label",
      ".text",
    ]);
  });
});
