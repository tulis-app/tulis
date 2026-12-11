import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
  chmodSync,
} from "node:fs";
import { join } from "node:path";
import { expectFasterThanAsync } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import {
  createFolders,
  planWrite,
  readRegularFileCapped,
  removeFolderTree,
  writeFileAtomic,
} from "./safe-file.js";
import { SafePathError } from "./safe-path.js";
import { createTempFolders } from "../test-support/temp-folders.js";
import { problemOf } from "../test-support/problem-of.js";

const isWindows = process.platform === "win32";
const temp = createTempFolders("tulis-sf-");

afterEach(() => {
  temp.removeAll();
});

describe("readRegularFileCapped", () => {
  it("reads small files fast even with a huge cap", async () => {
    // The old code zeroed maxBytes + 1 bytes (64 MiB here) on every read:
    // about 3.6 ms each, 3.6 s for 1,000 reads. Now it takes about 65 ms in all.
    // Guard: catches a hang or runaway loop, not a slowdown; disk work on
    // Windows CI runs 10 to 30 times slower. The limit is about 30 times the
    // time alone on a Mac, so only a change as big as the old code fails it.
    const dir = temp.make();
    writeFileSync(join(dir, "f"), "tiny");
    await expectFasterThanAsync(
      async () => {
        for (let n = 0; n < 1000; n += 1) {
          const bytes = await readRegularFileCapped(
            join(dir, "f"),
            64 * 1024 * 1024,
          );
          expect(bytes.toString("utf8")).toBe("tiny");
        }
      },
      2000,
      { label: "1,000 small reads with a 64 MiB cap" },
    );
  });

  it("reads a file bigger than one chunk and an empty file", async () => {
    const dir = temp.make();
    const big = "x".repeat(200_000);
    writeFileSync(join(dir, "big"), big);
    writeFileSync(join(dir, "empty"), "");
    expect(
      (await readRegularFileCapped(join(dir, "big"), 200_000)).length,
    ).toBe(200_000);
    expect((await readRegularFileCapped(join(dir, "empty"), 10)).length).toBe(
      0,
    );
  });

  it("reads a file of exactly maxBytes", async () => {
    const dir = temp.make();
    writeFileSync(join(dir, "f"), "12345");
    const bytes = await readRegularFileCapped(join(dir, "f"), 5);
    expect(bytes.toString("utf8")).toBe("12345");
  });

  it("refuses a file one byte over", async () => {
    const dir = temp.make();
    writeFileSync(join(dir, "f"), "123456");
    expect(
      await problemOf(
        () => readRegularFileCapped(join(dir, "f"), 5),
        SafePathError,
      ),
    ).toBe("too-large");
  });

  it("refuses a folder", async () => {
    const dir = temp.make();
    expect(
      await problemOf(() => readRegularFileCapped(dir, 5), SafePathError),
    ).toBe("not-a-file");
  });
});

describe("planWrite", () => {
  it("plans a fresh path", async () => {
    const dir = temp.make();
    const plan = await planWrite(dir, ["a", "b", "f.md"]);
    expect(plan).toEqual({
      existingFolder: dir,
      missingFolders: ["a", "b"],
      fileName: "f.md",
      target: { kind: "missing" },
    });
  });

  it("plans a partly existing path", async () => {
    const dir = temp.make();
    mkdirSync(join(dir, "a"));
    const plan = await planWrite(dir, ["a", "b", "f.md"]);
    expect(plan.existingFolder).toBe(join(dir, "a"));
    expect(plan.missingFolders).toEqual(["b"]);
    expect(plan.target).toEqual({ kind: "missing" });
  });

  it("plans a missing file in an existing folder", async () => {
    const dir = temp.make();
    mkdirSync(join(dir, "a"));
    const plan = await planWrite(dir, ["a", "f.md"]);
    expect(plan.missingFolders).toEqual([]);
    expect(plan.target).toEqual({ kind: "missing" });
  });

  it.skipIf(isWindows)("keeps the mode of an existing file", async () => {
    const dir = temp.make();
    writeFileSync(join(dir, "f.md"), "x");
    chmodSync(join(dir, "f.md"), 0o600);
    const plan = await planWrite(dir, ["f.md"]);
    expect(plan.target).toEqual({ kind: "file", mode: 0o600 });
  });

  it("reports an existing file", async () => {
    const dir = temp.make();
    writeFileSync(join(dir, "f.md"), "x");
    const plan = await planWrite(dir, ["f.md"]);
    expect(plan.target.kind).toBe("file");
  });

  it("refuses a folder as the target", async () => {
    const dir = temp.make();
    mkdirSync(join(dir, "f.md"));
    expect(await problemOf(() => planWrite(dir, ["f.md"]), SafePathError)).toBe(
      "not-a-file",
    );
  });

  it("refuses a file in the place of a folder", async () => {
    const dir = temp.make();
    writeFileSync(join(dir, "a"), "x");
    expect(
      await problemOf(() => planWrite(dir, ["a", "f.md"]), SafePathError),
    ).toBe("not-a-real-folder");
  });

  it("refuses an empty path", async () => {
    const dir = temp.make();
    expect(await problemOf(() => planWrite(dir, []), SafePathError)).toBe(
      "bad-name",
    );
  });
});

