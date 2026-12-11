import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { expectFasterThanAsync } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import {
  createFolders,
  planWrite,
  readRegularFileCapped,
  removeFolderTree,
  writeFileAtomic,
} from "./safe-file.js";
import { problemOf } from "../test-support/problem-of.js";
import { createTempFolders } from "../test-support/temp-folders.js";
import {
  resolveForRead,
  resolveRealRoot,
  SafePathError,
  type RelativePath,
} from "./safe-path.js";

const isWindows = process.platform === "win32";
const temp = createTempFolders("tulis-ss-");

afterEach(() => {
  temp.removeAll();
});

/** Plan, create folders and write: the way a caller writes a file. */
async function writeSafely(
  root: string,
  path: RelativePath,
  text: string,
): Promise<void> {
  const plan = await planWrite(root, path);
  const folder = await createFolders(plan);
  const mode = plan.target.kind === "file" ? plan.target.mode : 0o644;
  await writeFileAtomic(folder, plan.fileName, text, mode);
}

const C1 = String.fromCodePoint(0x85);
const NUL = String.fromCodePoint(0);
const ESC = String.fromCodePoint(0x1b);

describe("bad names are refused before any file system call", () => {
  const attacks: readonly (readonly [string, RelativePath])[] = [
    ["dot dot", [".."]],
    ["dot dot in the middle", ["a", "..", "b"]],
    ["absolute segment", [resolve("/etc", "passwd")]],
    ["slash", ["a/b"]],
    ["backslash", ["a\\b"]],
    ["NUL", [`a${NUL}b`]],
    ["escape character", [`a${ESC}b`]],
    ["C1 character", [`a${C1}b`]],
    ["empty path", []],
  ];

  it("control: joining the segments without a check leaves the root", () => {
    const parent = temp.make();
    const root = join(parent, "root");
    mkdirSync(root);
    writeFileSync(join(parent, "secret.txt"), "SECRET");
    expect(readFileSync(join(root, "..", "secret.txt"), "utf8")).toBe("SECRET");
    expect(resolve(root, join(parent, "secret.txt"))).toBe(
      join(parent, "secret.txt"),
    );
  });

  it.each(attacks)(
    "refuses %s, even when the root does not exist",
    async (_label, path) => {
      // A missing root: any file system call would give undefined or another
      // error, never bad-name.
      const missing = join(temp.make(), "no-such-root");
      expect(
        await problemOf(
          () => resolveForRead(missing, path, { allowLinks: true }),
          SafePathError,
        ),
      ).toBe("bad-name");
      expect(
        await problemOf(
          () => resolveForRead(missing, path, { allowLinks: false }),
          SafePathError,
        ),
      ).toBe("bad-name");
      expect(
        await problemOf(() => planWrite(missing, path), SafePathError),
      ).toBe("bad-name");
      expect(
        await problemOf(() => removeFolderTree(missing, path), SafePathError),
      ).toBe("bad-name");
    },
  );

  it("control: a name that is allowed reaches the file system", async () => {
    const missing = join(temp.make(), "no-such-root");
    expect(await resolveForRead(missing, ["fine"], { allowLinks: false })).toBe(
      undefined,
    );
  });
});

describe("a folder link pointing outside the root", () => {
  it("is refused on read and on write, and nothing appears outside", async () => {
    const root = temp.make();
    const outside = temp.make();
    writeFileSync(join(outside, "f.md"), "OUTSIDE");
    symlinkSync(outside, join(root, "link"), "junction");

    // Control: a plain read and write go through the link.
    expect(readFileSync(join(root, "link", "f.md"), "utf8")).toBe("OUTSIDE");
    writeFileSync(join(root, "link", "planted.md"), "x");
    expect(existsSync(join(outside, "planted.md"))).toBe(true);
    rmSync(join(outside, "planted.md"));

    const realRoot = await resolveRealRoot(root);
    expect(
      await problemOf(
        () => resolveForRead(realRoot, ["link", "f.md"], { allowLinks: true }),
        SafePathError,
      ),
    ).toBe("outside-root");
    expect(
      await problemOf(
        () => writeSafely(realRoot, ["link", "new.md"], "x"),
        SafePathError,
      ),
    ).toBe("not-a-real-folder");
    expect(
      await problemOf(
        () => writeSafely(realRoot, ["link", "f.md"], "x"),
        SafePathError,
      ),
    ).toBe("not-a-real-folder");
    expect(readdirSync(outside)).toEqual(["f.md"]);
    expect(readFileSync(join(outside, "f.md"), "utf8")).toBe("OUTSIDE");
  });
});

