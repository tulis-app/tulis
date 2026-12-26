import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(
  fileURLToPath(new URL("panel.css", import.meta.url)),
  "utf8",
).replace(/\/\*[^*]*\*\//g, "");

/** Each rule's selectors, and what it declares. */
const rules = css
  .split("}")
  .map((rule) => rule.split("{"))
  .flatMap(([selectors = "", body]) =>
    body === undefined
      ? []
      : [
          {
            selectors: selectors
              .replace(/\s+/g, " ")
              .replace(/\( /g, "(")
              .replace(/ \)/g, ")")
              .trim(),
            body: body.replace(/\s+/g, " ").trim(),
          },
        ],
  );

function declared(selectors: string): string {
  return rules
    .filter((rule) => rule.selectors === selectors)
    .map((rule) => rule.body)
    .join(" ");
}

/** The same selector for both kinds of high contrast theme. */
const contrast = (rest: string) =>
  `body.vscode-high-contrast ${rest}, body.vscode-high-contrast-light ${rest}`;

describe("the panel's style", () => {
  it("uses the normal text colour and ring on the open flag", () => {
    const open = '.flag[aria-current="true"]';
    expect(declared(`${open} .label`)).toBe("color: var(--vscode-foreground);");
    expect(declared(`${open}:focus-visible`)).toBe(
      "outline-color: var(--vscode-foreground);",
    );
  });

  it("has no softer text in high contrast", () => {
    const soft = rules
      .filter(({ body }) => body.includes("--vscode-descriptionForeground"))
      .flatMap(({ selectors }) => selectors.split(", "));
    const covered =
      ".note, .notes, .label, .seen, .folder, .count, .examples-note";
    expect(soft.sort()).toEqual(covered.split(", ").sort());
    expect(declared(contrast(`:is(${covered})`))).toBe(
      "color: var(--vscode-foreground);",
    );
  });

  it("has thicker rings in high contrast", () => {
    const all =
      ":is(.flag, .example, .fix, .dismiss, .choose, .answer, .status, summary):focus-visible";
    expect(declared(contrast(all))).toBe("outline-width: 2px;");
    const inside = ":is(.flag, .example, .status, summary):focus-visible";
    expect(declared(contrast(inside))).toBe("outline-offset: -2px;");
  });

  it("makes every button and summary large enough to press", () => {
    expect(declared("button, summary")).toBe("min-height: 24px;");
  });

  it("keeps what is only read out out of sight, but in the page", () => {
    const spoken = declared(".spoken");
    expect(spoken).toContain("position: absolute;");
    expect(spoken).toContain("clip-path: inset(50%);");
    expect(spoken).not.toMatch(/display|visibility/);
  });
});
