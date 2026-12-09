import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readApproved, writeApproved } from "./snapshot-store.ts";
import type { CorpusSnapshot } from "./snapshot-types.ts";

const COMMIT = "a".repeat(40);

function snapshot(overrides: Record<string, unknown> = {}): CorpusSnapshot {
  return {
    formatVersion: 1,
    corpus: "medplum",
    commit: COMMIT,
    report: { totals: { docs: 3 } },
    checks: [{ file: "docs/a.md", exitCode: 0, result: { flags: [] } }],
    ...overrides,
  };
}

let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tulis-store-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function plant(name: string, content: string): void {
  writeFileSync(join(dir, name), content);
}

describe("readApproved and writeApproved", () => {
  it("round-trips a snapshot", async () => {
    await writeApproved(dir, snapshot());
    expect(await readApproved(dir, "medplum")).toEqual(snapshot());
  });

  it("writes two-space JSON with a final newline", async () => {
    await writeApproved(dir, snapshot());
    const text = readFileSync(join(dir, "medplum.json"), "utf8");
    expect(text).toBe(`${JSON.stringify(snapshot(), null, 2)}\n`);
  });

  it("creates the folder and leaves no temp file", async () => {
    const nested = join(dir, "a", "b");
    await writeApproved(nested, snapshot());
    await writeApproved(nested, snapshot({ commit: "b".repeat(40) }));
    expect(readdirSync(nested)).toEqual(["medplum.json"]);
  });

  it("returns undefined when the file does not exist", async () => {
    expect(await readApproved(dir, "medplum")).toBeUndefined();
  });

  it("names the file when the JSON is bad", async () => {
    plant("medplum.json", "{ nope");
    await expect(readApproved(dir, "medplum")).rejects.toThrow(
      "medplum.json is not valid JSON",
    );
  });

  it("refuses another format version", async () => {
    plant("medplum.json", JSON.stringify(snapshot({ formatVersion: 2 })));
    await expect(readApproved(dir, "medplum")).rejects.toThrow(
      "medplum.json is not a snapshot",
    );
  });

  it("refuses a file for another corpus", async () => {
    plant("medplum.json", JSON.stringify(snapshot({ corpus: "gitlab" })));
    await expect(readApproved(dir, "medplum")).rejects.toThrow(
      "medplum.json is not a snapshot",
    );
  });

  it("refuses a commit that is not 40 hex characters", async () => {
    plant("medplum.json", JSON.stringify(snapshot({ commit: "abc" })));
    await expect(readApproved(dir, "medplum")).rejects.toThrow(
      "not a snapshot",
    );
  });

  it("refuses checks of the wrong shape", async () => {
    for (const checks of [
      "no",
      [{ file: 1, exitCode: 0, result: null }],
      [{ file: "a", exitCode: "0", result: null }],
      [{ file: "a", exitCode: 0 }],
    ]) {
      plant("medplum.json", JSON.stringify(snapshot({ checks })));
      await expect(readApproved(dir, "medplum")).rejects.toThrow(
        "not a snapshot",
      );
    }
  });

  it("refuses a file over the size limit before parsing it", async () => {
    await writeApproved(dir, snapshot());
    await expect(readApproved(dir, "medplum", 10)).rejects.toThrow(
      "medplum.json is too big",
    );
  });

  it("names the file when it cannot be read", async () => {
    mkdirSync(join(dir, "medplum.json"));
    await expect(readApproved(dir, "medplum")).rejects.toThrow(
      "medplum.json could not be read",
    );
  });

  it("refuses a corpus name that is not a plain label", async () => {
    await expect(readApproved(dir, "../x")).rejects.toThrow(
      "valid corpus name",
    );
    await expect(
      writeApproved(dir, snapshot({ corpus: "../x" })),
    ).rejects.toThrow("valid corpus name");
    expect(readdirSync(dir)).toEqual([]);
  });
});
