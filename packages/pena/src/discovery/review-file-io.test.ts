import {
  chmodSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readReviewText, writeReviewText } from "./review-file-io.js";
import { createTempFolders } from "../test-support/temp-folders.js";

const temp = createTempFolders("tulis-rev-");

afterEach(() => {
  temp.removeAll();
});

describe("readReviewText and writeReviewText", () => {
  it("reads back what was written, including non-ASCII text", async () => {
    const file = join(temp.make(), "review.yaml");
    await writeReviewText(file, "version: 1\n# café 日本\n");
    expect(await readReviewText(file)).toBe("version: 1\n# café 日本\n");
  });

  it("gives null for a missing file or a missing folder", async () => {
    const dir = temp.make();
    expect(await readReviewText(join(dir, "none.yaml"))).toBeNull();
    expect(await readReviewText(join(dir, "none", "none.yaml"))).toBeNull();
  });

  it("replaces an existing file and leaves no temp file", async () => {
    const dir = temp.make();
    const file = join(dir, "review.yaml");
    writeFileSync(file, "old\n");
    await writeReviewText(file, "new\n");
    expect(readFileSync(file, "utf8")).toBe("new\n");
    expect(readdirSync(dir)).toEqual(["review.yaml"]);
  });

  it.skipIf(process.platform === "win32")(
    "keeps an existing file's mode and uses 0644 for a new file",
    async () => {
      const dir = temp.make();
      const existing = join(dir, "a.yaml");
      writeFileSync(existing, "old\n");
      chmodSync(existing, 0o600);
      await writeReviewText(existing, "new\n");
      expect(statSync(existing).mode & 0o777).toBe(0o600);

      const fresh = join(dir, "b.yaml");
      await writeReviewText(fresh, "new\n");
      expect(statSync(fresh).mode & 0o777).toBe(0o644);
    },
  );

  it("reads a relative path from the current folder", async () => {
    const dir = temp.make();
    const before = process.cwd();
    process.chdir(dir);
    try {
      await writeReviewText("rel.yaml", "x\n");
      expect(await readReviewText("rel.yaml")).toBe("x\n");
    } finally {
      process.chdir(before);
    }
    expect(readFileSync(join(dir, "rel.yaml"), "utf8")).toBe("x\n");
  });
});
