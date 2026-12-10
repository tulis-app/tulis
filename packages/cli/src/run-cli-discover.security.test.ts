import {
  mkdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { TestRepo } from "@tulis/testkit";
import {
  makeWorkFolder,
  plainFiles,
  repoWith,
  spacedFiles,
} from "./discover-test-support.js";
import { runCli } from "./run-cli.js";
import { capture } from "./test-support.js";

const ESC = String.fromCodePoint(0x1b);
const BIDI = String.fromCodePoint(0x202e);
// Links need admin rights on Windows, and file names with ESC are not allowed
// there.
const isWindows = process.platform === "win32";

const repos: TestRepo[] = [];
const folders: { cleanup: () => void }[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) repo.cleanup();
  for (const folder of folders.splice(0)) folder.cleanup();
});

async function repo(
  files: Readonly<Record<string, string>>,
): Promise<TestRepo> {
  const made = await repoWith(files);
  repos.push(made);
  return made;
}

function workFolder(): string {
  const made = makeWorkFolder();
  folders.push(made);
  return made.dir;
}

/** True when no ESC, bidi override or other control character is in the text. */
function isClean(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code <= 0x1f && code !== 0x0a) ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x202e
    ) {
      return false;
    }
  }
  return true;
}

describe("tulis discover: the review file path", () => {
  it.skipIf(isWindows)(
    "refuses --out that is a link, and leaves the target as it was",
    async () => {
      const a = await repo(spacedFiles());
      const cwd = workFolder();
      const target = join(cwd, "target.txt");
      writeFileSync(target, "keep me\n");
      symlinkSync(target, join(cwd, "link.yaml"));

      const run = capture(cwd);
      expect(
        await runCli(["discover", a.dir, "--out", "link.yaml"], run.io),
      ).toBe(2);
      expect(run.stdout()).toBe("");
      expect(run.stderr()).toMatch(
        /^Tulis could not use the review file at link\.yaml: .+\n$/,
      );
      expect(readFileSync(target, "utf8")).toBe("keep me\n");
      expect(readlinkSync(join(cwd, "link.yaml"))).toBe(target);

      // Control: a plain write through the link changes the target.
      writeFileSync(join(cwd, "link.yaml"), "changed\n");
      expect(readFileSync(target, "utf8")).toBe("changed\n");
    },
  );

  it("refuses --out that is a folder", async () => {
    const cwd = workFolder();
    mkdirSync(join(cwd, "out-folder"));
    const run = capture(cwd);
    expect(await runCli(["discover", cwd, "--out", "out-folder"], run.io)).toBe(
      2,
    );
    expect(run.stdout()).toBe("");
    expect(run.stderr()).toMatch(
      /^Tulis could not use the review file at out-folder: .+\n$/,
    );
  });

  it("refuses --out in a missing folder before reading any repo, and creates nothing", async () => {
    const cwd = workFolder();
    const run = capture(cwd);
    // The repo folder is missing too: it must never be looked at.
    expect(
      await runCli(
        ["discover", "no-such-repo", "--out", "missing/review.yaml"],
        run.io,
      ),
    ).toBe(2);
    expect(run.stdout()).toBe("");
    expect(run.stderr()).toBe(
      "Tulis could not use the review file at missing/review.yaml: The folder for the review file does not exist, so nothing was written.\n",
    );
    expect(() => readFileSync(join(cwd, "missing", "review.yaml"))).toThrow();
  });

  it.skipIf(isWindows)(
    "shows a review file path with an escape character escaped",
    async () => {
      const cwd = workFolder();
      const name = `r${ESC}[31m${BIDI}.yaml`;
      writeFileSync(join(cwd, name), "version: 1\ncandidates: nope\n");
      const run = capture(cwd);
      expect(await runCli(["discover", cwd, "--out", name], run.io)).toBe(2);
      expect(isClean(run.stderr())).toBe(true);
      expect(run.stderr()).toContain(
        "Tulis could not use the review file at r?[31m?.yaml: ",
      );

      // Control: the raw name does hold the characters.
      expect(name).toContain(ESC);
      expect(name).toContain(BIDI);
    },
  );

  it.skipIf(isWindows)(
    "shows an escaped path when the review file cannot be used",
    async () => {
      const cwd = workFolder();
      const name = `d${ESC}[31m`;
      mkdirSync(join(cwd, name));
      const run = capture(cwd);
      expect(await runCli(["discover", cwd, "--out", name], run.io)).toBe(2);
      expect(isClean(run.stderr())).toBe(true);
      expect(run.stderr()).toContain("review file at d?[31m:");
    },
  );
});

describe("tulis discover: folders", () => {
  it("takes a folder that starts with a dash after --, and refuses it as an option without --", async () => {
    const a = await repo(spacedFiles());
    const parent = workFolder();
    await a.git(["clone", "--quiet", "--", a.dir, join(parent, "-docs")]);

    const run = capture(parent);
    expect(await runCli(["discover", "--", "-docs"], run.io)).toBe(0);
    expect(run.stdout()).toContain("Saved them to discovery-review.yaml");
    expect(run.stderr()).toContain("-docs: read 3 docs.");

    const option = capture(parent);
    expect(await runCli(["discover", "-docs"], option.io)).toBe(2);
    expect(option.stderr()).toContain('doesn\'t know the option "-docs"');
    expect(option.stdout()).toBe("");
  });

  it.skipIf(isWindows)(
    "shows a repo name with escape characters escaped",
    async () => {
      const a = await repo(plainFiles());
      const parent = workFolder();
      const name = `x${ESC}[31m${BIDI}y`;
      const hostile = join(parent, name);
      await a.git(["clone", "--quiet", "--", a.dir, hostile]);

      const run = capture(parent);
      expect(await runCli(["discover", name], run.io)).toBe(0);
      expect(isClean(run.stderr())).toBe(true);
      expect(isClean(run.stdout())).toBe(true);
      expect(run.stderr()).toContain("x?[31m?y: read 3 docs.");
    },
  );

  it.skipIf(isWindows)(
    "shows a folder name with escape characters escaped in the same-repo note",
    async () => {
      const a = await repo({ ...spacedFiles(), "other/x.md": "# X\n" });
      const parent = workFolder();
      const first = `docs${ESC}[31m`;
      const second = `other${BIDI}`;
      const clone = join(parent, "clone");
      await a.git(["clone", "--quiet", "--", a.dir, clone]);
      mkdirSync(join(clone, first));
      mkdirSync(join(clone, second));
      const run = capture(parent);
      expect(
        await runCli(
          ["discover", join("clone", first), join("clone", second)],
          run.io,
        ),
      ).toBe(0);
      expect(isClean(run.stderr())).toBe(true);
      expect(run.stderr()).toContain("is in the same repo as");
      expect(run.stderr()).toContain("other?");
    },
  );

  it("names the prod branch when it is missing, in plain words", async () => {
    const a = await repo(plainFiles());
    await a.git(["branch", "-m", "dev"]);
    const run = capture(a.dir);
    expect(await runCli(["discover", "."], run.io)).toBe(2);
    expect(run.stdout()).toBe("");
    expect(run.stderr()).toContain(
      "Tulis learns your house style from your prod branch, main, but couldn't find it in this repo.",
    );
  });
});
