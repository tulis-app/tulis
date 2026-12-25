import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { locatePageFile, readPageFile } from "./read-page-file.js";

const isWindows = process.platform === "win32";

const CONTROL_NAME = "bad\u0001name.md";

/** True when the file system allows a name with a control character. */
function probeControlName(): boolean {
  const folder = mkdtempSync(join(tmpdir(), "tulis-page-ctl-"));
  try {
    writeFileSync(join(folder, CONTROL_NAME), "x");
    return true;
  } catch {
    return false;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const canMakeControlName = probeControlName();

let root: string;
let repo: string;

function read(absolutePath: string) {
  return readPageFile({ repoRoot: repo, absolutePath, maxFileSize: 1000 });
}

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "tulis-page-sec-")));
  repo = join(root, "repo");
  mkdirSync(join(repo, "real"), { recursive: true });
  mkdirSync(join(root, "elsewhere"));
  writeFileSync(join(root, "outside.md"), "# Outside\n");
  writeFileSync(join(root, "elsewhere", "x.md"), "# X\n");
  writeFileSync(join(repo, "inside.md"), "# Inside\n");
  writeFileSync(join(repo, "real", "page.md"), "# Page\n");
  writeFileSync(join(repo, "--x.md"), "# Dashes\n");
  if (canMakeControlName) writeFileSync(join(repo, CONTROL_NAME), "# Bad\n");
  // Folder links work everywhere as junctions.
  symlinkSync(join(repo, "real"), join(repo, "linkdir"), "junction");
  symlinkSync(join(root, "elsewhere"), join(repo, "outdir"), "junction");
  // A link above the repo root, like /tmp on macOS.
  symlinkSync(repo, join(root, "linkroot"), "junction");
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("readPageFile security", () => {
  it("refuses ../outside.md from inside the repo", async () => {
    expect(await read(repo + sep + ".." + sep + "outside.md")).toEqual({
      kind: "outside-repo",
    });
  });

  it("refuses an absolute path outside the repo", async () => {
    expect(await read(join(root, "outside.md"))).toEqual({
      kind: "outside-repo",
    });
  });

  it.skipIf(isWindows)(
    "refuses a link to a file outside the repo",
    async () => {
      symlinkSync(join(root, "outside.md"), join(repo, "out-link.md"));
      expect(await read(join(repo, "out-link.md"))).toEqual({ kind: "link" });
    },
  );

  it.skipIf(isWindows)("refuses a link to a file inside the repo", async () => {
    symlinkSync(join(repo, "inside.md"), join(repo, "in-link.md"));
    expect(await read(join(repo, "in-link.md"))).toEqual({ kind: "link" });
  });

  it("refuses a folder link to a folder inside the repo", async () => {
    expect(await read(join(repo, "linkdir"))).toEqual({ kind: "link" });
    expect(await read(join(repo, "linkdir", "page.md"))).toEqual({
      kind: "link",
    });
  });

  it("refuses a page reached through a folder link to outside the repo", async () => {
    expect(await read(join(repo, "outdir", "x.md"))).toEqual({
      kind: "link",
    });
  });

  describe("when the repo root is reached through a link", () => {
    it("reads a page typed through the link, with the real root given", async () => {
      expect(
        await readPageFile({
          repoRoot: repo,
          absolutePath: join(root, "linkroot", "real", "page.md"),
          maxFileSize: 1000,
        }),
      ).toEqual({ kind: "read", path: "real/page.md", text: "# Page\n" });
    });

    it("reads a page typed in the real form, with the link given as root", async () => {
      expect(
        await readPageFile({
          repoRoot: join(root, "linkroot"),
          absolutePath: join(repo, "real", "page.md"),
          maxFileSize: 1000,
        }),
      ).toEqual({ kind: "read", path: "real/page.md", text: "# Page\n" });
    });

    it("reads a page when both are typed through the link", async () => {
      const linked = join(root, "linkroot");
      expect(
        await readPageFile({
          repoRoot: linked,
          absolutePath: join(linked, "real", "page.md"),
          maxFileSize: 1000,
        }),
      ).toEqual({ kind: "read", path: "real/page.md", text: "# Page\n" });
    });

    it("still refuses a link folder below the linked root", async () => {
      const linked = join(root, "linkroot");
      expect(
        await readPageFile({
          repoRoot: linked,
          absolutePath: join(linked, "linkdir", "page.md"),
          maxFileSize: 1000,
        }),
      ).toEqual({ kind: "link" });
    });
  });

  it("reads a file named --x.md normally", async () => {
    expect(await read(join(repo, "--x.md"))).toEqual({
      kind: "read",
      path: "--x.md",
      text: "# Dashes\n",
    });
  });

  it.skipIf(!canMakeControlName)(
    "refuses a name with a control character",
    async () => {
      expect(await read(join(repo, CONTROL_NAME))).toEqual({
        kind: "bad-name",
      });
    },
  );
});

describe("locatePageFile security", () => {
  function locate(absolutePath: string) {
    return locatePageFile({ repoRoot: repo, absolutePath });
  }

  it("refuses a page outside the repo", async () => {
    expect(await locate(repo + sep + ".." + sep + "outside.md")).toEqual({
      kind: "outside-repo",
    });
    expect(await locate(join(root, "outside.md"))).toEqual({
      kind: "outside-repo",
    });
  });

  it("refuses a folder link on the way to the page", async () => {
    const outside = join(repo, "outdir", "x.md");
    // Control: plain file access does follow the link.
    expect(readFileSync(outside, "utf8")).toBe("# X\n");
    expect(await locate(outside)).toEqual({ kind: "link" });
    expect(await locate(join(repo, "linkdir", "page.md"))).toEqual({
      kind: "link",
    });
  });

  it.skipIf(isWindows)("refuses a link as the page", async () => {
    const link = join(repo, "find-link.md");
    symlinkSync(join(root, "outside.md"), link);
    // Control: plain file access does follow the link.
    expect(readFileSync(link, "utf8")).toBe("# Outside\n");
    expect(await locate(link)).toEqual({ kind: "link" });
  });

  it.skipIf(isWindows)(
    "refuses a link outside the repo that points to a page inside it",
    async () => {
      const link = join(root, "into-repo.md");
      symlinkSync(join(repo, "inside.md"), link);
      // Control: plain file access does follow the link.
      expect(readFileSync(link, "utf8")).toBe("# Inside\n");
      expect(await locate(link)).toEqual({ kind: "link" });
      expect(await read(link)).toEqual({ kind: "link" });
    },
  );

  it.skipIf(!canMakeControlName)(
    "refuses a name with a control character",
    async () => {
      expect(await locate(join(repo, CONTROL_NAME))).toEqual({
        kind: "bad-name",
      });
    },
  );
});
