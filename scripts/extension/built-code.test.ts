// The metafile lists what the packed files import. This reads the files
// themselves, for what they can do without an import.
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findRiskyCode } from "../../tests/imports/find-risky-code.js";
import { findNetworkUse } from "../../tests/network/find-network-use.js";
import { bundleExtension } from "./bundle.ts";

const BANNER =
  'import { createRequire as createBundleRequire } from "node:module";\n' +
  "const require = createBundleRequire(import.meta.url);\n";

const WHAT_TO_DO =
  "The packed code can do something new. Review each new use, then update the list in this test.";

let temp: string;
let starter: string;
let panel: string;
const engine = new Map<string, string>();

/** esbuild calls `require` through its own `__require`, which hides it. */
function withPlainRequire(text: string): string {
  return text.replaceAll("__require(", "require(");
}

/** Where a line was packed from: esbuild names the source file above it. */
function originOf(lines: readonly string[], line: number): string {
  const above = lines.slice(0, line).reverse();
  const comment = above.find((text) =>
    /^\/\/ (?:packages|node_modules)\//.test(text),
  );
  // Without a source file the build added the line, so show the line itself.
  return comment?.slice("// ".length) ?? `build: ${above[0]?.trim() ?? ""}`;
}

beforeAll(async () => {
  temp = await mkdtemp(join(tmpdir(), "tulis-built-code-"));
  await bundleExtension({ outDir: temp });
  const bundle = join(temp, "bundle");
  starter = await readFile(join(bundle, "extension.js"), "utf8");
  panel = await readFile(join(bundle, "panel", "panel.js"), "utf8");
  for (const name of await readdir(join(bundle, "engine"))) {
    const text = await readFile(join(bundle, "engine", name), "utf8");
    engine.set(name, withPlainRequire(text));
  }
});

afterAll(async () => {
  await rm(temp, { recursive: true, force: true });
});

describe("the packed code", () => {
  it("uses no network, apart from the known require line", () => {
    expect(findNetworkUse("extension.js", starter), WHAT_TO_DO).toEqual([]);
    expect(findNetworkUse("panel.js", panel), WHAT_TO_DO).toEqual([]);
    expect(engine.size).toBeGreaterThan(0);
    for (const [name, text] of engine) {
      expect(text.startsWith(BANNER), name).toBe(true);
      expect(findNetworkUse(name, text), `${name}: ${WHAT_TO_DO}`).toEqual([
        { line: 1, column: 10, what: "uses createRequire" },
      ]);
    }
  });

  it("starts programs and runs text as code only where expected", () => {
    expect(findRiskyCode("extension.js", starter), WHAT_TO_DO).toEqual([]);
    expect(findRiskyCode("panel.js", panel), WHAT_TO_DO).toEqual([]);
    const found = new Set<string>();
    for (const [name, text] of engine) {
      const lines = text.split("\n");
      for (const { line, rule } of findRiskyCode(name, text)) {
        found.add(`${originOf(lines, line)}: ${rule}`);
      }
    }
    expect([...found].sort(), WHAT_TO_DO).toEqual([
      // esbuild's own way of calling `require`, and the banner.
      "build: const require = createBundleRequire(import.meta.url);: computed import",
      'build: get: (a, b) => (typeof require !== "undefined" ? require : a)[b]: computed import',
      'build: if (typeof require !== "undefined") return require.apply(this, arguments);: computed import',
      'build: import { createRequire as createBundleRequire } from "node:module";: module',
      'build: var __require = /* @__PURE__ */ ((x) => typeof require !== "undefined" ? require : typeof Proxy !== "undefined" ? new Proxy(x, {: computed import',
      // A property that happens to be named `eval`.
      "node_modules/.pnpm/fault@2.0.1/node_modules/fault/index.js: eval",
      // Only for a place without `module`, which the packed copy always has.
      "node_modules/.pnpm/format@0.2.2/node_modules/format/format.js: eval",
      "packages/pena/src/git/find-git.ts: child_process",
      "packages/pena/src/git/git-runner.ts: child_process",
      "packages/pena/src/prepare/time-limit.ts: vm",
    ]);
  });
});
