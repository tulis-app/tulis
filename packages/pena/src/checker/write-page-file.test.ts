import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writePageFile } from "./write-page-file.js";

const isWindows = process.platform === "win32";

let repo: string;

beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), "tulis-write-")));
  mkdirSync(join(repo, "docs"));
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe("writePageFile", () => {
  it("saves the new text when the page is unchanged", async () => {
    writeFileSync(join(repo, "docs", "a.md"), "log in\n");
    const result = await writePageFile({
      repoRoot: repo,
      path: "docs/a.md",
      expectedText: "log in\n",
      text: "sign in\n",
    });
    expect(result).toEqual({ kind: "written" });
    expect(readFileSync(join(repo, "docs", "a.md"), "utf8")).toBe("sign in\n");
    expect(readdirSync(join(repo, "docs"))).toEqual(["a.md"]);
  });

  it("keeps a byte order mark and CRLF endings it is given", async () => {
    const before = "\uFEFFa\r\nb\r\n";
    writeFileSync(join(repo, "a.md"), before);
    await writePageFile({
      repoRoot: repo,
      path: "a.md",
      expectedText: before,
      text: "\uFEFFa\r\nB\r\n",
    });
    expect(readFileSync(join(repo, "a.md"), "utf8")).toBe("\uFEFFa\r\nB\r\n");
  });

  it.skipIf(isWindows)("keeps the mode bits", async () => {
    const file = join(repo, "a.md");
    writeFileSync(file, "x\n");
    chmodSync(file, 0o640);
    await writePageFile({
      repoRoot: repo,
      path: "a.md",
      expectedText: "x\n",
      text: "y\n",
    });
    expect(statSync(file).mode & 0o777).toBe(0o640);
  });

  it("reports a missing page and creates nothing", async () => {
    const result = await writePageFile({
      repoRoot: repo,
      path: "docs/none.md",
      expectedText: "x",
      text: "y",
    });
    expect(result).toEqual({ kind: "missing" });
    const deeper = await writePageFile({
      repoRoot: repo,
      path: "nofolder/none.md",
      expectedText: "x",
      text: "y",
    });
    expect(deeper).toEqual({ kind: "missing" });
    expect(readdirSync(repo)).toEqual(["docs"]);
    expect(readdirSync(join(repo, "docs"))).toEqual([]);
  });

  it("reports a folder as not a file", async () => {
    const result = await writePageFile({
      repoRoot: repo,
      path: "docs",
      expectedText: "x",
      text: "y",
    });
    expect(result).toEqual({ kind: "not-a-file" });
  });
});
