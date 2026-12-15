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
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MAX_PUBLIC_LABELS_BYTES,
  PublicLabelsError,
  readPublicLabels,
  renderPublicLabels,
  writePublicLabels,
} from "./public-labels.ts";
import type { PublicLabels } from "./public-labels.ts";

const value: PublicLabels = {
  corpora: [{ name: "gitlab", commit: "a".repeat(40) }],
  labels: new Map([["00000000000000a1", "right"]]),
};

let dir = "";
beforeEach(() => {
  dir = realpathSync.native(
    mkdtempSync(join(tmpdir(), "tulis-public-labels-sec-")),
  );
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("the answers file is untrusted", () => {
  it("refuses a link in place of the file, on read and on write", async () => {
    const real = join(dir, "real.json");
    writeFileSync(real, renderPublicLabels(value));
    const link = join(dir, "labels.json");
    symlinkSync(real, link);
    await expect(readPublicLabels(link)).rejects.toThrow(
      /plain file, not a link or a folder/,
    );
    await expect(writePublicLabels(link, value)).rejects.toThrow(
      /plain file, not a link or a folder/,
    );
    // The file the link points at is not overwritten.
    expect(readFileSync(real, "utf8")).toBe(renderPublicLabels(value));
  });

  it("refuses a folder in place of the file", async () => {
    const folder = join(dir, "labels.json");
    mkdirSync(folder);
    await expect(readPublicLabels(folder)).rejects.toBeInstanceOf(
      PublicLabelsError,
    );
    await expect(writePublicLabels(folder, value)).rejects.toBeInstanceOf(
      PublicLabelsError,
    );
  });

  it("refuses an over-size file before parsing it", async () => {
    const path = join(dir, "labels.json");
    // Valid JSON apart from its size: only the size check can refuse it.
    const padding = " ".repeat(MAX_PUBLIC_LABELS_BYTES);
    writeFileSync(path, `${renderPublicLabels(value)}${padding}`);
    await expect(readPublicLabels(path)).rejects.toThrow(/too big to read/);
  });

  it("reads a file just under the size cap", async () => {
    const path = join(dir, "labels.json");
    writeFileSync(path, `${renderPublicLabels(value)}${" ".repeat(1000)}`);
    expect((await readPublicLabels(path))?.labels.size).toBe(1);
  });
});
