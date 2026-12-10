import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseReviewFile } from "@tulis/pena";
import type { TestRepo } from "@tulis/testkit";
import {
  joinedFiles,
  makeWorkFolder,
  plainFiles,
  repoWith,
  spacedFiles,
} from "./discover-test-support.js";
import { runCli } from "./run-cli.js";
import { capture } from "./test-support.js";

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

const TOOK = /^Took \d+\.\d s\.$/;

function lines(text: string): string[] {
  return text.split("\n").filter((line) => line !== "");
}

describe("tulis discover", () => {
  it("reads two repos and saves a review file at the default path", async () => {
    const a = await repo(spacedFiles());
    const b = await repo(joinedFiles());
    const cwd = workFolder();
    const run = capture(cwd);
    expect(await runCli(["discover", a.dir, b.dir], run.io)).toBe(0);

    const out = lines(run.stdout());
    expect(out).toHaveLength(4);
    expect(out[0]).toBe(
      "Found 2 word groups spelled more than one way in 2 repos.",
    );
    expect(out[1]).toBe("Saved them to discovery-review.yaml.");
    expect(out[2]).toBe(
      "Next: open the file and write accept or reject for each group.",
    );
    expect(out[3]).toMatch(TOOK);

    expect(lines(run.stderr())).toEqual(
      expect.arrayContaining([
        // Both test repos sit in a folder called "repo".
        "repo: read 3 docs.",
        "repo (2): read 3 docs.",
      ]),
    );

    const text = readFileSync(join(cwd, "discovery-review.yaml"), "utf8");
    const parsed = parseReviewFile(text);
    expect(parsed.errors).toEqual([]);
    expect(parsed.decisions.candidates.map((c) => c.key).sort()).toEqual([
      "dropdown",
      "setup",
    ]);
    expect(text).toContain('name: "repo (2)"');
    expect(text).toContain("written by tulis discover on 2026-01-04.");
  });

  it("saves to --out in a nested existing folder, and resolves a relative path against the working folder", async () => {
    const a = await repo(spacedFiles());
    const b = await repo(joinedFiles());
    const cwd = workFolder();
    mkdirSync(join(cwd, "notes", "review"), { recursive: true });
    const run = capture(cwd);
    expect(
      await runCli(
        ["discover", a.dir, b.dir, "--out", "notes/review/words.yaml"],
        run.io,
      ),
    ).toBe(0);
    expect(lines(run.stdout())[1]).toBe(
      "Saved them to notes/review/words.yaml.",
    );
    const text = readFileSync(
      join(cwd, "notes", "review", "words.yaml"),
      "utf8",
    );
    expect(parseReviewFile(text).errors).toEqual([]);

    const absolute = join(cwd, "notes", "absolute.yaml");
    const second = capture(workFolder());
    expect(
      await runCli(["discover", a.dir, b.dir, "--out", absolute], second.io),
    ).toBe(0);
    expect(lines(second.stdout())[1]).toBe(`Saved them to ${absolute}.`);
  });

  it(
    "keeps earlier decisions on a rerun, and keeps a decided group the run no longer finds",
    // Four runs over real repos and workers.
    { timeout: 60_000 },
    async () => {
      const a = await repo(spacedFiles());
      const b = await repo(joinedFiles());
      const cwd = workFolder();
      const file = join(cwd, "discovery-review.yaml");
      const first = capture(cwd);
      expect(await runCli(["discover", a.dir, b.dir], first.io)).toBe(0);

      const edited = readFileSync(file, "utf8").replace(
        /^( {4})decision:$/m,
        "$1decision: accept",
      );
      expect(edited).toContain("decision: accept");
      writeFileSync(file, edited);

      const second = capture(cwd);
      expect(await runCli(["discover", a.dir, b.dir], second.io)).toBe(0);
      const secondOut = lines(second.stdout());
      expect(secondOut[1]).toBe(
        "Saved them to discovery-review.yaml, keeping 1 earlier decision.",
      );
      const kept = parseReviewFile(readFileSync(file, "utf8"));
      expect(kept.errors).toEqual([]);
      expect(
        kept.decisions.candidates.filter((c) => c.decision === "accept"),
      ).toHaveLength(1);
      // One group is still undecided.
      expect(secondOut).toContain(
        "Next: open the file and write accept or reject for each group.",
      );

      // Decide the other group too, then make the repos lose all variation.
      const both = readFileSync(file, "utf8").replace(
        /^( {4})decision:$/m,
        "$1decision: reject",
      );
      writeFileSync(file, both);
      await a.commit({
        message: "plain",
        files: plainFiles(),
      });
      await b.commit({ message: "plain", files: plainFiles() });

      const third = capture(cwd);
      expect(await runCli(["discover", a.dir, b.dir], third.io)).toBe(0);
      const thirdOut = lines(third.stdout());
      expect(thirdOut[0]).toBe(
        "Found no words spelled more than one way in 2 repos.",
      );
      expect(thirdOut[1]).toBe(
        "Saved them to discovery-review.yaml, keeping 2 earlier decisions.",
      );
      expect(thirdOut[2]).toBe(
        "2 of those decisions are for groups this run didn't find. They stay at the end of the file.",
      );
      expect(thirdOut).toHaveLength(4);
      expect(thirdOut[3]).toMatch(TOOK);
      const stays = parseReviewFile(readFileSync(file, "utf8"));
      expect(stays.errors).toEqual([]);
      expect(stays.decisions.candidates).toHaveLength(2);
    },
  );

  it(
    "says one decision is not found in the singular",
    // Two runs over real repos and workers.
    { timeout: 60_000 },
    async () => {
      const a = await repo(spacedFiles());
      const b = await repo(joinedFiles());
      const cwd = workFolder();
      const file = join(cwd, "discovery-review.yaml");
      expect(await runCli(["discover", a.dir, b.dir], capture(cwd).io)).toBe(0);
      writeFileSync(
        file,
        readFileSync(file, "utf8").replace(
          /^( {4})decision:$/m,
          "$1decision: accept",
        ),
      );
      const decided = parseReviewFile(readFileSync(file, "utf8"))
        .decisions.candidates.filter((c) => c.decision === "accept")
        .map((c) => c.key);
      expect(decided).toHaveLength(1);
      // Take the decided group's words out of both repos, and the other
      // group's too, so nothing is found.
      await a.commit({ message: "plain", files: plainFiles() });
      await b.commit({ message: "plain", files: plainFiles() });
      const run = capture(cwd);
      expect(await runCli(["discover", a.dir, b.dir], run.io)).toBe(0);
      const out = lines(run.stdout());
      expect(out[0]).toBe(
        "Found no words spelled more than one way in 2 repos.",
      );
      expect(out[1]).toBe(
        "Saved them to discovery-review.yaml, keeping 1 earlier decision.",
      );
      expect(out[2]).toBe(
        "1 of those decisions is for a group this run didn't find. It stays at the end of the file.",
      );
    },
  );

  it("stops with exit 2 on a review file with problems, leaves it as it is and reads no repo", async () => {
    const cwd = workFolder();
    const file = join(cwd, "discovery-review.yaml");
    const bad =
      "version: 1\ncandidates:\n  - key: setup\n    decision: maybe\n";
    writeFileSync(file, bad);
    const missing = join(cwd, "no-such-folder");
    const run = capture(cwd);
    expect(await runCli(["discover", missing], run.io)).toBe(2);
    expect(run.stdout()).toBe("");
    const err = lines(run.stderr());
    expect(err[0]).toBe(
      "The review file at discovery-review.yaml has problems, so Tulis left it as it is:",
    );
    expect(err.length).toBeGreaterThan(1);
    for (const line of err.slice(1)) {
      expect(line).toMatch(/^ {2}(Line \d+: )?\S/);
    }
    // The missing folder was never looked at.
    expect(run.stderr()).not.toContain("can't open");
    expect(readFileSync(file, "utf8")).toBe(bad);
  });

  it("writes the file and has no Next line when no word is spelled two ways", async () => {
    const a = await repo(plainFiles());
    const b = await repo(plainFiles());
    const cwd = workFolder();
    const run = capture(cwd);
    expect(await runCli(["discover", a.dir, b.dir], run.io)).toBe(0);
    const out = lines(run.stdout());
    expect(out[0]).toBe("Found no words spelled more than one way in 2 repos.");
    expect(out[1]).toBe("Saved them to discovery-review.yaml.");
    expect(out).toHaveLength(3);
    expect(out[2]).toMatch(TOOK);
    const text = readFileSync(join(cwd, "discovery-review.yaml"), "utf8");
    expect(parseReviewFile(text).errors).toEqual([]);
  });

  it("says 1 repo and 1 word group in the singular", async () => {
    const files: Record<string, string> = {};
    for (let i = 1; i <= 3; i++) {
      files[`docs/page-${String(i)}.md`] =
        `# Page ${String(i)}\n\nFirst set up the agent. Then setup the tool.\n\nSet up again. Setup again.\n`;
    }
    const a = await repo(files);
    const run = capture(workFolder());
    expect(await runCli(["discover", a.dir], run.io)).toBe(0);
    expect(lines(run.stdout())[0]).toBe(
      "Found 1 word group spelled more than one way in 1 repo.",
    );
  });

  it("clears the progress line after reading a repo, before its summary", async () => {
    const a = await repo(spacedFiles());
    const run = capture(workFolder(), { tty: true });
    expect(await runCli(["discover", a.dir], run.io)).toBe(0);
    const writes = run.stderrWrites();
    const clearAt = writes.lastIndexOf("\r\u001b[K");
    expect(clearAt).toBeGreaterThan(0);
    expect(writes.slice(0, clearAt).join("")).toContain("Reading your docs");
    expect(writes.slice(clearAt + 1).join("")).not.toContain("\r");
    expect(writes.slice(clearAt + 1).join("")).toContain("repo: read 3 docs.");
  });

  it("reports a missing folder before writing anything", async () => {
    const cwd = workFolder();
    const run = capture(cwd);
    expect(await runCli(["discover", "nope"], run.io)).toBe(2);
    expect(run.stdout()).toBe("");
    expect(run.stderr()).toBe(
      "Tulis can't open the folder nope. Check the name and try again.\n",
    );
    expect(() => readFileSync(join(cwd, "discovery-review.yaml"))).toThrow();
  });

  it("reports a folder that is not a git repo", async () => {
    const cwd = workFolder();
    const run = capture(cwd);
    expect(await runCli(["discover", "."], run.io)).toBe(2);
    expect(run.stdout()).toBe("");
    expect(run.stderr()).toContain("isn't a git repo");
  });

  it("reads two folders of one repo once", async () => {
    const a = await repo({ ...spacedFiles(), ...plainFilesIn("guides") });
    const run = capture(workFolder());
    expect(
      await runCli(
        ["discover", join(a.dir, "docs"), join(a.dir, "guides")],
        run.io,
      ),
    ).toBe(0);
    expect(run.stderr()).toContain(
      `${join(a.dir, "guides")} is in the same repo as ${join(a.dir, "docs")}, so Tulis reads it once.\n`,
    );
    expect(lines(run.stdout())[0]).toContain("in 1 repo.");
    expect(run.stderr().match(/: read /g)).toHaveLength(1);
  });

  it("needs at least one folder, in plain words", async () => {
    const run = capture(workFolder());
    expect(await runCli(["discover"], run.io)).toBe(2);
    expect(run.stdout()).toBe("");
    expect(run.stderr()).toBe(
      "Tell Tulis which docs folder to read, for example: tulis discover ../docs\n",
    );
  });
});

function plainFilesIn(folder: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const [path, text] of Object.entries(plainFiles())) {
    files[path.replace("docs/", `${folder}/`)] = text;
  }
  return files;
}