describe("a file link pointing outside the root", () => {
  it.skipIf(isWindows)(
    "is refused on read and on write, and the outside file is unchanged",
    async () => {
      const root = temp.make();
      const outside = temp.make();
      const secret = join(outside, "secret.md");
      writeFileSync(secret, "ORIGINAL");
      symlinkSync(secret, join(root, "f.md"));

      // Control: a plain write follows the link.
      writeFileSync(join(root, "f.md"), "CHANGED");
      expect(readFileSync(secret, "utf8")).toBe("CHANGED");
      writeFileSync(secret, "ORIGINAL");

      const realRoot = await resolveRealRoot(root);
      expect(
        await problemOf(
          () => resolveForRead(realRoot, ["f.md"], { allowLinks: true }),
          SafePathError,
        ),
      ).toBe("outside-root");
      expect(
        await problemOf(
          () => writeSafely(realRoot, ["f.md"], "NEW"),
          SafePathError,
        ),
      ).toBe("not-a-file");
      expect(readFileSync(secret, "utf8")).toBe("ORIGINAL");
    },
  );
});

describe("a link that stays inside the root", () => {
  it.skipIf(isWindows)(
    "is read when links are allowed, refused otherwise, never written",
    async () => {
      const root = temp.make();
      writeFileSync(join(root, "real.md"), "REAL");
      symlinkSync(join(root, "real.md"), join(root, "link.md"));
      const realRoot = await resolveRealRoot(root);

      const found = await resolveForRead(realRoot, ["link.md"], {
        allowLinks: true,
      });
      expect(found).toBe(join(realRoot, "real.md"));
      expect(
        await problemOf(
          () => resolveForRead(realRoot, ["link.md"], { allowLinks: false }),
          SafePathError,
        ),
      ).toBe("link-refused");
      expect(
        await problemOf(
          () => writeSafely(realRoot, ["link.md"], "NEW"),
          SafePathError,
        ),
      ).toBe("not-a-file");
      expect(readFileSync(join(root, "real.md"), "utf8")).toBe("REAL");
    },
  );

  it("a folder link inside the root is read, refused, and not written through", async () => {
    const root = temp.make();
    mkdirSync(join(root, "real"));
    writeFileSync(join(root, "real", "f.md"), "REAL");
    symlinkSync(join(root, "real"), join(root, "link"), "junction");
    const realRoot = await resolveRealRoot(root);

    expect(
      await resolveForRead(realRoot, ["link", "f.md"], { allowLinks: true }),
    ).toBe(join(realRoot, "real", "f.md"));
    expect(
      await problemOf(
        () => resolveForRead(realRoot, ["link", "f.md"], { allowLinks: false }),
        SafePathError,
      ),
    ).toBe("link-refused");
    expect(
      await problemOf(
        () => writeSafely(realRoot, ["link", "f.md"], "NEW"),
        SafePathError,
      ),
    ).toBe("not-a-real-folder");
    expect(readFileSync(join(root, "real", "f.md"), "utf8")).toBe("REAL");
  });
});

