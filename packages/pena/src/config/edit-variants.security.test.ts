import {
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { addConfirmedGroup, addRejectedGroup } from "./edit-variants.js";
import { loadVariants } from "./load-variants.js";
import { createTempFolders } from "../test-support/temp-folders.js";

const isWindows = process.platform === "win32";
const temp = createTempFolders("tulis-edit-s-");

afterEach(() => {
  temp.removeAll();
});

const GROUP = {
  id: "click-select",
  kind: "synonym",
  variants: ["click", "select"],
} as const;

describe("links that point outside the repo", () => {
  it("refuses when .tulis is a link to a folder outside", async () => {
    const repo = temp.make();
    const outside = temp.make();
    symlinkSync(outside, join(repo, ".tulis"), "junction");

    const outcome = await addConfirmedGroup(repo, GROUP);
    expect(outcome.status).toBe("refused");
    expect((await addRejectedGroup(repo, ["a", "b"])).status).toBe("refused");
    expect(readdirSync(outside)).toEqual([]);
  });

  it("refuses when .tulis is a link and the outside folder has a file", async () => {
    const repo = temp.make();
    const outside = temp.make();
    const original = "version: 1\ngroups: []\n";
    writeFileSync(join(outside, "variants.yaml"), original);
    symlinkSync(outside, join(repo, ".tulis"), "junction");

    expect((await addConfirmedGroup(repo, GROUP)).status).toBe("refused");
    expect(readFileSync(join(outside, "variants.yaml"), "utf8")).toBe(original);
    expect(readdirSync(outside)).toEqual(["variants.yaml"]);
  });

  it.skipIf(isWindows)(
    "refuses when variants.yaml is a link to a file outside",
    async () => {
      const repo = temp.make();
      const outside = temp.make();
      const target = join(outside, "other.yaml");
      const original = "version: 1\ngroups: []\n";
      writeFileSync(target, original);
      mkdirSync(join(repo, ".tulis"));
      symlinkSync(target, join(repo, ".tulis", "variants.yaml"));

      const outcome = await addConfirmedGroup(repo, GROUP);
      expect(outcome.status).toBe("refused");
      expect(readFileSync(target, "utf8")).toBe(original);
      expect(readdirSync(outside)).toEqual(["other.yaml"]);
    },
  );
});

const YAML_LOOKING_WORDS = [
  "a: b",
  "- x",
  "# not a comment",
  "]",
  "&anchor",
  "*alias",
  "!!binary",
];

describe("words that look like YAML", () => {
  for (const word of YAML_LOOKING_WORDS) {
    it(`round-trips ${JSON.stringify(word)} as a plain string`, async () => {
      const repo = temp.make();
      expect(
        await addConfirmedGroup(repo, {
          id: "tricky",
          kind: "synonym",
          variants: [word, "plain"],
        }),
      ).toEqual({ status: "written" });
      expect(await addRejectedGroup(repo, [word, "plain"])).toEqual({
        status: "written",
      });

      const loaded = await loadVariants(repo);
      expect(loaded.warnings).toEqual([]);
      expect(loaded.variants.groups).toEqual([
        {
          id: "tricky",
          kind: "synonym",
          variants: [word, "plain"],
          source: "discovered",
        },
      ]);
      expect(loaded.variants.rejected).toEqual([{ variants: [word, "plain"] }]);
    });

    it(`control: ${JSON.stringify(word)} written unquoted by hand does not read back`, async () => {
      const repo = temp.make();
      mkdirSync(join(repo, ".tulis"));
      writeFileSync(
        join(repo, ".tulis", "variants.yaml"),
        `version: 1\ngroups:\n  - id: tricky\n    kind: synonym\n    variants: [${word}, plain]\n`,
      );
      let words: readonly string[] | undefined;
      try {
        const loaded = await loadVariants(repo);
        const group = loaded.variants.groups[0];
        words =
          group !== undefined && group.kind === "synonym"
            ? group.variants
            : undefined;
      } catch {
        words = undefined;
      }
      expect(words).not.toEqual([word, "plain"]);
    });
  }
});
