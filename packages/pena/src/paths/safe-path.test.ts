import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkRelativePath,
  isInside,
  isSafeName,
  resolveForRead,
  resolveRealRoot,
  SafePathError,
} from "./safe-path.js";
import { createTempFolders } from "../test-support/temp-folders.js";
import { problemOf } from "../test-support/problem-of.js";

const temp = createTempFolders("tulis-sp-");

afterEach(() => {
  temp.removeAll();
});

describe("isSafeName and checkRelativePath", () => {
  const bad: readonly (readonly [string, string])[] = [
    ["empty", ""],
    ["dot", "."],
    ["dot dot", ".."],
    ["slash", "a/b"],
    ["backslash", "a\\b"],
    ["NUL", "a\u0000b"],
    ["tab", "a\tb"],
    ["DEL", "a\u007fb"],
    ["C1", "a\u0085b"],
    ["too long", "a".repeat(256)],
  ];

  it.each(bad)("refuses a name that is %s", (_label, name) => {
    expect(isSafeName(name)).toBe(false);
    expect(() => {
      checkRelativePath(["ok", name]);
    }).toThrow(SafePathError);
  });

  it("accepts normal names, including 255 characters and flag-like names", () => {
    expect(isSafeName("a".repeat(255))).toBe(true);
    expect(isSafeName("--output=x.md")).toBe(true);
    expect(isSafeName(".tulis")).toBe(true);
    expect(isSafeName("na me.md")).toBe(true);
  });

  it("refuses an empty path with the bad-name problem", () => {
    expect(() => {
      checkRelativePath([]);
    }).toThrow(expect.objectContaining({ problem: "bad-name" }));
  });

  it("gives fixed messages with no name in them", () => {
    expect(() => {
      checkRelativePath(["secret-name", ".."]);
    }).toThrow(
      expect.objectContaining({
        message: "A file or folder name is not allowed.",
      }),
    );
  });
});

describe("isInside", () => {
  it("is false for the root itself", () => {
    expect(isInside(join("/a", "repo"), join("/a", "repo"))).toBe(false);
  });

  it("is true for a child", () => {
    expect(isInside(join("/a", "repo"), join("/a", "repo", "x", "y"))).toBe(
      true,
    );
  });

  it("is false for the parent and for ..", () => {
    expect(isInside(join("/a", "repo"), join("/a"))).toBe(false);
    expect(isInside(join("/a", "repo"), join("/a", "repo", "..", "b"))).toBe(
      false,
    );
  });

  it("is false for a sibling with a shared prefix", () => {
    expect(isInside(join("/a", "repo"), join("/a", "repo-evil"))).toBe(false);
  });
});

describe("resolveRealRoot", () => {
  it("returns the real path", async () => {
    const dir = temp.make();
    expect(await resolveRealRoot(dir)).toBe(dir);
  });

  it("reports root-unreadable for a missing root", async () => {
    const dir = temp.make();
    expect(
      await problemOf(() => resolveRealRoot(join(dir, "nope")), SafePathError),
    ).toBe("root-unreadable");
  });
});

describe("resolveForRead", () => {
  it("gives undefined for a missing file (ENOENT)", async () => {
    const dir = temp.make();
    for (const allowLinks of [true, false]) {
      expect(await resolveForRead(dir, ["a", "b.md"], { allowLinks })).toBe(
        undefined,
      );
    }
  });

  it("gives undefined when a file is used as a folder (ENOTDIR)", async () => {
    const dir = temp.make();
    writeFileSync(join(dir, "a"), "x");
    for (const allowLinks of [true, false]) {
      expect(await resolveForRead(dir, ["a", "b.md"], { allowLinks })).toBe(
        undefined,
      );
    }
  });

  it("finds an existing file", async () => {
    const dir = temp.make();
    mkdirSync(join(dir, "a"));
    writeFileSync(join(dir, "a", "b.md"), "x");
    for (const allowLinks of [true, false]) {
      expect(await resolveForRead(dir, ["a", "b.md"], { allowLinks })).toBe(
        join(dir, "a", "b.md"),
      );
    }
  });

  it("checks names first", async () => {
    const dir = temp.make();
    expect(
      await problemOf(
        () => resolveForRead(dir, ["..", "x"], { allowLinks: true }),
        SafePathError,
      ),
    ).toBe("bad-name");
  });

  it("follows a folder link inside the root only when allowed", async () => {
    const dir = temp.make();
    mkdirSync(join(dir, "real"));
    writeFileSync(join(dir, "real", "f.md"), "x");
    symlinkSync(join(dir, "real"), join(dir, "link"), "junction");
    expect(
      await resolveForRead(dir, ["link", "f.md"], { allowLinks: true }),
    ).toBe(join(dir, "real", "f.md"));
    expect(
      await problemOf(
        () => resolveForRead(dir, ["link", "f.md"], { allowLinks: false }),
        SafePathError,
      ),
    ).toBe("link-refused");
  });
});