describe("createFolders", () => {
  it("creates the missing folders and returns the last", async () => {
    const dir = temp.make();
    const plan = await planWrite(dir, ["a", "b", "f.md"]);
    const folder = await createFolders(plan);
    expect(folder).toBe(join(dir, "a", "b"));
    expect(statSync(folder).isDirectory()).toBe(true);
  });

  it("returns the existing folder when nothing is missing", async () => {
    const dir = temp.make();
    const plan = await planWrite(dir, ["f.md"]);
    expect(await createFolders(plan)).toBe(dir);
  });
});

describe("writeFileAtomic", () => {
  // fsync can't be observed without mocking internals, so this only checks
  // that both modes give the same result. The default is durable, so the true
  // row also covers a call with no options.
  it.each([true, false])(
    "writes the same content and leaves no temp file with durable %j",
    async (durable) => {
      const dir = temp.make();
      await writeFileAtomic(dir, "f.md", "one", 0o644, { durable });
      await writeFileAtomic(dir, "f.md", "two", 0o644, { durable });
      expect(readFileSync(join(dir, "f.md"), "utf8")).toBe("two");
      expect(readdirSync(dir)).toEqual(["f.md"]);
    },
  );

  it("writes bytes", async () => {
    const dir = temp.make();
    await writeFileAtomic(dir, "f.bin", new Uint8Array([1, 2, 3]), 0o644);
    expect([...readFileSync(join(dir, "f.bin"))]).toEqual([1, 2, 3]);
  });

  it.skipIf(isWindows)("keeps the mode bits", async () => {
    const dir = temp.make();
    await writeFileAtomic(dir, "f.md", "x", 0o600);
    expect(statSync(join(dir, "f.md")).mode & 0o777).toBe(0o600);
  });

  it("leaves no temp file after a failure", async () => {
    const dir = temp.make();
    mkdirSync(join(dir, "f.md"));
    writeFileSync(join(dir, "f.md", "inner"), "x");
    // Renaming a file onto a non-empty folder fails.
    expect(
      await problemOf(
        () => writeFileAtomic(dir, "f.md", "x", 0o644),
        SafePathError,
      ),
    ).not.toBe("no error");
    expect(readdirSync(dir)).toEqual(["f.md"]);
  });
});

describe("removeFolderTree", () => {
  it("removes a tree", async () => {
    const dir = temp.make();
    mkdirSync(join(dir, "c", "d"), { recursive: true });
    writeFileSync(join(dir, "c", "d", "f"), "x");
    writeFileSync(join(dir, "keep"), "x");
    await removeFolderTree(dir, ["c"]);
    expect(existsSync(join(dir, "c"))).toBe(false);
    expect(existsSync(join(dir, "keep"))).toBe(true);
  });

  it("does nothing when the folder is missing", async () => {
    const dir = temp.make();
    await removeFolderTree(dir, ["nope", "deeper"]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("refuses a file as the last segment", async () => {
    const dir = temp.make();
    writeFileSync(join(dir, "f"), "x");
    expect(
      await problemOf(() => removeFolderTree(dir, ["f"]), SafePathError),
    ).toBe("not-a-real-folder");
    expect(existsSync(join(dir, "f"))).toBe(true);
  });
});
