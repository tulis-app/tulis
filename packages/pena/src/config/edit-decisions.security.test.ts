import {
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordDismissal } from "./edit-decisions.js";
import { createTempFolders } from "../test-support/temp-folders.js";

const isWindows = process.platform === "win32";
const temp = createTempFolders("tulis-edd-s-");
const CHECK = "term.sign-in";

afterEach(() => {
  temp.removeAll();
});

describe("recordDismissal and links or odd entries", () => {
  it("refuses when .tulis/decisions is a link to a folder outside", async () => {
    const repo = temp.make();
    const outside = temp.make();
    mkdirSync(join(repo, ".tulis"));
    symlinkSync(outside, join(repo, ".tulis", "decisions"), "junction");
    const outcome = await recordDismissal(
      repo,
      "amy.yaml",
      CHECK,
      "2026-11-27",
    );
    expect(outcome.status).toBe("refused");
    expect(readdirSync(outside)).toEqual([]);
  });

  it.skipIf(isWindows)(
    "refuses when the file is a link to a file outside",
    async () => {
      const repo = temp.make();
      const outside = temp.make();
      const target = join(outside, "target.yaml");
      const original = "version: 1\n";
      writeFileSync(target, original);
      mkdirSync(join(repo, ".tulis", "decisions"), { recursive: true });
      symlinkSync(target, join(repo, ".tulis", "decisions", "amy.yaml"));
      const outcome = await recordDismissal(
        repo,
        "amy.yaml",
        CHECK,
        "2026-11-27",
      );
      expect(outcome.status).toBe("refused");
      expect(readFileSync(target, "utf8")).toBe(original);
      expect(readdirSync(outside)).toEqual(["target.yaml"]);
    },
  );

  it("refuses when the decisions file is a folder", async () => {
    const repo = temp.make();
    mkdirSync(join(repo, ".tulis", "decisions", "amy.yaml"), {
      recursive: true,
    });
    const outcome = await recordDismissal(
      repo,
      "amy.yaml",
      CHECK,
      "2026-11-27",
    );
    expect(outcome.status).toBe("refused");
    expect(readdirSync(join(repo, ".tulis", "decisions", "amy.yaml"))).toEqual(
      [],
    );
  });
});
