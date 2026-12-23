import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import { loadConfig } from "../config/load-config.js";
import { createTempFolders } from "../test-support/temp-folders.js";
import { findDocsFolder } from "./detect-docs-folder.js";
import { includeGlobs, type DetectedSetup } from "./setup-model.js";
import { configFileExists, writeSetup } from "./write-setup.js";

const isWindows = process.platform === "win32";
/** Windows has no such permission bits, and root ignores them. */
const cannotDenyAccess = isWindows || process.getuid?.() === 0;
const temp = createTempFolders("tulis-setup-");

afterEach(() => {
  temp.removeAll();
});

function setup(
  branch: string,
  docsFolder?: string,
  key?: string,
): DetectedSetup {
  return {
    prodRef: {
      branch,
      ref: `refs/heads/${branch}`,
      commit: "0".repeat(40),
      source: "local",
    },
    docsFolder,
    docCount: 1,
    leftOut: 0,
    leftOutMostly: undefined,
    docTypes: {
      from: key === undefined ? "none" : "frontmatter",
      key,
      types: [],
    },
  };
}

function configPath(root: string): string {
  return join(root, ".tulis", "config.yaml");
}

describe("writeSetup", () => {
  it("writes the settings with a heading comment", async () => {
    const root = temp.make();
    expect(
      await writeSetup(root, setup("main", "content/en/docs", "content_type")),
    ).toEqual({ status: "written" });
    expect(readFileSync(configPath(root), "utf8")).toBe(
      [
        "# Tulis settings, found by tulis init. Edit them to fit your docs.",
        "version: 1",
        "prodBranch: main",
        "include:",
        "  - content/en/docs/**/*.md",
        "  - content/en/docs/**/*.mdx",
        "docTypes:",
        "  frontmatterKey: content_type",
        "",
      ].join("\n"),
    );
  });

  it("leaves out include and docTypes when there is nothing to say", async () => {
    const root = temp.make();
    await writeSetup(root, setup("main"));
    const text = readFileSync(configPath(root), "utf8");
    expect(text).not.toContain("include");
    expect(text).not.toContain("docTypes");
  });

  const eAcute = String.fromCodePoint(0xe9);
  it.each([
    ["feat/x", "my docs"],
    ["true", `guid${eAcute}s/fran${eAcute}ais`],
    ["1.0", "a #b"],
    ["null", "ab: c"],
    ["#x", "- a"],
    ["'q", "& 'a' \"b\""],
  ])("loads back branch %j and folder %j", async (branch, folder) => {
    const root = temp.make();
    await writeSetup(root, setup(branch, folder, "type"));
    const loaded = await loadConfig(root);
    expect(loaded.warnings).toEqual([]);
    expect(loaded.config).toEqual({
      ...DEFAULT_CONFIG,
      prodBranch: branch,
      include: [`${folder}/**/*.md`, `${folder}/**/*.mdx`],
      docTypes: { frontmatterKey: "type", rules: [] },
    });
  });

  it.each([
    "my docs",
    " docs",
    "docs ",
    "~",
    "- a",
    "#a",
    "%a",
    "&a",
    "a: b",
    "C:",
    "ab: c",
    "'q\"",
    "..a",
    "a..",
    "true",
    "...",
    "---",
    "$x^y",
    "a*b",
    "a[b]",
    "!a",
    "x".repeat(490),
    "x".repeat(491),
    String.fromCodePoint(0xfeff, 0x61),
    String.fromCodePoint(0x61, 0x2028, 0x62),
    String.fromCodePoint(0x61, 0xa0),
    String.fromCodePoint(0xfffe),
    String.fromCodePoint(0x1f600),
  ])("saves a detected folder that loads back, from %j", async (name) => {
    const found = [
      findDocsFolder([`${name}/docs/a.md`]),
      findDocsFolder([`top/${name}/a.md`]),
    ];
    // Below "top" there is always a folder to fall back to.
    expect(found[1]).toMatch(/^top/);
    for (const folder of found) {
      const root = temp.make();
      expect(await writeSetup(root, setup("main", folder))).toEqual({
        status: "written",
      });
      const loaded = await loadConfig(root);
      expect(loaded.warnings).toEqual([]);
      expect(loaded.config.include).toEqual(includeGlobs(folder));
    }
  });

  it("leaves an existing file byte for byte the same", async () => {
    const root = temp.make();
    mkdirSync(join(root, ".tulis"));
    const bytes = Buffer.from([0xff, 0x00, 0x3a, 0x0d, 0x0a]);
    writeFileSync(configPath(root), bytes);
    expect(await writeSetup(root, setup("main"))).toEqual({
      status: "already-present",
    });
    expect(readFileSync(configPath(root))).toEqual(bytes);
  });

  it("refuses a .tulis link out of the repo and writes nothing", async () => {
    const root = temp.make();
    const outside = temp.make();
    symlinkSync(outside, join(root, ".tulis"), "junction");
    // Control: a plain write goes through the link.
    writeFileSync(configPath(root), "x");
    expect(readdirSync(outside)).toEqual(["config.yaml"]);

    const empty = temp.make();
    const other = temp.make();
    symlinkSync(empty, join(other, ".tulis"), "junction");
    expect(await writeSetup(other, setup("main"))).toMatchObject({
      status: "refused",
    });
    expect(readdirSync(empty)).toEqual([]);
  });
});

describe("a .tulis folder that can't be looked into", () => {
  it("is refused when it is a link to itself", async () => {
    const root = temp.make();
    symlinkSync(join(root, ".tulis"), join(root, ".tulis"), "junction");
    expect(await configFileExists(root)).toBe(false);
    expect(await writeSetup(root, setup("main"))).toEqual({
      status: "refused",
      reason:
        "A folder in the way is not a real folder, so nothing was written.",
    });
  });

  it.skipIf(cannotDenyAccess)("is refused with no permission", async () => {
    const root = temp.make();
    const folder = join(root, ".tulis");
    mkdirSync(folder);
    writeFileSync(configPath(root), "keep");
    chmodSync(folder, 0o000);
    try {
      // Control: a plain look at the file fails.
      expect(() => lstatSync(configPath(root))).toThrow("EACCES");
      expect(await configFileExists(root)).toBe(false);
      expect(await writeSetup(root, setup("main"))).toEqual({
        status: "refused",
        reason: "The file could not be written.",
      });
    } finally {
      chmodSync(folder, 0o755);
    }
    expect(readFileSync(configPath(root), "utf8")).toBe("keep");
  });
});

describe("configFileExists", () => {
  it("is false with no file, and true for a file or a folder", async () => {
    const root = temp.make();
    expect(await configFileExists(root)).toBe(false);
    mkdirSync(configPath(root), { recursive: true });
    expect(await configFileExists(root)).toBe(true);
  });

  it("is true for a dangling link, which is left alone", async () => {
    const root = temp.make();
    mkdirSync(join(root, ".tulis"));
    const target = join(temp.make(), "gone");
    symlinkSync(target, configPath(root), "junction");
    expect(await configFileExists(root)).toBe(true);
    expect(await writeSetup(root, setup("main"))).toEqual({
      status: "already-present",
    });
    expect(existsSync(target)).toBe(false);
  });

  it.skipIf(isWindows)("is true for a link to a file outside", async () => {
    const root = temp.make();
    mkdirSync(join(root, ".tulis"));
    const target = join(temp.make(), "other.yaml");
    writeFileSync(target, "keep");
    symlinkSync(target, configPath(root));
    expect(await configFileExists(root)).toBe(true);
    await writeSetup(root, setup("main"));
    expect(readFileSync(target, "utf8")).toBe("keep");
  });
});
