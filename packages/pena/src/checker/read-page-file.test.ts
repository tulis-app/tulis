import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type * as SafeFileModule from "../paths/safe-file.js";
import { SafePathError } from "../paths/safe-path.js";
import { locatePageFile, readPageFile } from "./read-page-file.js";

// Lets one test stand in for a file that grows after the size check.
const growth = vi.hoisted(() => ({ active: false }));

vi.mock("../paths/safe-file.js", async (importOriginal) => {
  const original = await importOriginal<typeof SafeFileModule>();
  return {
    ...original,
    readRegularFileCapped: (file: string, maxBytes: number) => {
      if (growth.active) throw new SafePathError("too-large");
      return original.readRegularFileCapped(file, maxBytes);
    },
  };
});

let root: string;
let repo: string;

function read(path: string, maxFileSize = 1000) {
  return readPageFile({
    repoRoot: repo,
    absolutePath: join(repo, path),
    maxFileSize,
  });
}

/** True when the temp folder treats names that differ only in case as one. */
function probeCaseInsensitive(): boolean {
  const folder = mkdtempSync(join(tmpdir(), "tulis-page-case-"));
  try {
    writeFileSync(join(folder, "CaseProbe.txt"), "x");
    return existsSync(join(folder, "caseprobe.txt"));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const isCaseInsensitive = probeCaseInsensitive();

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "tulis-page-")));
  repo = join(root, "repo");
  mkdirSync(join(repo, "docs"), { recursive: true });
  writeFileSync(join(repo, "page.md"), "# Hello\n");
  writeFileSync(join(repo, "docs", "Guide.md"), "# Guide\n");
  writeFileSync(join(repo, "exact.md"), "a".repeat(10));
  writeFileSync(join(repo, "big.md"), "");
  truncateSync(join(repo, "big.md"), 11);
  writeFileSync(join(repo, "bad.md"), Buffer.from([0x61, 0xff, 0x62]));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("readPageFile", () => {
  it("reads a page", async () => {
    expect(await read("page.md")).toEqual({
      kind: "read",
      path: "page.md",
      text: "# Hello\n",
    });
  });

  it("reads a page in a sub-folder with forward slashes", async () => {
    expect(await read(join("docs", "Guide.md"))).toEqual({
      kind: "read",
      path: "docs/Guide.md",
      text: "# Guide\n",
    });
  });

  it("reports a missing path", async () => {
    expect(await read("nope.md")).toEqual({ kind: "missing" });
    expect(await read(join("nope", "x.md"))).toEqual({ kind: "missing" });
  });

  it("reports a folder as not a file", async () => {
    expect(await read("docs")).toEqual({ kind: "not-a-file" });
  });

  it("returns the size of a page that is too large, without reading it", async () => {
    expect(await read("big.md", 10)).toEqual({
      kind: "too-large",
      path: "big.md",
      size: 11,
    });
  });

  it("reports a page that grows after the size check as too large", async () => {
    growth.active = true;
    try {
      expect(await read("exact.md", 10)).toEqual({
        kind: "too-large",
        path: "exact.md",
        size: 11,
      });
    } finally {
      growth.active = false;
    }
  });

  it("reads a page exactly at the limit", async () => {
    const result = await read("exact.md", 10);
    expect(result).toEqual({
      kind: "read",
      path: "exact.md",
      text: "a".repeat(10),
    });
  });

  it("decodes invalid UTF-8 like toString", async () => {
    const result = await read("bad.md");
    expect(result).toEqual({
      kind: "read",
      path: "bad.md",
      text: Buffer.from([0x61, 0xff, 0x62]).toString("utf8"),
    });
  });

  it("rejects when the repo root does not exist", async () => {
    await expect(
      readPageFile({
        repoRoot: join(root, "missing"),
        absolutePath: join(root, "missing", "a.md"),
        maxFileSize: 10,
      }),
    ).rejects.toThrow();
  });

  it.skipIf(!isCaseInsensitive)(
    "returns the stored spelling for a path typed in other case",
    async () => {
      expect(await read(join("DOCS", "guide.MD"))).toEqual({
        kind: "read",
        path: "docs/Guide.md",
        text: "# Guide\n",
      });
    },
  );
});

describe("locatePageFile", () => {
  function locate(path: string) {
    return locatePageFile({ repoRoot: repo, absolutePath: join(repo, path) });
  }

  it("finds a page and gives its repo path", async () => {
    expect(await locate(join("docs", "Guide.md"))).toEqual({
      kind: "found",
      path: "docs/Guide.md",
    });
  });

  it("finds a page of any size, as it does not read it", async () => {
    growth.active = true;
    try {
      expect(await locate("big.md")).toEqual({
        kind: "found",
        path: "big.md",
      });
    } finally {
      growth.active = false;
    }
  });

  it("reports a missing path and a folder", async () => {
    expect(await locate("nope.md")).toEqual({ kind: "missing" });
    expect(await locate("docs")).toEqual({ kind: "not-a-file" });
  });

  it.skipIf(!isCaseInsensitive)(
    "returns the stored spelling for a path typed in other case",
    async () => {
      expect(await locate(join("DOCS", "guide.MD"))).toEqual({
        kind: "found",
        path: "docs/Guide.md",
      });
    },
  );
});
