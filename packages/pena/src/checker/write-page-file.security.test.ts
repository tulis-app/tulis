import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writePageFile } from "./write-page-file.js";

const isWindows = process.platform === "win32";

let root: string;
let repo: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "tulis-write-sec-")));
  repo = join(root, "repo");
  mkdirSync(join(repo, "real"), { recursive: true });
  mkdirSync(join(root, "elsewhere"));
  writeFileSync(join(root, "outside.md"), "outside\n");
  writeFileSync(join(root, "elsewhere", "x.md"), "x\n");
  writeFileSync(join(repo, "real", "page.md"), "page\n");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function write(path: string, expectedText: string, text = "NEW\n") {
  return writePageFile({ repoRoot: repo, path, expectedText, text });
}

describe("writePageFile attacks", () => {
  it.skipIf(isWindows)("refuses a page that is a link", async () => {
    symlinkSync(join(root, "outside.md"), join(repo, "link.md"));
    const result = await write("link.md", "outside\n");
    expect(result).toEqual({ kind: "link" });
    expect(readFileSync(join(root, "outside.md"), "utf8")).toBe("outside\n");
    expect(readdirSync(root).sort()).toEqual([
      "elsewhere",
      "outside.md",
      "repo",
    ]);
  });

  it.skipIf(isWindows)(
    "shows that a plain write through the link lands outside",
    () => {
      symlinkSync(join(root, "outside.md"), join(repo, "link.md"));
      writeFileSync(join(repo, "link.md"), "NEW\n");
      expect(readFileSync(join(root, "outside.md"), "utf8")).toBe("NEW\n");
    },
  );

  it("refuses a link folder on the way, even to a folder inside the repo", async () => {
    symlinkSync(join(root, "elsewhere"), join(repo, "outdir"), "junction");
    symlinkSync(join(repo, "real"), join(repo, "indir"), "junction");
    expect((await write("outdir/x.md", "x\n")).kind).toBe("link");
    expect((await write("indir/page.md", "page\n")).kind).toBe("link");
    expect(readFileSync(join(root, "elsewhere", "x.md"), "utf8")).toBe("x\n");
    expect(readFileSync(join(repo, "real", "page.md"), "utf8")).toBe("page\n");
  });

  it("shows that a plain write through a link folder lands outside", () => {
    symlinkSync(join(root, "elsewhere"), join(repo, "outdir"), "junction");
    writeFileSync(join(repo, "outdir", "x.md"), "NEW\n");
    expect(readFileSync(join(root, "elsewhere", "x.md"), "utf8")).toBe("NEW\n");
  });

  it("leaves a page that changed since it was read", async () => {
    const file = join(repo, "page.md");
    writeFileSync(file, "edited meanwhile\n");
    const result = await write("page.md", "page\n");
    expect(result).toEqual({ kind: "changed" });
    expect(readFileSync(file, "utf8")).toBe("edited meanwhile\n");
    expect(readdirSync(repo).sort()).toEqual(["page.md", "real"]);
  });

  it("leaves a page changed to text of the same length", async () => {
    const file = join(repo, "page.md");
    writeFileSync(file, "pagE\n");
    expect(await write("page.md", "page\n")).toEqual({ kind: "changed" });
    expect(readFileSync(file, "utf8")).toBe("pagE\n");
  });

  it("leaves a page that grew since it was read", async () => {
    const file = join(repo, "page.md");
    writeFileSync(file, "page\nplus a lot more text\n");
    expect(await write("page.md", "page\n")).toEqual({ kind: "changed" });
    expect(readFileSync(file, "utf8")).toBe("page\nplus a lot more text\n");
  });

  it("leaves a page whose bytes are not valid UTF-8", async () => {
    const file = join(repo, "bad.md");
    const bytes = Buffer.from([0x61, 0xff, 0x62, 0x0a]);
    writeFileSync(file, bytes);
    const expectedText = bytes.toString("utf8");
    expect(expectedText).toContain(String.fromCodePoint(0xfffd));
    const result = await write("bad.md", expectedText);
    expect(result).toEqual({ kind: "not-utf8" });
    expect(readFileSync(file).equals(bytes)).toBe(true);
    expect(readdirSync(repo).sort()).toEqual(["bad.md", "real"]);
  });

  it("says not-a-file for a folder at the page path", async () => {
    mkdirSync(join(repo, "folder.md"));
    expect(await write("folder.md", "")).toEqual({ kind: "not-a-file" });
  });

  it("refuses a path with ..", async () => {
    expect((await write("../outside.md", "outside\n")).kind).toBe("bad-name");
    expect((await write("real/../../outside.md", "outside\n")).kind).toBe(
      "bad-name",
    );
    expect(readFileSync(join(root, "outside.md"), "utf8")).toBe("outside\n");
  });

  it("refuses an empty path and one with a backslash", async () => {
    expect((await write("", "x")).kind).toBe("bad-name");
    expect((await write("real\\page.md", "x")).kind).toBe("bad-name");
  });

  it("writes a file named like a flag as itself", async () => {
    writeFileSync(join(repo, "--write.md"), "old\n");
    const result = await write("--write.md", "old\n", "new\n");
    expect(result).toEqual({ kind: "written" });
    expect(readFileSync(join(repo, "--write.md"), "utf8")).toBe("new\n");
    expect(readdirSync(repo).sort()).toEqual(["--write.md", "real"]);
  });

  it.skipIf(isWindows)("keeps the mode bits", async () => {
    const file = join(repo, "mode.md");
    writeFileSync(file, "old\n");
    chmodSync(file, 0o600);
    await write("mode.md", "old\n", "new\n");
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("never creates a missing page or folder", async () => {
    expect((await write("real/new.md", "")).kind).toBe("missing");
    expect((await write("nope/new.md", "")).kind).toBe("missing");
    expect(readdirSync(join(repo, "real"))).toEqual(["page.md"]);
    expect(readdirSync(repo)).toEqual(["real"]);
  });

  it.skipIf(isWindows)("leaves no temp file when the write fails", async () => {
    const folder = join(repo, "locked");
    mkdirSync(folder);
    writeFileSync(join(folder, "a.md"), "old\n");
    chmodSync(folder, 0o500);
    try {
      // Guard: the folder refuses the temp file, so none exists to clean up
      // (and a user who can write anyway makes this pass too). Cleanup after
      // a failed rename is proven in the safe-file tests.
      await write("locked/a.md", "old\n", "new\n").catch(() => undefined);
      const names = readdirSync(folder);
      expect(names.filter((n) => n.endsWith(".tmp"))).toEqual([]);
    } finally {
      chmodSync(folder, 0o700);
    }
  });
});