describe("a name that looks like a command flag", () => {
  it("is written and read as a plain file", async () => {
    const root = temp.make();
    const realRoot = await resolveRealRoot(root);
    await writeSafely(realRoot, ["--output=x.md"], "FLAG");
    await writeSafely(realRoot, ["--dir", "--output=x.md"], "NESTED");

    expect(readdirSync(root).sort()).toEqual(["--dir", "--output=x.md"]);
    expect(existsSync(join(root, "x.md"))).toBe(false);

    const found = await resolveForRead(realRoot, ["--output=x.md"], {
      allowLinks: false,
    });
    expect(found).toBeDefined();
    const bytes = await readRegularFileCapped(found ?? "", 100);
    expect(bytes.toString("utf8")).toBe("FLAG");

    await removeFolderTree(realRoot, ["--dir"]);
    expect(readdirSync(root)).toEqual(["--output=x.md"]);
  });
});

describe("removeFolderTree", () => {
  it("refuses a last segment that is a link to an outside folder", async () => {
    const root = temp.make();
    const outside = temp.make();
    mkdirSync(join(outside, "sub"));
    writeFileSync(join(outside, "sub", "f.md"), "KEEP");
    writeFileSync(join(outside, "g.md"), "KEEP");
    symlinkSync(outside, join(root, "cache"), "junction");

    // Control: deleting the link's real path takes the outside files.
    const copy = temp.make();
    writeFileSync(join(copy, "f.md"), "x");
    symlinkSync(copy, join(root, "copy-link"), "junction");
    rmSync(realpathSync(join(root, "copy-link")), {
      recursive: true,
      force: true,
    });
    expect(existsSync(join(copy, "f.md"))).toBe(false);
    rmSync(join(root, "copy-link"), { force: true });

    const realRoot = await resolveRealRoot(root);
    expect(
      await problemOf(
        () => removeFolderTree(realRoot, ["cache"]),
        SafePathError,
      ),
    ).toBe("not-a-real-folder");
    expect(readdirSync(outside).sort()).toEqual(["g.md", "sub"]);
    expect(readFileSync(join(outside, "sub", "f.md"), "utf8")).toBe("KEEP");
  });

  it("refuses a middle segment that is a link", async () => {
    const root = temp.make();
    const outside = temp.make();
    mkdirSync(join(outside, "cache"));
    writeFileSync(join(outside, "cache", "f.md"), "KEEP");
    symlinkSync(outside, join(root, "link"), "junction");
    const realRoot = await resolveRealRoot(root);
    expect(
      await problemOf(
        () => removeFolderTree(realRoot, ["link", "cache"]),
        SafePathError,
      ),
    ).toBe("not-a-real-folder");
    expect(existsSync(join(outside, "cache", "f.md"))).toBe(true);
  });

  it("removes a link inside the tree as a link and keeps the outside files", async () => {
    const root = temp.make();
    const outside = temp.make();
    writeFileSync(join(outside, "f.md"), "KEEP");
    mkdirSync(join(root, "cache"));
    writeFileSync(join(root, "cache", "own.md"), "x");
    symlinkSync(outside, join(root, "cache", "link"), "junction");
    const realRoot = await resolveRealRoot(root);

    await removeFolderTree(realRoot, ["cache"]);
    expect(existsSync(join(root, "cache"))).toBe(false);
    expect(readFileSync(join(outside, "f.md"), "utf8")).toBe("KEEP");
  });
});

describe("a FIFO as the target", () => {
  it.skipIf(isWindows)(
    "is refused without hanging",
    async () => {
      const root = temp.make();
      const fifo = join(root, "pipe");
      execFileSync("mkfifo", ["--", fifo]);
      // Guard: catches a hang or runaway loop, not a slowdown; disk work on
      // Windows CI runs 10 to 30 times slower. Alone this takes under 1 ms.
      await expectFasterThanAsync(
        async () => {
          expect(
            await problemOf(
              () => readRegularFileCapped(fifo, 100),
              SafePathError,
            ),
          ).toBe("not-a-file");
        },
        2000,
        { label: "refusing a FIFO" },
      );
    },
    5000,
  );
});
