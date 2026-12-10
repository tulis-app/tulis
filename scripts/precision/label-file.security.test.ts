import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LabelFileError,
  parseLabelFile,
  readLabelFile,
  renderLabelFile,
  writeLabelFile,
} from "./label-file.ts";
import { MAX_LABEL_FILE_BYTES } from "./precision-types.ts";
import type { LabelFile } from "./precision-types.ts";

// File symlinks need admin rights on Windows.
const isWindows = process.platform === "win32";

const FILE: LabelFile = {
  version: 1,
  made: "2026-12-10",
  corpora: [{ name: "c", commit: "a".repeat(40), docs: 1, flagsFound: 1 }],
  flags: [
    {
      key: "0123456789abcdef",
      corpus: "c",
      file: "a.md",
      line: 1,
      link: "https://github.com/o/r/blob/abc/a.md?plain=1#L1",
      name: "Heading case",
      checkId: "heading.case.h2plus",
      lineText: "## Hello",
      found: "title",
      expected: "sentence",
      counts: [{ value: "sentence", docs: 2 }],
      examples: [],
    },
  ],
  retired: [],
};
const TEXT = renderLabelFile(FILE);

let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tulis-labels-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function failure(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error) {
      return error;
    }
  }
  throw new Error("expected a failure");
}

describe("readLabelFile", () => {
  it("returns undefined when the file does not exist", async () => {
    expect(await readLabelFile(join(dir, "none.yaml"))).toBeUndefined();
  });

  it("reads a normal file", async () => {
    const path = join(dir, "labels.yaml");
    writeFileSync(path, TEXT);
    expect(await readLabelFile(path)).toEqual(FILE);
  });

  it.skipIf(isWindows)("refuses a symlink at the read path", async () => {
    const real = join(dir, "real.yaml");
    const link = join(dir, "link.yaml");
    writeFileSync(real, TEXT);
    symlinkSync(real, link);
    // Control: the link does lead to a readable file.
    expect(readFileSync(link, "utf8")).toBe(TEXT);
    const error = await failure(readLabelFile(link));
    expect(error).toBeInstanceOf(LabelFileError);
    expect(error.message).toContain("not a link");
  });

  it("refuses a folder", async () => {
    const folder = join(dir, "folder.yaml");
    mkdirSync(folder);
    expect(await failure(readLabelFile(folder))).toBeInstanceOf(LabelFileError);
  });

  // Padding is comment lines, so the file stays valid YAML at any size.
  function padded(bytes: number): string {
    const missing = bytes - TEXT.length;
    return `${TEXT}#${"x".repeat(missing - 2)}\n`;
  }

  it(
    "refuses a file one byte over the limit before reading it",
    {
      timeout: 30_000, // writes 8 MB
    },
    async () => {
      const path = join(dir, "big.yaml");
      writeFileSync(path, padded(MAX_LABEL_FILE_BYTES + 1));
      const error = await failure(readLabelFile(path));
      expect(error).toBeInstanceOf(LabelFileError);
      // This is the size check on the file itself, not the parser's own limit.
      expect(error.message).toContain("too big to read");
    },
  );

  it(
    "reads a file exactly at the limit",
    {
      timeout: 30_000, // writes and parses 8 MB
    },
    async () => {
      const path = join(dir, "limit.yaml");
      const text = padded(MAX_LABEL_FILE_BYTES);
      expect(Buffer.byteLength(text)).toBe(MAX_LABEL_FILE_BYTES);
      writeFileSync(path, text);
      expect(await readLabelFile(path)).toEqual(FILE);
    },
  );
});

describe("writeLabelFile", () => {
  it("writes a file that reads back, and leaves no temp file", async () => {
    const path = join(dir, "labels.yaml");
    await writeLabelFile(path, FILE);
    expect(readFileSync(path, "utf8")).toBe(TEXT);
    expect(readdirSync(dir)).toEqual(["labels.yaml"]);
    await writeLabelFile(path, { ...FILE, made: "2027-01-01" });
    expect(await readLabelFile(path)).toEqual({ ...FILE, made: "2027-01-01" });
  });

  it.skipIf(isWindows)(
    "refuses to replace a symlink at the write path",
    async () => {
      const real = join(dir, "real.yaml");
      const link = join(dir, "link.yaml");
      writeFileSync(real, "keep me");
      symlinkSync(real, link);
      const error = await failure(writeLabelFile(link, FILE));
      expect(error).toBeInstanceOf(LabelFileError);
      expect(readFileSync(real, "utf8")).toBe("keep me");
      expect(readdirSync(dir).sort()).toEqual(["link.yaml", "real.yaml"]);
    },
  );

  it("removes the temp file and reports plainly when the write fails", async () => {
    const path = join(dir, "missing-folder", "labels.yaml");
    const error = await failure(writeLabelFile(path, FILE));
    expect(error).toBeInstanceOf(LabelFileError);
    expect(error.message).toBe("The label file can't be written.");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("refuses a folder at the write path and leaves no temp file", async () => {
    const path = join(dir, "labels.yaml");
    mkdirSync(path);
    const error = await failure(writeLabelFile(path, FILE));
    expect(error).toBeInstanceOf(LabelFileError);
    expect(readdirSync(dir)).toEqual(["labels.yaml"]);
  });
});

describe("parseLabelFile with hostile text", () => {
  it("refuses a YAML alias bomb", () => {
    const lines = ['a: &a ["x", "x", "x", "x", "x", "x", "x", "x", "x"]'];
    let previous = "a";
    for (const name of ["b", "c", "d", "e", "f"]) {
      const items = Array.from({ length: 9 }, () => `*${previous}`).join(", ");
      lines.push(`${name}: &${name} [${items}]`);
      previous = name;
    }
    const bomb = `${TEXT}${lines.join("\n")}\n`;
    let message = "";
    try {
      parseLabelFile(bomb);
    } catch (error) {
      expect(error).toBeInstanceOf(LabelFileError);
      message = error instanceof Error ? error.message : "";
    }
    expect(message).toContain("not valid YAML");
    expect(message).toContain("alias");
  });

  it("rejects a __proto__ key in a flag and does not pollute Object.prototype", () => {
    const text = TEXT.replace(
      '    expected: "sentence"\n',
      '    expected: "sentence"\n    __proto__:\n      polluted: true\n',
    );
    expect(text).not.toBe(TEXT);
    let message = "";
    try {
      parseLabelFile(text);
    } catch (error) {
      expect(error).toBeInstanceOf(LabelFileError);
      message = error instanceof Error ? error.message : "";
    }
    expect(message).toContain("has a field that Tulis doesn't know");
    expect(message).toMatch(/line \d+/);
    expect(Reflect.get(Object.prototype, "polluted")).toBeUndefined();
    expect(Reflect.get({}, "polluted")).toBeUndefined();
  });
});
